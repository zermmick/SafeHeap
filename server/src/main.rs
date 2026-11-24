mod data;
mod heap;
mod mongo_store;
mod store;

use std::{
    collections::{HashMap, HashSet},
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    Json, Router,
    extract::{Path as AxumPath, Query, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};
use tracing_subscriber::EnvFilter;

use data::{BATCH_ID, Mode};
use heap::{CollectionSource, HeapRuntime, RiskLevel, SensorTelemetry, SphereNode, TotemCommand};
use mongo_store::MongoStore;

#[derive(Clone)]
struct AppState {
    seen: Arc<Mutex<HashSet<String>>>,
    closed: Arc<Mutex<HashMap<String, String>>>,
    heap: Arc<Mutex<HeapRuntime>>,
    persist_gate: Arc<tokio::sync::Mutex<()>>,
    state_path: Arc<PathBuf>,
    mongo: Option<MongoStore>,
}

impl AppState {
    async fn new() -> Result<Self, String> {
        let mongo_required = std::env::var("SAFEHEAP_REQUIRE_MONGODB")
            .map(|value| value.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        let mongo_uri = std::env::var("MONGODB_URI")
            .ok()
            .filter(|value| !value.trim().is_empty());
        let mongo = match mongo_uri {
            Some(uri) => {
                let database_name = std::env::var("MONGODB_DATABASE")
                    .ok()
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or_else(|| "safeheap".to_string());
                Some(MongoStore::connect(&uri, &database_name).await?)
            }
            None if mongo_required => {
                return Err("SAFEHEAP_REQUIRE_MONGODB is true but MONGODB_URI is missing".into());
            }
            None => None,
        };

        let state_path = Arc::new(store::default_path());
        let mut runtime = if let Some(database) = &mongo {
            let mut runtime = database.load_heap(BATCH_ID).await?.unwrap_or_default();
            database.load_readings(BATCH_ID, &mut runtime).await?;
            runtime.prune_unknown();
            tracing::info!(
                readings = runtime.readings.len(),
                collected = runtime.collected.len(),
                "restored heap state from MongoDB"
            );
            runtime
        } else {
            match store::load(&state_path) {
                Some(runtime) => {
                    tracing::info!(
                        path = %state_path.display(),
                        readings = runtime.readings.len(),
                        collected = runtime.collected.len(),
                        "restored heap state from local JSON"
                    );
                    runtime
                }
                None => HeapRuntime::default(),
            }
        };

        Ok(Self {
            seen: Arc::new(Mutex::new(HashSet::new())),
            closed: Arc::new(Mutex::new(HashMap::new())),
            heap: Arc::new(Mutex::new(runtime)),
            persist_gate: Arc::new(tokio::sync::Mutex::new(())),
            state_path,
            mongo,
        })
    }

    fn heap(&self) -> Result<std::sync::MutexGuard<'_, HeapRuntime>, ApiError> {
        self.heap.lock().map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "heap state lock poisoned",
            )
        })
    }

    /// Keep a local recovery copy and write the active heap state to Atlas.
    async fn persist(&self) -> Result<(), ApiError> {
        let _serial = self.persist_gate.lock().await;
        // Always persist the newest heap snapshot. A request can wait on this
        // gate after another request has already changed the live heap.
        let snapshot = { self.heap()?.clone() };
        let local_saved = store::save(&self.state_path, &snapshot);
        if !local_saved && self.mongo.is_none() {
            return Err(error(
                StatusCode::SERVICE_UNAVAILABLE,
                "could not save batch state",
            ));
        }
        if let Some(database) = &self.mongo {
            database
                .save_heap(BATCH_ID, &snapshot)
                .await
                .map_err(|err| {
                    tracing::error!(error = %err, "MongoDB state persistence failed");
                    error(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "could not save batch state",
                    )
                })?;
        }
        Ok(())
    }

    fn storage_name(&self) -> &'static str {
        if self.mongo.is_some() {
            "mongodb"
        } else {
            "local-json"
        }
    }
}

type ApiError = (StatusCode, Json<Value>);

fn error(code: StatusCode, message: &str) -> ApiError {
    (code, Json(json!({ "error": message })))
}

