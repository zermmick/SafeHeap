//! Crystal-lattice heap model: 27 spheres on a 3 x 3 x 3 orthogonal lattice,
//! the raking state machine, the yard totem command, and gateway dispatch.

use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::data::{Mode, Status};

pub const GATEWAY_TOTEM_URL: &str = "http://127.0.0.1:8099/api/totem";
pub const GATEWAY_PING_URL: &str = "http://127.0.0.1:8099/api/ping";
pub const DEMO_REALERT_SECS: u64 = 20;
pub const PROD_REALERT_SECS: u64 = 7_200;
pub const MIN_DRY_DROP: f64 = 0.5;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum RiskLevel {
    Unknown,
    Normal,
    Risk,
    Critical,
}

/// The wire label for a risk level (`NORMAL`, `RISK`, ...), matching the serde
/// form the firmware contract and the dashboards use.
pub fn risk_level_label(level: RiskLevel) -> String {
    serde_json::to_value(level)
        .ok()
        .and_then(|value| value.as_str().map(str::to_string))
        .unwrap_or_else(|| "UNKNOWN".to_string())
}

/// Where a risk value came from. The hub is authoritative; the server only
/// derives a value for legacy v1 uploads that have no hub decision.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RiskSource {
    Unknown,
    Legacy,
    Hub,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum Layer {
    Surface,
    Mid,
    Bottom,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum TotemColor {
    Green,
    Orange,
    Red,
}

/// How a sphere was recovered. Raking is a heap action, never a collection.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum CollectionSource {
    Qr,
    Nfc,
    Gateway,
    Demo,
    Manual,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SphereNode {
    pub id: String,
    pub zone: &'static str,
    pub layer: Layer,
    /// Lattice coordinates (column, row, layer) used to draw crystal bonds.
    pub grid: [usize; 3],
    /// Scene position; spacing is exaggerated so the spheres stay touchable.
    pub position: [f64; 3],
    /// Real offset from the host sphere in metres (+x east, +y up, +z north).
    pub offset_m: [f64; 3],
    pub distance_m: f64,
    pub host: bool,
    pub moisture: Option<f64>,
    pub temperature: Option<f64>,
    pub telemetry: Option<SensorTelemetry>,
    pub risk_level: RiskLevel,
    pub risk_source: RiskSource,
    pub device_id: Option<String>,
    pub boot_id: Option<String>,
    pub seq: Option<u64>,
    pub captured_at_ms: Option<i64>,
    pub received_at_ms: Option<i64>,
    pub timestamp_quality: Option<String>,
    pub quality_flags: Vec<String>,
    pub calculation_version: Option<String>,
    pub simulated: bool,
    pub raked: bool,
    pub raked_at_ms: Option<i64>,
    pub moisture_at_rake: Option<f32>,
    pub detected: bool,
    pub last_seen_ms: Option<i64>,
    pub collected: bool,
    pub collected_at_ms: Option<i64>,
    pub collection_source: Option<CollectionSource>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TotemCommand {
    pub color: TotemColor,
    pub alert_active: bool,
    pub active_alert_nodes: Vec<String>,
    pub realert_secs: u64,
    pub auto_realert: bool,
    pub server_now_ms: i64,
}

impl Mode {
    /// Risk comes from sensor telemetry only; the shared band decides the line.
    pub fn risk_level(self, moisture: f64) -> RiskLevel {
        match self.status(moisture) {
            Status::Red => RiskLevel::Critical,
            Status::Watch => RiskLevel::Risk,
            Status::Green => RiskLevel::Normal,
        }
    }
}

const COLS: usize = 3;
const ROWS: usize = 3;
const X_ORIGIN: f64 = -1.5;
const X_STEP: f64 = 1.5;
const Z_ROW: [f64; ROWS] = [-1.5, 0.0, 1.5];
const LAYER_Y: [f64; 3] = [3.35, 2.0, 0.7];
const LAYERS: [Layer; 3] = [Layer::Surface, Layer::Mid, Layer::Bottom];

/// Configured placement geometry, in metres. This is a plan, not a field RF test.
///
/// One configured sphere is the host and is the origin for planned offsets.
/// The planned grid has 20 cm pitch and a maximum pair distance below 1 m.
/// Actual ESP-NOW performance in a loaded heap still needs a field test.
///
/// The 3D scene deliberately exaggerates the spacing so the spheres stay
/// touchable on a tablet; `offset_m` and `distance_m` describe configured values.
pub const PITCH_M: f64 = 0.2;
pub const RANGE_M: f64 = 1.0;
/// Grid cell of the host sphere: centre column, centre row, mid-core layer.
pub const HOST_GRID: [usize; 3] = [1, 1, 1];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshGeometry {
    pub host_id: String,
    pub pitch_m: f64,
    pub max_from_host_m: f64,
    pub max_pair_m: f64,
    pub range_m: f64,
    pub within_budget: bool,
    pub sphere_count: usize,
}

/// Offset in metres from the host sphere: `+x` east, `+y` up, `+z` north.
pub fn offset_m(grid: [usize; 3]) -> [f64; 3] {
    [
        (grid[0] as f64 - HOST_GRID[0] as f64) * PITCH_M,
        (HOST_GRID[2] as f64 - grid[2] as f64) * PITCH_M,
        (grid[1] as f64 - HOST_GRID[1] as f64) * PITCH_M,
    ]
}

pub fn host_id() -> String {
    layout()
        .into_iter()
        .find(|spec| spec.grid == HOST_GRID)
        .map(|spec| spec.id)
        .unwrap_or_default()
}

fn round3(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

fn offset_distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

/// Geometry computed from the configured trellis dimensions.
pub fn mesh() -> MeshGeometry {
    let specs = layout();
    let mut max_from_host: f64 = 0.0;
    let mut max_pair: f64 = 0.0;
    for (i, a) in specs.iter().enumerate() {
        let a_offset = offset_m(a.grid);
        max_from_host = max_from_host.max(offset_distance(a_offset, [0.0; 3]));
        for b in specs.iter().skip(i + 1) {
            max_pair = max_pair.max(offset_distance(a_offset, offset_m(b.grid)));
        }
    }
    MeshGeometry {
        host_id: host_id(),
        pitch_m: PITCH_M,
        max_from_host_m: round3(max_from_host),
        max_pair_m: round3(max_pair),
        range_m: RANGE_M,
        within_budget: max_pair < RANGE_M,
        sphere_count: specs.len(),
    }
}

/// Zone assignment per lattice cell (row-major: index = row * COLS + col).
/// One 3 × 3 matrix per depth layer, so every plan cell A1–C3 holds exactly
/// one sphere on each layer.
const LAYER_ZONES: [[&str; 9]; 3] = [
    ["A1", "A2", "A3", "B1", "B2", "B3", "C1", "C2", "C3"],
    ["A1", "A2", "A3", "B1", "B2", "B3", "C1", "C2", "C3"],
    ["A1", "A2", "A3", "B1", "B2", "B3", "C1", "C2", "C3"],
];

#[derive(Clone, Debug)]
pub struct NodeSpec {
    pub id: String,
    pub zone: &'static str,
    pub layer: Layer,
    pub grid: [usize; 3],
    pub position: [f64; 3],
}

pub fn layout() -> Vec<NodeSpec> {
    let mut specs = Vec::with_capacity(27);
    let mut ordinals: HashMap<&'static str, usize> = HashMap::new();
    for (layer_index, zones) in LAYER_ZONES.iter().enumerate() {
        for (cell, zone) in zones.iter().enumerate() {
            let row = cell / COLS;
            let col = cell % COLS;
            let ordinal = ordinals.entry(zone).or_insert(0);
            *ordinal += 1;
            specs.push(NodeSpec {
                id: format!("{zone}-{ordinal}"),
                zone,
                layer: LAYERS[layer_index],
                grid: [col, row, layer_index],
                position: [
                    X_ORIGIN + col as f64 * X_STEP,
                    LAYER_Y[layer_index],
                    Z_ROW[row],
                ],
            });
        }
    }
    specs
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RakeInfo {
    pub at_ms: i64,
    pub moisture: f32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SensorTelemetry {
    #[serde(alias = "hardware_id", alias = "device_id", alias = "deviceId")]
    pub hardware_id: Option<String>,
    #[serde(alias = "boot_id", alias = "bootId")]
    pub boot_id: Option<String>,
    #[serde(
        alias = "sht4x_temp_c",
        alias = "sht4xTempC",
        alias = "temperature",
        alias = "temperature_c"
    )]
    pub temperature_c: Option<f64>,
    #[serde(
        alias = "sht4x_rh_pct",
        alias = "sht4xRhPct",
        alias = "rh_pct",
        alias = "humidity_pct"
    )]
    pub humidity_pct: Option<f64>,
    #[serde(
        alias = "moisture",
        alias = "emc_wet_basis_pct",
        alias = "moisture_wet_basis_pct"
    )]
    pub moisture_wet_basis_pct: Option<f64>,
    #[serde(alias = "emc_dry_basis_pct", alias = "moisture_dry_basis_pct")]
    pub moisture_dry_basis_pct: Option<f64>,
    #[serde(alias = "cap_pads_raw", alias = "pads_raw")]
    pub cap_pads_raw: Option<[u16; 4]>,
    #[serde(alias = "pads_contact")]
    pub pads_contact: Option<[bool; 4]>,
    #[serde(alias = "dielectric_est_er")]
    pub dielectric_est_er: Option<f64>,
    #[serde(alias = "battery_v")]
    pub battery_v: Option<f64>,
    #[serde(alias = "rssi_dbm")]
    pub rssi_dbm: Option<i32>,
    #[serde(alias = "firmware_version", alias = "fw_version")]
    pub firmware_version: Option<String>,
    #[serde(alias = "calibration_id")]
    pub calibration_id: Option<String>,
    #[serde(alias = "timestamp_epoch", alias = "timestamp_ms")]
    pub timestamp_epoch: Option<i64>,
    #[serde(alias = "captured_at_epoch_ms", alias = "capturedAtEpochMs")]
    pub captured_at_epoch_ms: Option<i64>,
    #[serde(alias = "timestamp_quality", alias = "timestampQuality")]
    pub timestamp_quality: Option<String>,
    #[serde(alias = "quality_flags", alias = "qualityFlags")]
    pub quality_flags: Option<Vec<String>>,
    #[serde(alias = "water_activity", alias = "waterActivity")]
    pub water_activity: Option<f64>,
    #[serde(alias = "calculation_version", alias = "calculationVersion")]
    pub calculation_version: Option<String>,
    #[serde(alias = "risk_level", alias = "riskLevel")]
    pub risk_level: Option<RiskLevel>,
    #[serde(alias = "risk_index")]
    pub edge_risk_index: Option<f64>,
    #[serde(alias = "clock_hours_remaining")]
    pub clock_hours_remaining: Option<f64>,
    #[serde(alias = "status_color")]
    pub status_color: Option<String>,
    #[serde(alias = "find_me_active")]
    pub find_me_active: Option<bool>,
    #[serde(alias = "batch_sha256_chain", alias = "chain_head")]
    pub batch_sha256_chain: Option<String>,
    pub hmac: Option<String>,
    pub zone: Option<String>,
}

