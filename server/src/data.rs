use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::heap::{CollectionSummary, GatewayState, MeshGeometry, SphereNode, TotemCommand};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Copra,
    Peat,
}

impl Default for Mode {
    fn default() -> Self {
        Self::Copra
    }
}

/// One crop's moisture band, deserialized from `shared/thresholds.json`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CropBand {
    pub label: String,
    // Read by the TypeScript yard board and simulation; kept here so a bad edit
    // to the shared file fails the Rust build too.
    #[allow(dead_code)]
    pub target_low: f64,
    #[allow(dead_code)]
    pub target_high: f64,
    pub watch_at: f64,
    pub danger_at: f64,
    /// Copra turns red at exactly `danger_at`; coco peat only above it.
    pub danger_inclusive: bool,
    /// Readings below this are red too (the coco peat over-dry limit).
    pub low_at: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct BandTable {
    copra: CropBand,
    peat: CropBand,
}

static BANDS: OnceLock<BandTable> = OnceLock::new();

/// The same file the TypeScript UI imports, compiled into the binary so the
/// simulation, the yard board and the API cannot drift apart.
pub fn band(mode: Mode) -> &'static CropBand {
    let table = BANDS.get_or_init(|| {
        serde_json::from_str(include_str!("../../shared/thresholds.json"))
            .expect("shared/thresholds.json must stay valid")
    });
    match mode {
        Mode::Copra => &table.copra,
        Mode::Peat => &table.peat,
    }
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Copra => "copra",
            Self::Peat => "peat",
        }
    }

    fn crop(self) -> &'static str {
        band(self).label.as_str()
    }

    /// The one status rule, applied to every reported moisture value.
    pub fn status(self, moisture: f64) -> Status {
        let spec = band(self);
        if spec.low_at.is_some_and(|low| moisture < low) {
            return Status::Red;
        }
        let over = if spec.danger_inclusive {
            moisture >= spec.danger_at
        } else {
            moisture > spec.danger_at
        };
        if over {
            Status::Red
        } else if moisture >= spec.watch_at {
            Status::Watch
        } else {
            Status::Green
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Status {
    Green,
    Watch,
    Red,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    pub id: String,
    pub yard: String,
    pub crop: String,
    pub started: String,
    pub weight_kg: u32,
    pub nodes: u32,
    pub hash: String,
    pub calibration: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Zone {
    pub id: &'static str,
    pub name: &'static str,
    pub depth: &'static str,
    pub temp: f64,
    pub rh: u32,
    pub emc: f64,
    pub pads: u8,
    pub battery: f64,
    pub rssi: i32,
    pub status: Status,
    pub position: [f64; 3],
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    pub hour: f64,
    pub mc: f64,
    pub temp: f64,
}

/// Independent operational counts. Unimplemented lifecycle stages stay null
/// rather than being inferred from a missing radio packet.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchCounts {
    pub planned: usize,
    pub assigned: Option<usize>,
    pub deployed: Option<usize>,
    pub reporting: usize,
    pub collected: usize,
    pub still_to_recover: Option<usize>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchResponse {
    pub batch: Batch,
    pub zones: Vec<Zone>,
    pub nodes: Vec<SphereNode>,
    pub totem: TotemCommand,
    pub collection: CollectionSummary,
    pub counts: BatchCounts,
    pub gateway: GatewayState,
    /// Physical host-sphere geometry and the 1 m connectivity check.
    pub mesh: MeshGeometry,
    pub curve: Vec<Point>,
    pub risk: Option<u32>,
    pub mode: &'static str,
}

const TENANT_ID_MAX_LEN: usize = 64;

#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(transparent)]
pub struct TenantId(String);

impl TenantId {
    pub fn parse(value: &str) -> Result<Self, String> {
        let trimmed = value.trim();
        if trimmed.is_empty()
            || trimmed.len() > TENANT_ID_MAX_LEN
            || !trimmed
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | ':'))
        {
            return Err("tenantId must be a stable simple ID".to_string());
        }
        Ok(Self(trimmed.to_string()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CustomerMembershipStatus {
    #[default]
    Active,
    Suspended,
}

impl CustomerMembershipStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Suspended => "suspended",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerMembership {
    pub issuer: String,
    pub oidc_sub: String,
    pub customer_id: TenantId,
    #[serde(default)]
    pub status: CustomerMembershipStatus,
    #[serde(default)]
    pub created_at_ms: i64,
}

pub fn active_memberships_for_identity<'a>(
    memberships: &'a [CustomerMembership],
    issuer: &str,
    oidc_sub: &str,
) -> Vec<&'a CustomerMembership> {
    memberships
        .iter()
        .filter(|membership| {
            membership.issuer == issuer
                && membership.oidc_sub == oidc_sub
                && membership.status == CustomerMembershipStatus::Active
        })
        .collect()
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerBatchRecord {
    #[serde(rename = "_id")]
    pub id: String,
    #[serde(default)]
    pub tenant_id: Option<TenantId>,
    pub customer: String,
    pub heap: String,
    pub yard: String,
    pub crop_mode: Mode,
    pub weight_kg: Option<u32>,
    pub planned_spheres: u32,
    pub created_at_ms: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerSphereRecord {
    #[serde(rename = "_id")]
    pub id: String,
    #[serde(default)]
    pub tenant_id: Option<TenantId>,
    pub batch_id: String,
    pub hardware_id: String,
    pub label: Option<String>,
    pub registered_at_ms: i64,
    #[serde(default)]
    pub deployed_at_ms: Option<i64>,
    pub last_reporting_at_ms: Option<i64>,
    pub collected_at_ms: Option<i64>,
    pub collection_source: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GatewayStatus {
    #[default]
    Active,
    Revoked,
}

impl GatewayStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Revoked => "revoked",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerGatewayRecord {
    #[serde(rename = "_id")]
    pub id: String,
    pub tenant_id: TenantId,
    pub hub_id: String,
    pub token_hash: String,
    #[serde(default)]
    pub status: GatewayStatus,
    pub created_at_ms: i64,
    #[serde(default)]
    pub revoked_at_ms: Option<i64>,
    #[serde(default)]
    pub last_seen_at_ms: Option<i64>,
    #[serde(default)]
    pub firmware_version: Option<String>,
    #[serde(default)]
    pub queue_depth: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerBatchCounts {
    pub planned: u32,
    pub registered: usize,
    pub deployed: usize,
    pub reporting: usize,
    pub collected: usize,
    pub still_to_recover: usize,
}

pub fn customer_counts(
    batch: &CustomerBatchRecord,
    spheres: &[CustomerSphereRecord],
) -> CustomerBatchCounts {
    let collected = spheres
        .iter()
        .filter(|sphere| sphere.collected_at_ms.is_some())
        .count();
    let deployed = spheres
        .iter()
        .filter(|sphere| sphere.deployed_at_ms.is_some())
        .count();
    CustomerBatchCounts {
        planned: batch.planned_spheres,
        registered: spheres.len(),
        deployed,
        reporting: spheres
            .iter()
            .filter(|sphere| sphere.last_reporting_at_ms.is_some())
            .count(),
        collected,
        still_to_recover: deployed.saturating_sub(collected),
    }
}

pub fn reading_dedupe_key(
    batch_id: &str,
    hardware_id: &str,
    boot_id: Option<&str>,
    seq: u64,
) -> String {
    match boot_id.filter(|boot| !boot.trim().is_empty()) {
        Some(boot) => format!("{batch_id}:{hardware_id}:{boot}:{seq}"),
        None => format!("{batch_id}:{hardware_id}:{seq}"),
    }
}

pub const BATCH_ID: &str = "POLLACHI-2026-11-B04";

pub fn batch(mode: Mode) -> Batch {
    Batch {
        id: BATCH_ID.to_string(),
        yard: "Pollachi · Yard 03".to_string(),
        crop: mode.crop().to_string(),
        started: "20 Nov 2026, 06:40".to_string(),
        weight_kg: 6000,
        nodes: 27,
        hash: "Not generated".to_string(),
        calibration: "Not reported by hardware".to_string(),
    }
}

/// The nine plan cells of the yard, laid out as a 3 × 3 matrix.
const META: [(&str, &str); 9] = [
    ("A1", "North apron"),
    ("A2", "North ridge"),
    ("A3", "North-east corner"),
    ("B1", "West wall"),
    ("B2", "Centre core"),
    ("B3", "East wall"),
    ("C1", "South-west"),
    ("C2", "South core"),
    ("C3", "South-east"),
];

const COPRA: [(f64, u32, f64); 9] = [
    (33.2, 72, 9.4),
    (34.0, 76, 10.1),
    (33.6, 74, 9.8),
    (35.1, 81, 10.2),
    (34.8, 79, 10.2),
    (33.9, 75, 9.6),
    (32.8, 70, 8.9),
    (34.1, 78, 10.0),
    (33.0, 71, 9.1),
];

const PEAT: [(f64, u32, f64); 9] = [
    (31.4, 64, 16.1),
    (32.0, 68, 16.8),
    (31.6, 66, 16.4),
    (32.4, 71, 17.8),
    (31.9, 69, 16.9),
    (31.2, 63, 15.8),
    (30.8, 61, 15.4),
    (31.7, 67, 16.6),
    (30.9, 62, 15.6),
];

/// Plan-cell pitch in the 3D scene, matching the lattice columns and rows.
const ZONE_PITCH: f64 = 1.5;

pub fn zones(mode: Mode, wet: bool) -> Vec<Zone> {
    let rows = match mode {
        Mode::Copra => COPRA,
        Mode::Peat => PEAT,
    };

    META.iter()
        .enumerate()
        .map(|(i, (id, name))| {
            let (mut temp, mut rh, mut emc) = rows[i];
            if wet && *id == "C2" {
                temp = if mode == Mode::Copra { 34.9 } else { 32.8 };
                rh = if mode == Mode::Copra { 93 } else { 89 };
                emc = if mode == Mode::Copra { 16.8 } else { 22.4 };
            }
            let x = (i % 3) as f64 - 1.0;
            let z = (i / 3) as f64 - 1.0;
            Zone {
                id,
                name,
                depth: "Plan cell · 3 layers",
                temp,
                rh,
                emc,
                pads: if wet && *id == "C2" {
                    4
                } else if *id == "B1" {
                    3
                } else {
                    2
                },
                battery: 3.12 + ((i * 7) % 9) as f64 / 100.0,
                rssi: -58 - ((i * 5) % 22) as i32,
                status: mode.status(emc),
                position: [x * ZONE_PITCH, 1.35, z * ZONE_PITCH],
            }
        })
        .collect()
}

pub fn curve(mode: Mode) -> Vec<Point> {
    (0..96)
        .map(|i| {
            let t = i as f64 / 95.0;
            let wobble = (i as f64 * 0.72).sin() * 0.08;
            let mc = match mode {
                Mode::Copra => 6.8 + 43.0 * (-3.6 * t).exp() + wobble,
                Mode::Peat => 16.2 + 47.0 * (-4.8 * t).exp() + wobble,
            };
            let base = if mode == Mode::Copra { 34.2 } else { 32.1 };
            Point {
                hour: i as f64 / 4.0,
                mc,
                temp: base - 4.2 * t + (i as f64 * 0.3).sin() * 0.25,
            }
        })
        .collect()
}

pub fn response(
    mode: Mode,
    wet: bool,
    nodes: Vec<SphereNode>,
    totem: TotemCommand,
    collection: CollectionSummary,
    gateway: GatewayState,
) -> BatchResponse {
    let zones = zones(mode, wet);
    let counts = BatchCounts {
        planned: nodes.len(),
        assigned: None,
        deployed: None,
        reporting: nodes.iter().filter(|node| node.detected).count(),
        collected: collection.collected,
        still_to_recover: None,
    };
    let reported_risk: Vec<f64> = nodes
        .iter()
        .filter_map(|node| node.telemetry.as_ref()?.edge_risk_index)
        .filter(|value| value.is_finite())
        .collect();
    let risk = if reported_risk.is_empty() {
        None
    } else {
        let mean = reported_risk.iter().sum::<f64>() / reported_risk.len() as f64;
        Some(mean.round().clamp(0.0, 100.0) as u32)
    };
    BatchResponse {
        batch: batch(mode),
        risk,
        zones,
        nodes,
        totem,
        collection,
        counts,
        gateway,
        mesh: crate::heap::mesh(),
        curve: curve(mode),
        mode: mode.as_str(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wet_pocket_only_turns_c2_red() {
        let dry = zones(Mode::Copra, false);
        let wet = zones(Mode::Copra, true);
        assert!(!dry.iter().any(|z| matches!(z.status, Status::Red)));
        assert_eq!(
            wet.iter()
                .filter(|z| matches!(z.status, Status::Red))
                .count(),
            1
        );
        assert!(matches!(
            wet.iter().find(|z| z.id == "C2").unwrap().status,
            Status::Red
        ));
    }

    #[test]
    fn curve_starts_wet_and_ends_safe() {
        let copra = curve(Mode::Copra);
        assert!(copra.first().unwrap().mc > 45.0);
        assert!(copra.last().unwrap().mc < 8.5);
        assert_eq!(copra.len(), 96);
    }

    #[test]
    fn peat_uses_the_export_band() {
        let peat = zones(Mode::Peat, false);
        assert!(peat.iter().all(|z| z.emc >= 15.0 && z.emc <= 18.0));
    }

    #[test]
    fn moisture_bands_come_from_the_shared_file() {
        assert_eq!(band(Mode::Copra).target_low, 6.0);
        assert_eq!(band(Mode::Copra).danger_at, 12.0);
        assert!(matches!(Mode::Copra.status(10.5), Status::Watch));
        assert!(matches!(Mode::Copra.status(12.0), Status::Red));
        assert!(matches!(Mode::Peat.status(11.9), Status::Red));
        assert!(matches!(Mode::Peat.status(18.0), Status::Watch));
        assert!(matches!(Mode::Peat.status(18.1), Status::Red));
    }

    fn membership(
        issuer: &str,
        oidc_sub: &str,
        customer_id: &str,
        status: CustomerMembershipStatus,
    ) -> CustomerMembership {
        CustomerMembership {
            issuer: issuer.to_string(),
            oidc_sub: oidc_sub.to_string(),
            customer_id: TenantId::parse(customer_id).unwrap(),
            status,
            created_at_ms: 1,
        }
    }

    #[test]
    fn tenant_ids_are_stable_simple_identities() {
        assert_eq!(TenantId::parse(" TENANT-1 ").unwrap().as_str(), "TENANT-1");
        assert!(TenantId::parse("bad id").is_err());
        assert!(TenantId::parse("../etc").is_err());
        assert!(TenantId::parse(&"x".repeat(65)).is_err());
    }

    #[test]
    fn one_oidc_identity_can_belong_to_multiple_customers() {
        let issuer = "https://issuer.test";
        let memberships = vec![
            membership(
                issuer,
                "sub-a",
                "TENANT-1",
                CustomerMembershipStatus::Active,
            ),
            membership(
                issuer,
                "sub-b",
                "TENANT-2",
                CustomerMembershipStatus::Active,
            ),
            membership(
                issuer,
                "sub-a",
                "TENANT-3",
                CustomerMembershipStatus::Active,
            ),
            membership(
                issuer,
                "sub-a",
                "TENANT-4",
                CustomerMembershipStatus::Suspended,
            ),
            membership(
                "https://issuer.other",
                "sub-a",
                "TENANT-5",
                CustomerMembershipStatus::Active,
            ),
        ];
        let tenants = active_memberships_for_identity(&memberships, issuer, "sub-a")
            .into_iter()
            .map(|membership| membership.customer_id.as_str().to_string())
            .collect::<Vec<_>>();
        assert_eq!(tenants, vec!["TENANT-1", "TENANT-3"]);
        assert!(active_memberships_for_identity(&memberships, issuer, "sub-c").is_empty());
        assert!(
            active_memberships_for_identity(&memberships, "https://issuer.other", "sub-b")
                .is_empty()
        );
    }

    #[test]
    fn legacy_customer_records_deserialize_as_unassigned() {
        let batch: CustomerBatchRecord = serde_json::from_value(serde_json::json!({
            "_id": "HEAP-1",
            "customer": "Customer",
            "heap": "Heap",
            "yard": "Yard",
            "cropMode": "copra",
            "plannedSpheres": 2,
            "createdAtMs": 1
        }))
        .expect("legacy batch without tenantId still parses");
        assert_eq!(batch.tenant_id, None);

        let sphere: CustomerSphereRecord = serde_json::from_value(serde_json::json!({
            "_id": "HEAP-1:SPH-1",
            "batchId": "HEAP-1",
            "hardwareId": "SPH-1",
            "registeredAtMs": 2
        }))
        .expect("legacy sphere without tenantId still parses");
        assert_eq!(sphere.tenant_id, None);
    }

    #[test]
    fn tenant_owned_records_include_tenant_id() {
        let tenant = TenantId::parse("TENANT-1").unwrap();
        let batch = CustomerBatchRecord {
            id: "HEAP-1".to_string(),
            tenant_id: Some(tenant.clone()),
            customer: "Customer".to_string(),
            heap: "Heap".to_string(),
            yard: "Yard".to_string(),
            crop_mode: Mode::Copra,
            weight_kg: None,
            planned_spheres: 2,
            created_at_ms: 1,
        };
        let value = serde_json::to_value(&batch).unwrap();
        assert_eq!(value["tenantId"], serde_json::json!("TENANT-1"));

        let sphere = CustomerSphereRecord {
            id: "HEAP-1:SPH-1".to_string(),
            tenant_id: Some(tenant.clone()),
            batch_id: "HEAP-1".to_string(),
            hardware_id: "SPH-1".to_string(),
            label: None,
            registered_at_ms: 2,
            deployed_at_ms: None,
            last_reporting_at_ms: None,
            collected_at_ms: None,
            collection_source: None,
        };
        let value = serde_json::to_value(&sphere).unwrap();
        assert_eq!(value["tenantId"], serde_json::json!("TENANT-1"));

        let gateway = CustomerGatewayRecord {
            id: "HUB-1".to_string(),
            tenant_id: tenant,
            hub_id: "HUB-1".to_string(),
            token_hash: "hash".to_string(),
            status: GatewayStatus::Active,
            created_at_ms: 3,
            revoked_at_ms: None,
            last_seen_at_ms: None,
            firmware_version: None,
            queue_depth: None,
        };
        let value = serde_json::to_value(&gateway).unwrap();
        assert_eq!(value["tenantId"], serde_json::json!("TENANT-1"));
        assert_eq!(value["status"], serde_json::json!("active"));
    }
}