#[derive(Deserialize)]
struct BatchQuery {
    mode: Option<Mode>,
    wet: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    #[serde(alias = "node_id")]
    node_id: String,
    #[serde(default, alias = "slot_id", alias = "position_id")]
    slot_id: Option<String>,
    seq: u64,
    #[serde(flatten)]
    telemetry: SensorTelemetry,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchIngestRequest {
    #[serde(alias = "schema_version")]
    schema_version: u32,
    #[serde(alias = "batch_id")]
    batch_id: String,
    #[serde(default, alias = "yard_id")]
    yard_id: Option<String>,
    #[serde(default, alias = "crop_mode")]
    crop_mode: Option<String>,
    snapshots: Vec<Snapshot>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SingleIngestRequest {
    #[serde(alias = "schema_version")]
    schema_version: u32,
    #[serde(alias = "batch_id")]
    batch_id: String,
    #[serde(default, alias = "yard_id")]
    yard_id: Option<String>,
    #[serde(default, alias = "crop_mode")]
    crop_mode: Option<String>,
    #[serde(flatten)]
    snapshot: Snapshot,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum IngestPayload {
    Batch(BatchIngestRequest),
    Single(SingleIngestRequest),
}

impl IngestPayload {
    fn into_batch(self) -> BatchIngestRequest {
        match self {
            Self::Batch(payload) => payload,
            Self::Single(payload) => BatchIngestRequest {
                schema_version: payload.schema_version,
                batch_id: payload.batch_id,
                yard_id: payload.yard_id,
                crop_mode: payload.crop_mode,
                snapshots: vec![payload.snapshot],
            },
        }
    }
}

async fn health(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    if let Some(database) = &state.mongo {
        database.ping().await.map_err(|err| {
            tracing::error!(error = %err, "MongoDB health check failed");
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "MongoDB Atlas is unavailable",
            )
        })?;
    }
    Ok(Json(json!({
        "status": "ok",
        "service": "safeheap-api",
        "version": env!("CARGO_PKG_VERSION"),
        "storage": state.storage_name()
    })))
}

async fn get_batch(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<BatchQuery>,
) -> Result<Json<data::BatchResponse>, ApiError> {
    if id != BATCH_ID {
        return Err(error(StatusCode::NOT_FOUND, "batch not found"));
    }
    let mode = query.mode.unwrap_or_default();
    let wet = query.wet.unwrap_or(false);
    let response = {
        let mut runtime = state.heap()?;
        runtime.record_request(mode, wet);
        let nodes = heap::build_nodes(mode, wet, &runtime);
        let totem = heap::totem(
            &nodes,
            heap::realert_timeout(&runtime),
            runtime.auto_realert_demo,
        );
        let collection = heap::collection_summary(&nodes);
        data::response(mode, wet, nodes, totem, collection)
    };
    Ok(Json(response))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RakeResponse {
    node: SphereNode,
    totem: TotemCommand,
}

async fn rake_node(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<BatchQuery>,
) -> Result<Json<RakeResponse>, ApiError> {
    let mode = query.mode.unwrap_or_default();
    let wet = query.wet.unwrap_or(false);

    let (node, totem) = {
        let mut runtime = state.heap()?;
        runtime.record_request(mode, wet);
        let node = heap::rake(&mut runtime, mode, wet, &id)
            .ok_or_else(|| error(StatusCode::NOT_FOUND, "sphere not found"))?;
        let nodes = heap::build_nodes(mode, wet, &runtime);
        let totem = heap::totem(
            &nodes,
            heap::realert_timeout(&runtime),
            runtime.auto_realert_demo,
        );
        (node, totem)
    };

    heap::dispatch_totem(&totem);
    state.persist().await?;
    tracing::info!(node = %id, raked = node.raked, color = ?totem.color, "heap raked");

    Ok(Json(RakeResponse { node, totem }))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PingResponse {
    ok: bool,
    simulated: bool,
    node_id: String,
}

async fn ping_node(AxumPath(id): AxumPath<String>) -> Result<Json<PingResponse>, ApiError> {
    if !heap::node_exists(&id) {
        return Err(error(StatusCode::NOT_FOUND, "sphere not found"));
    }
    let zone = heap::layout()
        .into_iter()
        .find(|spec| spec.id == id)
        .map(|spec| spec.zone)
        .unwrap_or("C2");
    let delivered = heap::dispatch_ping(&id, zone).await;
    if !delivered {
        tracing::info!(node = %id, "gateway offline; ping simulated");
    }
    Ok(Json(PingResponse {
        ok: true,
        simulated: !delivered,
        node_id: id,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CollectRequest {
    source: Option<CollectionSource>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CollectResponse {
    node: SphereNode,
    collection: heap::CollectionSummary,
    totem: TotemCommand,
}

async fn collect_node(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<BatchQuery>,
    Json(body): Json<CollectRequest>,
) -> Result<Json<CollectResponse>, ApiError> {
    let mode = query.mode.unwrap_or_default();
    let wet = query.wet.unwrap_or(false);
    let source = body.source.unwrap_or(CollectionSource::Qr);

    let (node, collection, totem) = {
        let mut runtime = state.heap()?;
        runtime.record_request(mode, wet);
        let node = heap::collect(&mut runtime, mode, wet, &id, source)
            .ok_or_else(|| error(StatusCode::NOT_FOUND, "sphere not found"))?;
        let nodes = heap::build_nodes(mode, wet, &runtime);
        let totem = heap::totem(
            &nodes,
            heap::realert_timeout(&runtime),
            runtime.auto_realert_demo,
        );
        (node, heap::collection_summary(&nodes), totem)
    };

    state.persist().await?;
    tracing::info!(node = %id, source = ?source, "sphere collected");
    Ok(Json(CollectResponse {
        node,
        collection,
        totem,
    }))
}

#[derive(Deserialize)]
struct DemoQuery {
    mode: Option<Mode>,
    wet: Option<bool>,
}

async fn demo_action(
    State(state): State<AppState>,
    AxumPath(action): AxumPath<String>,
    Query(query): Query<DemoQuery>,
) -> Result<Json<Value>, ApiError> {
    let mode = query.mode.unwrap_or_default();
    let wet = query.wet.unwrap_or(false);

    let (affected, auto_realert) = {
        let mut runtime = state.heap()?;
        runtime.record_request(mode, wet);
        let affected = match action.as_str() {
            "risk" => heap::trigger_demo(&mut runtime, mode, RiskLevel::Risk),
            "critical" => heap::trigger_demo(&mut runtime, mode, RiskLevel::Critical),
            "dry" => heap::step_dry(&mut runtime, mode),
            "auto" => {
                runtime.auto_realert_demo = !runtime.auto_realert_demo;
                1
            }
            "collect" => heap::collect_demo(&mut runtime, 3).len(),
            "reset-collection" => {
                runtime.collected.clear();
                0
            }
            _ => return Err(error(StatusCode::BAD_REQUEST, "unknown demo action")),
        };
        (affected, runtime.auto_realert_demo)
    };
    state.persist().await?;

    let totem = {
        let runtime = state.heap()?;
        let nodes = heap::build_nodes(mode, wet, &runtime);
        heap::totem(
            &nodes,
            heap::realert_timeout(&runtime),
            runtime.auto_realert_demo,
        )
    };
    heap::dispatch_totem(&totem);

    Ok(Json(json!({
        "ok": true,
        "action": action,
        "affected": affected,
        "autoRealert": auto_realert,
        "totem": totem,
    })))
}

async fn ingest(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<IngestPayload>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    if !ingest_authorized(&headers) {
        return Err(error(
            StatusCode::UNAUTHORIZED,
            "invalid sensor gateway token",
        ));
    }
    let payload = payload.into_batch();
    if payload.schema_version != 1 {
        return Err(error(StatusCode::BAD_REQUEST, "unsupported schema_version"));
    }
    if payload.batch_id != BATCH_ID {
        return Err(error(StatusCode::NOT_FOUND, "batch not found"));
    }
    if payload.snapshots.is_empty() || payload.snapshots.len() > 500 {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "snapshots must contain between 1 and 500 items",
        ));
    }

    if payload.snapshots.iter().any(|snapshot| {
        snapshot.node_id.trim().is_empty()
            || snapshot
                .slot_id
                .as_deref()
                .is_some_and(|slot| slot.trim().is_empty())
    }) {
        return Err(error(StatusCode::BAD_REQUEST, "node_id is required"));
    }
    if payload
        .snapshots
        .iter()
        .any(|snapshot| snapshot.telemetry.clock_hours_remaining.is_some())
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "clock_hours_remaining must stay null until the model is validated",
        ));
    }
    if payload.snapshots.iter().any(|snapshot| {
        let telemetry = &snapshot.telemetry;
        !within(telemetry.temperature_c, -40.0, 125.0)
            || !within(telemetry.humidity_pct, 0.0, 100.0)
            || !within(telemetry.moisture_wet_basis_pct, 0.0, 100.0)
            || !within(telemetry.moisture_dry_basis_pct, 0.0, 100.0)
            || !within(telemetry.battery_v, 0.0, 6.0)
            || !within(telemetry.edge_risk_index, 0.0, 100.0)
            || telemetry
                .rssi_dbm
                .is_some_and(|value| !(-127..=0).contains(&value))
            || snapshot.node_id.len() > 128
            || snapshot
                .slot_id
                .as_ref()
                .is_some_and(|slot| slot.len() > 64)
    }) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "telemetry value is outside the accepted range",
        ));
    }

    tracing::info!(yard_id = ?payload.yard_id, crop_mode = ?payload.crop_mode, snapshots = payload.snapshots.len(), "received gateway ingest batch");

    let mut accepted = 0usize;
    let mut duplicates = 0usize;
    let mut unknown = 0usize;
    let mut accepted_snapshots = Vec::new();
    for snapshot in &payload.snapshots {
        let position_id = snapshot.slot_id.as_deref().unwrap_or(&snapshot.node_id);
        let mut telemetry = snapshot.telemetry.clone();
        let device_id = snapshot.node_id.as_str();
        telemetry.hardware_id = Some(snapshot.node_id.clone());
        let inserted = if let Some(database) = &state.mongo {
            database
                .store_reading(
                    &payload.batch_id,
                    position_id,
                    device_id,
                    snapshot.seq,
                    telemetry.clone(),
                    heap::now_ms(),
                )
                .await
                .map_err(|err| {
                    tracing::error!(error = %err, "MongoDB reading persistence failed");
                    error(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "could not save sensor reading",
                    )
                })?
        } else {
            let key = format!("{}:{}:{}", payload.batch_id, device_id, snapshot.seq);
            state
                .seen
                .lock()
                .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "state lock poisoned"))?
                .insert(key)
        };

