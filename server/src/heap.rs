//! Crystal-lattice heap model: 30 spheres on a 5 x 2 x 3 orthogonal lattice,
//! the raking state machine, the yard totem command, and gateway dispatch.

use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::data::{self, Mode};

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

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum RiskLevel {
    Normal,
    Risk,
    Critical,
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
    pub position: [f64; 3],
    pub moisture: f64,
    pub temperature: f64,
    pub risk_level: RiskLevel,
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
    /// Risk comes from sensor telemetry only: the moisture band for the crop.
    pub fn risk_level(self, moisture: f64) -> RiskLevel {
        match self {
            Mode::Copra if moisture >= 12.0 => RiskLevel::Critical,
            Mode::Copra if moisture >= 10.5 => RiskLevel::Risk,
            Mode::Copra => RiskLevel::Normal,
            Mode::Peat if moisture > 18.0 || moisture < 12.0 => RiskLevel::Critical,
            Mode::Peat if moisture >= 17.5 => RiskLevel::Risk,
            Mode::Peat => RiskLevel::Normal,
        }
    }
}

const COLS: usize = 5;
const ROWS: usize = 2;
const X_ORIGIN: f64 = -2.3;
const X_STEP: f64 = 1.15;
const Z_ROW: [f64; ROWS] = [-2.05, 2.05];
const LAYER_Y: [f64; 3] = [3.35, 2.0, 0.7];
const LAYERS: [Layer; 3] = [Layer::Surface, Layer::Mid, Layer::Bottom];