impl SensorTelemetry {
    fn has_packet_data(&self) -> bool {
        self.hardware_id.is_some()
            || self.boot_id.is_some()
            || self.temperature_c.is_some()
            || self.humidity_pct.is_some()
            || self.moisture_wet_basis_pct.is_some()
            || self.moisture_dry_basis_pct.is_some()
            || self.cap_pads_raw.is_some()
            || self.pads_contact.is_some()
            || self.dielectric_est_er.is_some()
            || self.battery_v.is_some()
            || self.rssi_dbm.is_some()
            || self.firmware_version.is_some()
            || self.calibration_id.is_some()
            || self.timestamp_epoch.is_some()
            || self.captured_at_epoch_ms.is_some()
            || self.timestamp_quality.is_some()
            || self.quality_flags.is_some()
            || self.water_activity.is_some()
            || self.calculation_version.is_some()
            || self.risk_level.is_some()
            || self.edge_risk_index.is_some()
            || self.status_color.is_some()
            || self.find_me_active.is_some()
            || self.batch_sha256_chain.is_some()
            || self.hmac.is_some()
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LastReading {
    pub moisture: Option<f64>,
    pub temperature: Option<f64>,
    pub seq: u64,
    pub at_ms: i64,
    pub captured_at_ms: Option<i64>,
    pub device_id: Option<String>,
    pub boot_id: Option<String>,
    pub risk_level: Option<RiskLevel>,
    pub telemetry: SensorTelemetry,
}

/// One stored demo report, kept so the yard and the exporter can draw a trend
/// without MongoDB. The durable store keeps every reading; this bounded ring is
/// the local-json fallback, capped to the same window the readings API reads.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredReading {
    pub id: String,
    pub device_id: Option<String>,
    pub seq: u64,
    pub at_ms: i64,
    pub captured_at_ms: Option<i64>,
    pub moisture: Option<f64>,
    pub temperature: Option<f64>,
    pub risk_level: Option<RiskLevel>,
}

/// Below the API's 4,000-row read window so a local snapshot stays small.
pub const HISTORY_MAX_ROWS: usize = 2_000;
/// At most this many points per sphere; the readings API clamps to 200.
pub const HISTORY_PER_NODE: usize = 200;

/// Latest hub upload metadata. Stored with the heap so the website can show
/// receipt time and queue health without inventing a freshness threshold.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GatewayState {
    pub hub_id: Option<String>,
    pub hub_boot_id: Option<String>,
    pub received_at_ms: Option<i64>,
    pub firmware_version: Option<String>,
    pub wifi_online: Option<bool>,
    pub storage_healthy: Option<bool>,
    pub queue_depth: Option<u32>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionEvent {
    pub at_ms: i64,
    pub source: CollectionSource,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionSummary {
    pub expected: usize,
    pub detected: usize,
    pub collected: usize,
    pub left: usize,
    pub collected_nodes: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct HeapRuntime {
    pub raked: HashMap<String, RakeInfo>,
    /// Demo-only moisture overrides, keyed by sphere id.
    pub moisture: HashMap<String, f64>,
    /// Latest reading received from the gateway, keyed by sphere id.
    pub readings: HashMap<String, LastReading>,
    /// Bounded history of received demo readings, oldest first.
    pub history: Vec<StoredReading>,
    /// Recovery events. Deliberately separate from `raked`.
    pub collected: HashMap<String, CollectionEvent>,
    pub gateway: GatewayState,
    pub auto_realert_demo: bool,
    pub last_mode: Mode,
    pub last_wet: bool,
}

impl HeapRuntime {
    pub fn record_request(&mut self, mode: Mode, wet: bool) {
        self.last_mode = mode;
        self.last_wet = wet;
    }

    /// Drop entries for spheres that are not in the current lattice, so a
    /// snapshot from an older layout cannot resurrect them. Stored history is
    /// left alone: it is a record of reports the hub actually sent, including
    /// live spheres that were never planned positions.
    pub fn prune_unknown(&mut self) {
        let known: HashSet<String> = layout().into_iter().map(|spec| spec.id).collect();
        self.raked.retain(|id, _| known.contains(id));
        self.moisture.retain(|id, _| known.contains(id));
        self.readings.retain(|id, _| known.contains(id));
        self.collected.retain(|id, _| known.contains(id));
    }
}

pub fn realert_timeout(runtime: &HeapRuntime) -> u64 {
    if runtime.auto_realert_demo {
        return DEMO_REALERT_SECS;
    }
    std::env::var("SAFEHEAP_REALERT_SECS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|secs| *secs > 0)
        .unwrap_or(PROD_REALERT_SECS)
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

pub fn build_nodes(mode: Mode, _wet: bool, runtime: &HeapRuntime) -> Vec<SphereNode> {
    layout()
        .into_iter()
        .map(|spec| {
            let reading = runtime.readings.get(&spec.id);
            let moisture = runtime
                .moisture
                .get(&spec.id)
                .copied()
                .or_else(|| reading.and_then(|reading| reading.moisture));
            let temperature = reading.and_then(|reading| reading.temperature);
            let simulated = runtime.moisture.contains_key(&spec.id);
            let risk_level = if simulated {
                moisture.map_or(RiskLevel::Unknown, |value| mode.risk_level(value))
            } else if let Some(hub_risk) = reading.and_then(|item| item.risk_level) {
                hub_risk
            } else if let Some(value) = moisture {
                mode.risk_level(value)
            } else {
                RiskLevel::Unknown
            };
            let risk_source = if simulated {
                RiskSource::Legacy
            } else if reading.is_some_and(|item| item.risk_level.is_some()) {
                RiskSource::Hub
            } else if moisture.is_some() {
                RiskSource::Legacy
            } else {
                RiskSource::Unknown
            };
            let rake = runtime
                .raked
                .get(&spec.id)
                .copied()
                .filter(|_| matches!(risk_level, RiskLevel::Risk | RiskLevel::Critical));
            let collected = runtime.collected.get(&spec.id).copied();
            let detected =
                reading.is_some_and(|item| item.seq > 0 || item.telemetry.has_packet_data());
            let last_seen_ms = detected.then(|| reading.map(|item| item.at_ms)).flatten();
            let offset = offset_m(spec.grid);
            SphereNode {
                id: spec.id,
                zone: spec.zone,
                layer: spec.layer,
                grid: spec.grid,
                position: spec.position,
                offset_m: [round3(offset[0]), round3(offset[1]), round3(offset[2])],
                distance_m: round3(offset_distance(offset, [0.0; 3])),
                host: spec.grid == HOST_GRID,
                moisture: moisture.map(round1),
                temperature,
                telemetry: reading.map(|item| item.telemetry.clone()),
                risk_level,
                risk_source,
                device_id: reading.and_then(|item| item.device_id.clone()),
                boot_id: reading.and_then(|item| item.boot_id.clone()),
                seq: reading.map(|item| item.seq),
                captured_at_ms: reading.and_then(|item| item.captured_at_ms),
                received_at_ms: last_seen_ms,
                timestamp_quality: reading
                    .and_then(|item| item.telemetry.timestamp_quality.clone()),
                quality_flags: reading
                    .and_then(|item| item.telemetry.quality_flags.clone())
                    .unwrap_or_default(),
                calculation_version: reading
                    .and_then(|item| item.telemetry.calculation_version.clone()),
                simulated,
                raked: rake.is_some(),
                raked_at_ms: rake.map(|info| info.at_ms),
                moisture_at_rake: rake.map(|info| info.moisture),
                detected,
                last_seen_ms,
                collected: collected.is_some(),
                collected_at_ms: collected.map(|event| event.at_ms),
                collection_source: collected.map(|event| event.source),
            }
        })
        .collect()
}

pub fn totem(nodes: &[SphereNode], realert_secs: u64, auto_realert: bool) -> TotemCommand {
    let critical: Vec<String> = nodes
        .iter()
        .filter(|node| node.risk_level == RiskLevel::Critical && !node.raked)
        .map(|node| node.id.clone())
        .collect();
    if !critical.is_empty() {
        return TotemCommand {
            color: TotemColor::Red,
            alert_active: true,
            active_alert_nodes: critical,
            realert_secs,
            auto_realert,
            server_now_ms: now_ms(),
        };
    }

    let risk: Vec<String> = nodes
        .iter()
        .filter(|node| node.risk_level == RiskLevel::Risk && !node.raked)
        .map(|node| node.id.clone())
        .collect();
    if !risk.is_empty() {
        return TotemCommand {
            color: TotemColor::Orange,
            alert_active: true,
            active_alert_nodes: risk,
            realert_secs,
            auto_realert,
            server_now_ms: now_ms(),
        };
    }

    TotemCommand {
        color: TotemColor::Green,
        alert_active: false,
        active_alert_nodes: Vec::new(),
        realert_secs,
        auto_realert,
        server_now_ms: now_ms(),
    }
}

pub fn rake(runtime: &mut HeapRuntime, mode: Mode, wet: bool, id: &str) -> Option<SphereNode> {
    let node = build_nodes(mode, wet, runtime)
        .into_iter()
        .find(|node| node.id == id)?;
    let moisture = node.moisture?;
    runtime.raked.insert(
        id.to_string(),
        RakeInfo {
            at_ms: now_ms(),
            moisture: moisture as f32,
        },
    );
    build_nodes(mode, wet, runtime)
        .into_iter()
        .find(|node| node.id == id)
}

pub fn node_exists(id: &str) -> bool {
    layout().iter().any(|spec| spec.id == id)
}

/// Auto re-alert: a raked pocket that has not dried by 0.5% wb inside the
/// timeout window loses its raked flag, so the alert and totem return.
pub fn release_stale(runtime: &mut HeapRuntime, mode: Mode, wet: bool, timeout_secs: u64) -> bool {
    let nodes = build_nodes(mode, wet, runtime);
    let now = now_ms();
    let mut released = false;
    for node in &nodes {
        if !node.raked || node.risk_level == RiskLevel::Normal {
            continue;
        }
        let Some(rake) = runtime.raked.get(&node.id).copied() else {
            continue;
        };
        if now - rake.at_ms < timeout_secs as i64 * 1000 {
            continue;
        }
        let Some(moisture) = node.moisture else {
            continue;
        };
        if rake.moisture as f64 - moisture >= MIN_DRY_DROP {
            continue;
        }
        runtime.raked.remove(&node.id);
        released = true;
    }
    released
}

/// Demo trigger: push the C2 pocket into the requested risk band.
pub fn trigger_demo(runtime: &mut HeapRuntime, mode: Mode, level: RiskLevel) -> usize {
    let target = match (mode, level) {
        (Mode::Copra, RiskLevel::Risk) => 11.4,
        (Mode::Copra, _) => 13.6,
        (Mode::Peat, RiskLevel::Risk) => 17.7,
        (Mode::Peat, _) => 19.4,
    };
    let mut affected = 0;
    for spec in layout() {
        if spec.zone != "C2" {
            continue;
        }
        runtime.moisture.insert(spec.id.clone(), target);
        runtime.raked.remove(&spec.id);
        affected += 1;
    }
    affected
}

/// Demo: step the overridden pockets down one moisture band per press.
pub fn step_dry(runtime: &mut HeapRuntime, mode: Mode) -> usize {
    let orphans: Vec<String> = runtime.moisture.keys().cloned().collect();
    let layout = layout();
    let mut stepped = 0;
    for id in orphans {
        if !layout.iter().any(|spec| spec.id == id) {
            continue;
        }
        let current = runtime.moisture.get(&id).copied().unwrap_or_default();
        let next = round1(current - 1.5);
        if mode.risk_level(next) == RiskLevel::Normal {
            runtime.moisture.remove(&id);
            runtime.raked.remove(&id);
        } else {
            runtime.moisture.insert(id, next);
        }
        stepped += 1;
    }
    stepped
}

/// Store the latest gateway reading using server receipt time. Kept for the
/// existing callers and tests; v2 uploads pass the gateway receipt time instead.
#[allow(dead_code)]
pub fn record_reading(
    runtime: &mut HeapRuntime,
    id: &str,
    seq: u64,
    telemetry: SensorTelemetry,
) -> bool {
    record_reading_with(runtime, id, seq, telemetry, now_ms())
}

/// Store the latest gateway reading. Out-of-order and unknown spheres are
/// rejected. `received_at_ms` is gateway receipt time, never sensor capture time.
pub fn record_reading_with(
    runtime: &mut HeapRuntime,
    id: &str,
    seq: u64,
    telemetry: SensorTelemetry,
    received_at_ms: i64,
) -> bool {
    if !node_exists(id) {
        return false;
    }
    runtime.moisture.remove(id);
    let previous = runtime.readings.get(id).cloned();
    if let Some(existing) = &previous {
        if seq < existing.seq {
            return false;
        }
    }
    let moisture = telemetry.moisture_wet_basis_pct;
    let temperature = telemetry.temperature_c;
    let captured_at_ms = telemetry.captured_at_epoch_ms;
    let device_id = telemetry.hardware_id.clone();
    let boot_id = telemetry.boot_id.clone();
    let risk_level = telemetry.risk_level;
    runtime.readings.insert(
        id.to_string(),
        LastReading {
            moisture,
            temperature,
            seq,
            at_ms: received_at_ms,
            captured_at_ms,
            device_id: device_id.clone(),
            boot_id,
            risk_level,
            telemetry,
        },
    );
    push_history(
        runtime,
        StoredReading {
            id: id.to_string(),
            device_id,
            seq,
            at_ms: received_at_ms,
            captured_at_ms,
            moisture,
            temperature,
            risk_level,
        },
    );
    true
}

/// Store a live hub packet as a report in the batch record.
///
/// A live sphere reports under the hub's own device ID and has no planned
/// lattice slot, so the row goes into the stored history (which the readings
/// endpoint, the trend, the CSV and the record digest all read) and stays out
/// of `readings`, so the plan lattice never claims it as a configured position.
pub fn record_live_reading(
    runtime: &mut HeapRuntime,
    node_id: &str,
    seq: u64,
    telemetry: SensorTelemetry,
    received_at_ms: i64,
) {
    push_history(
        runtime,
        StoredReading {
            id: node_id.to_string(),
            device_id: Some(node_id.to_string()),
            seq,
            at_ms: received_at_ms,
            captured_at_ms: telemetry.captured_at_epoch_ms,
            moisture: telemetry.moisture_wet_basis_pct,
            temperature: telemetry.temperature_c,
            risk_level: telemetry.risk_level,
        },
    );
}

/// Append one report and keep the ring bounded: newest rows overall, and at
/// most `HISTORY_PER_NODE` per sphere. Both caps are applied to the newest end
/// so a long-running demo never drops the trend it is currently showing.
fn push_history(runtime: &mut HeapRuntime, row: StoredReading) {
    runtime.history.push(row);
    if runtime.history.len() > HISTORY_MAX_ROWS {
        let excess = runtime.history.len() - HISTORY_MAX_ROWS;
        runtime.history.drain(..excess);
    }
    let id = runtime
        .history
        .last()
        .map(|row| row.id.clone())
        .unwrap_or_default();
    let per_node = runtime.history.iter().filter(|row| row.id == id).count();
    if per_node > HISTORY_PER_NODE {
        let mut drop = per_node - HISTORY_PER_NODE;
        runtime.history.retain(|row| {
            if row.id == id && drop > 0 {
                drop -= 1;
                false
            } else {
                true
            }
        });
    }
}

pub fn collection_summary(nodes: &[SphereNode]) -> CollectionSummary {
    let collected_nodes: Vec<String> = nodes
        .iter()
        .filter(|node| node.collected)
        .map(|node| node.id.clone())
        .collect();
    let detected = nodes.iter().filter(|node| node.detected).count();
    CollectionSummary {
        expected: nodes.len(),
        detected,
        collected: collected_nodes.len(),
        left: nodes.len().saturating_sub(collected_nodes.len()),
        collected_nodes,
    }
}

/// Mark a sphere recovered. Re-scanning keeps the first event as the record.
pub fn collect(
    runtime: &mut HeapRuntime,
    mode: Mode,
    wet: bool,
    id: &str,
    source: CollectionSource,
) -> Option<SphereNode> {
    if !node_exists(id) {
        return None;
    }
    runtime
        .collected
        .entry(id.to_string())
        .or_insert(CollectionEvent {
            at_ms: now_ms(),
            source,
        });
    build_nodes(mode, wet, runtime)
        .into_iter()
        .find(|node| node.id == id)
}

pub fn collect_demo(runtime: &mut HeapRuntime, count: usize) -> Vec<String> {
    let targets: Vec<String> = layout()
        .into_iter()
        .filter(|spec| !runtime.collected.contains_key(&spec.id))
        .take(count)
        .map(|spec| spec.id)
        .collect();
    for id in &targets {
        runtime.collected.insert(
            id.clone(),
            CollectionEvent {
                at_ms: now_ms(),
                source: CollectionSource::Demo,
            },
        );
    }
    targets
}

fn gateway_url(var: &str, fallback: &str) -> String {
    std::env::var(var)
        .ok()
        .filter(|value| value.starts_with("http://"))
        .unwrap_or_else(|| fallback.to_string())
}

async fn post_json(url: &str, payload: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://") else {
        return false;
    };
    let (authority, path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, "/"),
    };
    if authority.is_empty() {
        return false;
    }
    let host = if authority.contains(':') {
        authority.to_string()
    } else {
        format!("{authority}:80")
    };
    let payload = payload.to_string();
    let path = path.to_string();
    let authority = authority.to_string();

    let attempt = async move {
        let mut stream = TcpStream::connect(host).await.ok()?;
        let request = format!(
            "POST {path} HTTP/1.1\r\nHost: {authority}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        );
        stream.write_all(request.as_bytes()).await.ok()?;
        stream.flush().await.ok()?;
        let mut buf = [0u8; 32];
        let read = stream.read(&mut buf).await.ok()?;
        Some(read > 0)
    };

    tokio::time::timeout(std::time::Duration::from_millis(600), attempt)
        .await
        .ok()
        .flatten()
        .unwrap_or(false)
}

pub fn totem_payload(command: &TotemCommand) -> String {
    json!({
        "color": command.color,
        "alertActive": command.alert_active,
        "activeAlertNodes": command.active_alert_nodes,
        "source": "safeheap-web",
    })
    .to_string()
}

/// Fire-and-forget totem push; an offline ESP32 gateway is ignored.
pub fn dispatch_totem(command: &TotemCommand) {
    let url = gateway_url("SAFEHEAP_TOTEM_URL", GATEWAY_TOTEM_URL);
    let body = totem_payload(command);
    tokio::spawn(async move {
        if post_json(&url, &body).await {
            tracing::info!("totem command pushed to gateway");
        }
    });
}

/// Find-me buzzer ping. Returns true when the gateway accepted the request.
pub async fn dispatch_ping(id: &str, zone: &str) -> bool {
    let url = gateway_url("SAFEHEAP_PING_URL", GATEWAY_PING_URL);
    let body = json!({ "nodeId": id, "zone": zone, "action": "ping" }).to_string();
    post_json(&url, &body).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trellis_fits_the_one_metre_mesh_budget() {
        let geometry = mesh();
        assert_eq!(geometry.sphere_count, 27);
        assert_eq!(geometry.host_id, host_id());
        assert!(!geometry.host_id.is_empty());
        assert!(geometry.max_from_host_m <= 0.5, "{geometry:?}");
        assert!(geometry.max_pair_m < RANGE_M, "{geometry:?}");
        assert!(geometry.within_budget);

        let nodes = build_nodes(Mode::Copra, false, &HeapRuntime::default());
        let hosts: Vec<_> = nodes.iter().filter(|node| node.host).collect();
        assert_eq!(hosts.len(), 1, "exactly one host sphere");
        assert_eq!(hosts[0].distance_m, 0.0);
        for node in &nodes {
            assert!(node.distance_m < RANGE_M, "{} is out of reach", node.id);
        }

        let mut nearest = f64::MAX;
        for (i, a) in nodes.iter().enumerate() {
            for b in nodes.iter().skip(i + 1) {
                nearest = nearest.min(offset_distance(a.offset_m, b.offset_m));
            }
        }
        assert!(
            (nearest - PITCH_M).abs() < 1e-9,
            "closest spheres are {nearest} m apart"
        );
    }

    fn runtime() -> HeapRuntime {
        HeapRuntime::default()
    }

    #[test]
    fn lattice_is_a_full_3x3x3_crystal() {
        let specs = layout();
        assert_eq!(specs.len(), 27);
        let mut cells: Vec<[usize; 3]> = specs.iter().map(|spec| spec.grid).collect();
        cells.sort();
        cells.dedup();
        assert_eq!(cells.len(), 27);
        // Every layer is a complete 3 × 3 matrix with one sphere per plan cell.
        for layer in 0..3 {
            let zones: HashSet<&str> = specs
                .iter()
                .filter(|spec| spec.grid[2] == layer)
                .map(|spec| spec.zone)
                .collect();
            assert_eq!(zones.len(), 9);
        }
        assert!(specs.iter().all(|spec| spec.position[1] > 0.0));
        let layers: std::collections::HashSet<usize> =
            specs.iter().map(|spec| spec.grid[2]).collect();
        assert_eq!(layers.len(), 3);
    }

    #[test]
    fn normal_pocket_auto_resets_raked() {
        let mut rt = runtime();
        rt.raked.insert(
            "C2-1".into(),
            RakeInfo {
                at_ms: now_ms(),
                moisture: 1.0,
            },
        );
        let nodes = build_nodes(Mode::Copra, false, &rt);
        let node = nodes.iter().find(|node| node.id == "C2-1").unwrap();
        assert_eq!(node.risk_level, RiskLevel::Unknown);
        assert_eq!(node.risk_source, RiskSource::Unknown);
        assert!(!node.raked);
    }

    #[test]
    fn totem_climbs_from_orange_to_red_and_back_to_green() {
        let mut rt = runtime();
        trigger_demo(&mut rt, Mode::Copra, RiskLevel::Risk);
        let orange = totem(&build_nodes(Mode::Copra, false, &rt), 20, true);
        assert_eq!(orange.color, TotemColor::Orange);
        assert!(orange.alert_active);
        assert_eq!(orange.active_alert_nodes.len(), 3);

        trigger_demo(&mut rt, Mode::Copra, RiskLevel::Critical);
        let red = totem(&build_nodes(Mode::Copra, false, &rt), 20, true);
        assert_eq!(red.color, TotemColor::Red);

        rake(&mut rt, Mode::Copra, false, "C2-1").unwrap();
        rake(&mut rt, Mode::Copra, false, "C2-2").unwrap();
        rake(&mut rt, Mode::Copra, false, "C2-3").unwrap();
        let green = totem(&build_nodes(Mode::Copra, false, &rt), 20, true);
        assert_eq!(green.color, TotemColor::Green);
        assert!(!green.alert_active);
    }

    #[test]
    fn raked_critical_stays_raked_until_it_dries() {
        let mut rt = runtime();
        trigger_demo(&mut rt, Mode::Copra, RiskLevel::Critical);
        let raked = rake(&mut rt, Mode::Copra, false, "C2-2").unwrap();
        assert!(raked.raked);
        assert_eq!(raked.risk_level, RiskLevel::Critical);
        assert_eq!(raked.moisture_at_rake, Some(13.6));

        // Fresh rake does not re-alert.
        assert!(!release_stale(&mut rt, Mode::Copra, false, 20));

        step_dry(&mut rt, Mode::Copra); // 13.6 -> 12.1 (still critical)
        let still = build_nodes(Mode::Copra, false, &rt);
        assert_eq!(
            still.iter().find(|n| n.id == "C2-2").unwrap().risk_level,
            RiskLevel::Critical
        );
        step_dry(&mut rt, Mode::Copra); // 12.1 -> 10.6 (risk, yellow)
        let yellow = build_nodes(Mode::Copra, false, &rt);
        let node = yellow.iter().find(|n| n.id == "C2-2").unwrap();
        assert_eq!(node.risk_level, RiskLevel::Risk);
        assert!(node.raked);
    }

    #[test]
    fn stale_rake_re_alerts_after_timeout_without_drying() {
        let mut rt = runtime();
        trigger_demo(&mut rt, Mode::Copra, RiskLevel::Risk);
        rake(&mut rt, Mode::Copra, false, "C2-3").unwrap();
        rt.raked.get_mut("C2-3").unwrap().at_ms = now_ms() - 21_000;
        assert!(release_stale(
            &mut rt,
            Mode::Copra,
            false,
            DEMO_REALERT_SECS
        ));
        let nodes = build_nodes(Mode::Copra, false, &rt);
        let node = nodes.iter().find(|n| n.id == "C2-3").unwrap();
        assert!(!node.raked);
        assert_eq!(totem(&nodes, 20, true).color, TotemColor::Orange);
    }

    #[test]
    fn a_dried_pocket_is_not_re_alerted() {
        let mut rt = runtime();
        trigger_demo(&mut rt, Mode::Copra, RiskLevel::Risk);
        rake(&mut rt, Mode::Copra, false, "C2-1").unwrap();
        step_dry(&mut rt, Mode::Copra); // 11.4 -> 9.8 => normal
        let node = build_nodes(Mode::Copra, false, &rt)
            .into_iter()
            .find(|n| n.id == "C2-1")
            .unwrap();
        assert_eq!(node.risk_level, RiskLevel::Unknown);
        assert_eq!(node.risk_source, RiskSource::Unknown);
        assert!(!node.raked);
    }

    #[test]
    fn collection_counts_expected_detected_and_left() {
        let mut rt = HeapRuntime::default();
        let summary = collection_summary(&build_nodes(Mode::Copra, false, &rt));
        assert_eq!(
            (
                summary.expected,
                summary.detected,
                summary.collected,
                summary.left
            ),
            (27, 0, 0, 27)
        );

        collect(&mut rt, Mode::Copra, false, "A1-1", CollectionSource::Qr).unwrap();
        collect(&mut rt, Mode::Copra, false, "A1-1", CollectionSource::Nfc).unwrap();
        let nodes = build_nodes(Mode::Copra, false, &rt);
        let summary = collection_summary(&nodes);
        assert_eq!(summary.collected, 1);
        assert_eq!(summary.left, 26);
        let node = nodes.iter().find(|node| node.id == "A1-1").unwrap();
        assert_eq!(node.collection_source, Some(CollectionSource::Qr));
        assert!(collect(&mut rt, Mode::Copra, false, "ZZ-9", CollectionSource::Qr).is_none());
    }

    #[test]
    fn ingest_reading_becomes_the_source_of_truth() {
        let mut rt = HeapRuntime::default();
        let telemetry = SensorTelemetry {
            moisture_wet_basis_pct: Some(13.6),
            temperature_c: Some(35.4),
            ..SensorTelemetry::default()
        };
        assert!(record_reading(&mut rt, "C2-1", 4, telemetry));
        let node = build_nodes(Mode::Copra, false, &rt)
            .into_iter()
            .find(|node| node.id == "C2-1")
            .unwrap();
        assert_eq!(node.moisture, Some(13.6));
        assert_eq!(node.temperature, Some(35.4));
        assert_eq!(node.risk_level, RiskLevel::Critical);
        assert!(node.detected);
        let old_telemetry = SensorTelemetry {
            moisture_wet_basis_pct: Some(9.0),
            ..SensorTelemetry::default()
        };
        assert!(!record_reading(&mut rt, "C2-1", 3, old_telemetry.clone()));
        assert!(!record_reading(&mut rt, "ZZ-9", 1, old_telemetry));
    }

    #[test]
    fn accepted_readings_keep_a_bounded_trend() {
        let mut rt = HeapRuntime::default();
        for seq in 1..=3 {
            let telemetry = SensorTelemetry {
                moisture_wet_basis_pct: Some(14.0 - seq as f64 * 0.5),
                ..SensorTelemetry::default()
            };
            assert!(record_reading_with(
                &mut rt,
                "C2-1",
                seq,
                telemetry,
                seq as i64 * 1_000
            ));
        }
        // A duplicate or out-of-order report must not add a chart point.
        let stale = SensorTelemetry {
            moisture_wet_basis_pct: Some(9.0),
            ..SensorTelemetry::default()
        };
        assert!(!record_reading_with(&mut rt, "C2-1", 2, stale, 500));
        assert_eq!(rt.history.len(), 3);
        assert_eq!(rt.history[0].moisture, Some(13.5));
        assert_eq!(rt.history[2].moisture, Some(12.5));
        assert_eq!(rt.history[2].at_ms, 3_000);

        // The per-sphere ring keeps the newest points, not the first ones.
        for seq in 4..=(HISTORY_PER_NODE as u64 + 5) {
            let telemetry = SensorTelemetry {
                moisture_wet_basis_pct: Some(11.0),
                ..SensorTelemetry::default()
            };
            assert!(record_reading_with(
                &mut rt,
                "C2-1",
                seq,
                telemetry,
                seq as i64 * 1_000
            ));
        }
        assert_eq!(rt.history.len(), HISTORY_PER_NODE);
        assert_eq!(
            rt.history.last().map(|row| row.seq),
            Some(HISTORY_PER_NODE as u64 + 5)
        );
    }

    #[test]
    fn collecting_does_not_touch_raking() {
        let mut rt = HeapRuntime::default();
        trigger_demo(&mut rt, Mode::Copra, RiskLevel::Risk);
        rake(&mut rt, Mode::Copra, false, "C2-1").unwrap();
        collect(&mut rt, Mode::Copra, false, "C2-1", CollectionSource::Qr).unwrap();
        let node = build_nodes(Mode::Copra, false, &rt)
            .into_iter()
            .find(|node| node.id == "C2-1")
            .unwrap();
        assert!(node.collected);
        assert!(node.raked);
    }
}