        if !inserted {
            duplicates += 1;
        } else {
            accepted += 1;
            if heap::node_exists(position_id) {
                accepted_snapshots.push((snapshot, position_id.to_string(), telemetry));
            } else {
                unknown += 1;
            }
        }
    }

    // Apply newly accepted readings to the live heap, then persist one state snapshot.
    let mut stored = 0usize;
    {
        let mut runtime = state.heap()?;
        for (reading, position_id, telemetry) in accepted_snapshots {
            if heap::record_reading(&mut runtime, &position_id, reading.seq, telemetry) {
                stored += 1;
            }
        }
    }
    if stored > 0 {
        state.persist().await?;
    }

    Ok((
        StatusCode::ACCEPTED,
        Json(json!({
            "batchId": payload.batch_id,
            "accepted": accepted,
            "duplicates": duplicates,
            "stored": stored,
            "unknown": unknown,
            "schemaVersion": payload.schema_version
        })),
    ))
}

/// Optional shared secret for gateway uploads. Configure before connecting a
/// physical hub; local development remains easy when the variable is unset.
fn ingest_authorized(headers: &HeaderMap) -> bool {
    let Some(expected) = std::env::var("SAFEHEAP_INGEST_TOKEN")
        .ok()
        .filter(|value| !value.trim().is_empty())
    else {
        return true;
    };
    headers
        .get("x-safeheap-token")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|provided| provided == expected)
}

