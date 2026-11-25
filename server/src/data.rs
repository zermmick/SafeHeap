use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::heap::{CollectionSummary, MeshGeometry, SphereNode, TotemCommand};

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
    pub id: &'static str,
    pub yard: &'static str,
    pub crop: &'static str,
    pub started: &'static str,
    pub weight_kg: u32,
    pub nodes: u32,
    pub hash: &'static str,
    pub calibration: &'static str,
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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchResponse {
    pub batch: Batch,
    pub zones: Vec<Zone>,
    pub nodes: Vec<SphereNode>,
    pub totem: TotemCommand,
    pub collection: CollectionSummary,
    /// Physical host-sphere geometry and the 1 m connectivity check.
    pub mesh: MeshGeometry,
    pub curve: Vec<Point>,
    pub risk: Option<u32>,
    pub mode: &'static str,
}

pub const BATCH_ID: &str = "POLLACHI-2026-11-B04";

pub fn batch(mode: Mode) -> Batch {
    Batch {
        id: BATCH_ID,
        yard: "Pollachi · Yard 03",
        crop: mode.crop(),
        started: "20 Nov 2026, 06:40",
        weight_kg: 6000,
        nodes: 27,
        hash: "Not generated",
        calibration: "Not reported by hardware",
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
) -> BatchResponse {
    let zones = zones(mode, wet);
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
        assert_eq!(band(Mode::Peat).low_at, Some(12.0));
        assert!(matches!(Mode::Copra.status(10.5), Status::Watch));
        assert!(matches!(Mode::Copra.status(12.0), Status::Red));
        assert!(matches!(Mode::Peat.status(11.9), Status::Red));
        assert!(matches!(Mode::Peat.status(18.0), Status::Watch));
        assert!(matches!(Mode::Peat.status(18.1), Status::Red));
    }
}