/// Zone assignment per lattice cell (row-major: index = row * COLS + col).
const LAYER_ZONES: [[&str; 10]; 3] = [
    ["A1", "A1", "A2", "A2", "A3", "A1", "A1", "A2", "A3", "A3"],
    ["B1", "B1", "B3", "B3", "C3", "B1", "B1", "B3", "C3", "C3"],
    ["B2", "B2", "C1", "C1", "C2", "B2", "B2", "C1", "C2", "C2"],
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
    let mut specs = Vec::with_capacity(30);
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

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastReading {
    pub moisture: Option<f64>,
    pub temperature: Option<f64>,
    pub seq: u64,
    pub at_ms: i64,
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
    /// Recovery events. Deliberately separate from `raked`.
    pub collected: HashMap<String, CollectionEvent>,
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
    /// snapshot from an older layout cannot resurrect them.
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

pub fn build_nodes(mode: Mode, wet: bool, runtime: &HeapRuntime) -> Vec<SphereNode> {
    let zones = data::zones(mode, wet);
    let by_id: HashMap<&str, &data::Zone> = zones.iter().map(|zone| (zone.id, zone)).collect();
    layout()
        .into_iter()
        .map(|spec| {
            let zone = by_id
                .get(spec.zone)
                .copied()
                .expect("lattice zone exists in batch data");
            let reading = runtime.readings.get(&spec.id);
            let moisture = runtime
                .moisture
                .get(&spec.id)
                .copied()
                .or_else(|| reading.and_then(|reading| reading.moisture))
                .unwrap_or(zone.emc);
            let temperature = reading
                .and_then(|reading| reading.temperature)
                .unwrap_or(zone.temp);
            let risk_level = mode.risk_level(moisture);
            let rake = runtime
                .raked
                .get(&spec.id)
                .copied()
                .filter(|_| risk_level != RiskLevel::Normal);
            let collected = runtime.collected.get(&spec.id).copied();
            SphereNode {
                id: spec.id,
                zone: spec.zone,
                layer: spec.layer,
                grid: spec.grid,
                position: spec.position,
                moisture: round1(moisture),
                temperature,
                risk_level,
                raked: rake.is_some(),
                raked_at_ms: rake.map(|info| info.at_ms),
                moisture_at_rake: rake.map(|info| info.moisture),
                detected: reading.is_some(),
                last_seen_ms: reading.map(|reading| reading.at_ms),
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

pub fn rake(
    runtime: &mut HeapRuntime,
    mode: Mode,
    wet: bool,
    id: &str,
) -> Option<SphereNode> {
    let node = build_nodes(mode, wet, runtime)
        .into_iter()
        .find(|node| node.id == id)?;
    runtime.raked.insert(
        id.to_string(),
        RakeInfo {
            at_ms: now_ms(),
            moisture: node.moisture as f32,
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
pub fn release_stale(
    runtime: &mut HeapRuntime,
    mode: Mode,
    wet: bool,
    timeout_secs: u64,
) -> bool {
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
        if rake.moisture as f64 - node.moisture >= MIN_DRY_DROP {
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

/// The batch is already reporting at boot; ingestion replaces these entries.
pub fn seed_detected(runtime: &mut HeapRuntime) {
    let now = now_ms();
    for spec in layout() {
        runtime.readings.entry(spec.id).or_insert(LastReading {
            moisture: None,
            temperature: None,
            seq: 0,
            at_ms: now,
        });
    }
}

/// Store the latest gateway reading. Out-of-order and unknown spheres are rejected.
pub fn record_reading(
    runtime: &mut HeapRuntime,
    id: &str,
    seq: u64,
    moisture: Option<f64>,
    temperature: Option<f64>,
) -> bool {
    if !node_exists(id) {
        return false;
    }
    let previous = runtime.readings.get(id).copied();
    if let Some(existing) = previous {
        if seq < existing.seq {
            return false;
        }
    }
    runtime.readings.insert(
        id.to_string(),
        LastReading {
            moisture: moisture.or_else(|| previous.and_then(|reading| reading.moisture)),
            temperature: temperature.or_else(|| previous.and_then(|reading| reading.temperature)),
            seq,
            at_ms: now_ms(),
        },
    );
    true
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

    fn runtime() -> HeapRuntime {
        HeapRuntime::default()
    }

    #[test]
    fn lattice_is_a_full_5x2x3_crystal() {
        let specs = layout();
        assert_eq!(specs.len(), 30);
        let mut cells: Vec<[usize; 3]> = specs.iter().map(|spec| spec.grid).collect();
        cells.sort();
        cells.dedup();
        assert_eq!(cells.len(), 30);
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
        assert_eq!(node.risk_level, RiskLevel::Normal);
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
        assert!(release_stale(&mut rt, Mode::Copra, false, DEMO_REALERT_SECS));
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
        assert_eq!(node.risk_level, RiskLevel::Normal);
        assert!(!node.raked);
    }

    #[test]
    fn collection_counts_expected_detected_and_left() {
        let mut rt = HeapRuntime::default();
        seed_detected(&mut rt);
        let summary = collection_summary(&build_nodes(Mode::Copra, false, &rt));
        assert_eq!(
            (
                summary.expected,
                summary.detected,
                summary.collected,
                summary.left
            ),
            (30, 30, 0, 30)
        );

        collect(&mut rt, Mode::Copra, false, "A1-1", CollectionSource::Qr).unwrap();
        collect(&mut rt, Mode::Copra, false, "A1-1", CollectionSource::Nfc).unwrap();
        let nodes = build_nodes(Mode::Copra, false, &rt);
        let summary = collection_summary(&nodes);
        assert_eq!(summary.collected, 1);
        assert_eq!(summary.left, 29);
        let node = nodes.iter().find(|node| node.id == "A1-1").unwrap();
        assert_eq!(node.collection_source, Some(CollectionSource::Qr));
        assert!(collect(&mut rt, Mode::Copra, false, "ZZ-9", CollectionSource::Qr).is_none());
    }

    #[test]
    fn ingest_reading_becomes_the_source_of_truth() {
        let mut rt = HeapRuntime::default();
        assert!(record_reading(&mut rt, "C2-1", 4, Some(13.6), Some(35.4)));
        let node = build_nodes(Mode::Copra, false, &rt)
            .into_iter()
            .find(|node| node.id == "C2-1")
            .unwrap();
        assert_eq!(node.moisture, 13.6);
        assert_eq!(node.temperature, 35.4);
        assert_eq!(node.risk_level, RiskLevel::Critical);
        assert!(node.detected);
        assert!(!record_reading(&mut rt, "C2-1", 3, Some(9.0), None));
        assert!(!record_reading(&mut rt, "ZZ-9", 1, None, None));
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