fn within(value: Option<f64>, min: f64, max: f64) -> bool {
    value.is_none_or(|value| value.is_finite() && (min..=max).contains(&value))
}

async fn close_batch(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    if id != BATCH_ID {
        return Err(error(StatusCode::NOT_FOUND, "batch not found"));
    }

    let bytes = serde_json::to_vec(&body)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "body is not valid JSON"))?;
    let digest = Sha256::digest(&bytes);
    let sha256 = hex::encode(digest);
    let closed_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default();

    state
        .closed
        .lock()
        .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "state lock poisoned"))?
        .insert(id.clone(), sha256.clone());

    if let Some(database) = &state.mongo {
        database
            .save_closed_batch(&id, &sha256, closed_at)
            .await
            .map_err(|err| {
                tracing::error!(error = %err, "MongoDB certificate persistence failed");
                error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "could not save certificate record",
                )
            })?;
    }

    Ok(Json(json!({
        "batchId": id,
        "sha256": sha256,
        "closedAtEpoch": closed_at
    })))
}

fn static_dir() -> Option<String> {
    let candidates = [
        std::env::var("WEB_DIST").ok(),
        Some("../web/dist".to_string()),
        Some("web/dist".to_string()),
    ];
    candidates
        .into_iter()
        .flatten()
        .find(|dir| Path::new(dir).join("index.html").exists())
}

