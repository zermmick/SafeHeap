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
    http::StatusCode,
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tower_http::{
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};
use tracing_subscriber::EnvFilter;

use data::{BATCH_ID, Mode};
use heap::{CollectionSource, HeapRuntime, RiskLevel, SphereNode, TotemCommand};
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

        // Local demo mode starts with simulated devices. MongoDB mode only
        // reports spheres detected by actual ingested readings.
        if mongo.is_none() {
            heap::seed_detected(&mut runtime);
        }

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
        self.heap
            .lock()
            .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "heap state lock poisoned"))
    }

    /// Keep a local recovery copy and write the active heap state to Atlas.
    async fn persist(&self) -> Result<(), ApiError> {
        let _serial = self.persist_gate.lock().await;
        // Always persist the newest heap snapshot. A request can wait on this
        // gate after another request has already changed the live heap.
        let snapshot = { self.heap()?.clone() };
        let local_saved = store::save(&self.state_path, &snapshot);
        if !local_saved && self.mongo.is_none() {
            return Err(error(StatusCode::SERVICE_UNAVAILABLE, "could not save batch state"));
        }
        if let Some(database) = &self.mongo {
            database
                .save_heap(BATCH_ID, &snapshot)
                .await
                .map_err(|err| {
                    tracing::error!(error = %err, "MongoDB state persistence failed");
                    error(StatusCode::SERVICE_UNAVAILABLE, "could not save batch state")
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
    node_id: String,
    seq: u64,
    moisture: Option<f64>,
    temperature: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IngestRequest {
    schema_version: u32,
    batch_id: String,
    snapshots: Vec<Snapshot>,
}

async fn health(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    if let Some(database) = &state.mongo {
        database.ping().await.map_err(|err| {
            tracing::error!(error = %err, "MongoDB health check failed");
            error(StatusCode::SERVICE_UNAVAILABLE, "MongoDB Atlas is unavailable")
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
    Json(payload): Json<IngestRequest>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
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

    if payload.snapshots.iter().any(|snapshot| snapshot.node_id.trim().is_empty()) {
        return Err(error(StatusCode::BAD_REQUEST, "node_id is required"));
    }

    let mut accepted = 0usize;
    let mut duplicates = 0usize;
    let mut unknown = 0usize;
    let mut accepted_snapshots = Vec::new();
    for snapshot in &payload.snapshots {
        let inserted = if let Some(database) = &state.mongo {
            database
                .store_reading(
                    &payload.batch_id,
                    &snapshot.node_id,
                    snapshot.seq,
                    snapshot.moisture,
                    snapshot.temperature,
                    heap::now_ms(),
                )
                .await
                .map_err(|err| {
                    tracing::error!(error = %err, "MongoDB reading persistence failed");
                    error(StatusCode::SERVICE_UNAVAILABLE, "could not save sensor reading")
                })?
        } else {
            let key = format!("{}:{}:{}", payload.batch_id, snapshot.node_id, snapshot.seq);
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
            if heap::node_exists(&snapshot.node_id) {
                accepted_snapshots.push(snapshot);
            } else {
                unknown += 1;
            }
        }
    }

    // Apply newly accepted readings to the live heap, then persist one state snapshot.
    let mut stored = 0usize;
    {
        let mut runtime = state.heap()?;
        for reading in accepted_snapshots {
            if heap::record_reading(
                &mut runtime,
                &reading.node_id,
                reading.seq,
                reading.moisture,
                reading.temperature,
            ) {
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
                error(StatusCode::SERVICE_UNAVAILABLE, "could not save certificate record")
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

    // The production website is served from this same origin, and Vite proxies
    // local development API requests. Do not expose write endpoints to every
    // origin through a permissive CORS policy.
    let app = app.layer(TraceLayer::new_for_http());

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