/// Auto re-alert watchdog: clears stale raked flags and re-pushes the totem.
fn spawn_realert_watchdog(state: AppState) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_millis(1_000));
        loop {
            ticker.tick().await;
            let re_alert = {
                let Ok(mut runtime) = state.heap.lock() else {
                    break;
                };
                let mode = runtime.last_mode;
                let wet = runtime.last_wet;
                let timeout = heap::realert_timeout(&runtime);
                if !heap::release_stale(&mut runtime, mode, wet, timeout) {
                    None
                } else {
                    let nodes = heap::build_nodes(mode, wet, &runtime);
                    let totem = heap::totem(&nodes, timeout, runtime.auto_realert_demo);
                    Some(totem)
                }
            };
            if let Some(totem) = re_alert {
                tracing::warn!(color = ?totem.color, "auto re-alert: pocket still wet after raking");
                if let Err(err) = state.persist().await {
                    tracing::error!(?err, "could not persist auto re-alert state");
                }
                heap::dispatch_totem(&totem);
            }
        }
    });
}

#[tokio::main]
async fn main() {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let state = match AppState::new().await {
        Ok(state) => state,
        Err(err) => {
            tracing::error!(error = %err, "SafeHeap startup failed");
            return;
        }
    };
    spawn_realert_watchdog(state.clone());

    let api = Router::new()
        .route("/health", get(health))
        .route("/batches/{id}", get(get_batch))
        .route("/batches/{id}/close", post(close_batch))
        .route("/ingest", post(ingest))
        .route("/heap/nodes/{id}/rake", post(rake_node))
        .route("/heap/nodes/{id}/ping", post(ping_node))
        .route("/heap/nodes/{id}/collect", post(collect_node))
        .route("/heap/demo/{action}", post(demo_action))
        .with_state(state);

    let mut app = Router::new().nest("/api", api);

    if let Some(dir) = static_dir() {
        let index = Path::new(&dir).join("index.html");
        tracing::info!("serving frontend from {dir}");
        app = app.fallback_service(ServeDir::new(dir).not_found_service(ServeFile::new(index)));
    } else {
        tracing::info!(
            "frontend build not found; run `bun run build` in web/ for single-process serving"
        );
    }

    // Same-origin hosting works without CORS. For a separate Vercel frontend,
    // allow only its exact origin(s), supplied as comma-separated values.
    let allowed_origins = std::env::var("SAFEHEAP_ALLOWED_ORIGINS")
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|origin| !origin.is_empty())
        .filter_map(|origin| match origin.parse::<HeaderValue>() {
            Ok(value) => Some(value),
            Err(err) => {
                tracing::warn!(origin, error = %err, "ignoring invalid CORS origin");
                None
            }
        })
        .collect::<Vec<_>>();
    let app = app
        .layer(
            CorsLayer::new()
                .allow_origin(AllowOrigin::list(allowed_origins))
                .allow_methods([Method::GET, Method::POST])
                .allow_headers([header::CONTENT_TYPE]),
        )
        .layer(TraceLayer::new_for_http());

    let port = std::env::var("SAFEHEAP_PORT")
        .or_else(|_| std::env::var("PORT"))
        .ok()
        .filter(|value| !value.is_empty() && value != "0")
        .unwrap_or_else(|| "8080".into());
    let host = std::env::var("SAFEHEAP_HOST").unwrap_or_else(|_| "0.0.0.0".into());
    let addr: SocketAddr = format!("{host}:{port}")
        .parse()
        .expect("valid bind address");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("bind configured host and port");
    tracing::info!("SafeHeap API listening on http://{addr}");
    axum::serve(listener, app).await.expect("server error");
}
