//! Durable heap snapshot.
//!
//! The prototype keeps heap state in memory; this module mirrors it to a JSON
//! file so detected spheres, collection counts and ingested readings survive a
//! restart. Writes are atomic (temp file + rename) and happen after every
//! mutation.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::heap::HeapRuntime;

const STATE_VERSION: u32 = 1;
const DEFAULT_STATE_PATH: &str = "data/heap-state.json";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    version: u32,
    heap: HeapRuntime,
}

/// `SAFEHEAP_STATE` overrides the path; it defaults to `data/heap-state.json`
/// relative to the working directory.
pub fn default_path() -> PathBuf {
    std::env::var("SAFEHEAP_STATE")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_STATE_PATH))
}

/// Load a snapshot, dropping entries for spheres that are no longer in the
/// lattice. A missing, corrupt or unknown-version file is ignored so the API
/// still boots.
pub fn load(path: &Path) -> Option<HeapRuntime> {
    let raw = match std::fs::read(path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return None,
        Err(err) => {
            tracing::warn!(path = %path.display(), error = %err, "could not read heap state");
            return None;
        }
    };
    let snapshot: Snapshot = match serde_json::from_slice(&raw) {
        Ok(snapshot) => snapshot,
        Err(err) => {
            tracing::warn!(path = %path.display(), error = %err, "ignoring unreadable heap state");
            return None;
        }
    };
    if snapshot.version != STATE_VERSION {
        tracing::warn!(
            path = %path.display(),
            version = snapshot.version,
            "ignoring heap state with unknown version"
        );
        return None;
    }

    let mut runtime = snapshot.heap;
    runtime.prune_unknown();
    Some(runtime)
}

/// Write the whole runtime atomically, so a crash mid-write cannot truncate it.
/// Returns whether the snapshot reached disk.
pub fn save(path: &Path, runtime: &HeapRuntime) -> bool {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            if let Err(err) = std::fs::create_dir_all(parent) {
                tracing::warn!(path = %parent.display(), error = %err, "could not create heap state directory");
                return false;
            }
        }
    }

    let snapshot = Snapshot {
        version: STATE_VERSION,
        heap: runtime.clone(),
    };
    let bytes = match serde_json::to_vec_pretty(&snapshot) {
        Ok(bytes) => bytes,
        Err(err) => {
            tracing::warn!(error = %err, "could not serialize heap state");
            return false;
        }
    };

    let tmp = path.with_extension("json.tmp");
    if let Err(err) = std::fs::write(&tmp, bytes) {
        tracing::warn!(path = %tmp.display(), error = %err, "could not write heap state");
        return false;
    }
    if std::fs::rename(&tmp, path).is_err() {
        // Windows refuses to rename over an existing file.
        let _ = std::fs::remove_file(path);
        if let Err(err) = std::fs::rename(&tmp, path) {
            tracing::warn!(path = %path.display(), error = %err, "could not commit heap state");
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::Mode;
    use crate::heap::{
        CollectionEvent, CollectionSource, SensorTelemetry, build_nodes, collect,
        collection_summary, record_live_reading, record_reading,
    };

    fn temp_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "safeheap-{}-{}-{}.json",
            name,
            std::process::id(),
            crate::heap::now_ms()
        ))
    }

    #[test]
    fn snapshot_round_trips_readings_and_collected() {
        let path = temp_path("round-trip");
        let mut runtime = HeapRuntime::default();
        assert!(record_reading(
            &mut runtime,
            "C2-1",
            7,
            SensorTelemetry {
                moisture_wet_basis_pct: Some(13.6),
                temperature_c: Some(35.4),
                ..SensorTelemetry::default()
            }
        ));
        collect(
            &mut runtime,
            Mode::Copra,
            false,
            "A1-1",
            CollectionSource::Nfc,
        )
        .expect("known sphere");
        runtime.raked.insert(
            "C2-1".into(),
            crate::heap::RakeInfo {
                at_ms: 5,
                moisture: 13.6,
            },
        );

        assert!(save(&path, &runtime));

        let restored = load(&path).expect("snapshot loads");
        assert_eq!(restored.readings["C2-1"].moisture, Some(13.6));
        assert_eq!(restored.readings["C2-1"].temperature, Some(35.4));
        assert_eq!(restored.readings["C2-1"].seq, 7);
        assert_eq!(restored.history.len(), 1);
        assert_eq!(restored.history[0].moisture, Some(13.6));
        assert_eq!(restored.collected["A1-1"].source, CollectionSource::Nfc);
        assert_eq!(restored.raked["C2-1"].at_ms, 5);

        let nodes = build_nodes(Mode::Copra, false, &restored);
        assert_eq!(nodes.iter().filter(|node| node.detected).count(), 1);
        assert_eq!(collection_summary(&nodes).left, 26);

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn live_hub_reports_survive_a_snapshot() {
        let path = temp_path("live-history");
        let mut runtime = HeapRuntime::default();
        record_live_reading(
            &mut runtime,
            "SH-01",
            9,
            SensorTelemetry {
                moisture_wet_basis_pct: Some(17.4),
                ..SensorTelemetry::default()
            },
            1_000,
        );
        assert!(save(&path, &runtime));

        let restored = load(&path).expect("snapshot loads");
        assert_eq!(restored.history.len(), 1);
        assert_eq!(restored.history[0].id, "SH-01");
        assert_eq!(restored.history[0].moisture, Some(17.4));
        assert!(
            restored.readings.is_empty(),
            "a live sphere is not a planned slot"
        );

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn missing_corrupt_or_stale_state_is_ignored() {
        let path = temp_path("corrupt");
        assert!(load(&path).is_none());

        std::fs::write(&path, b"{not json").unwrap();
        assert!(load(&path).is_none());

        std::fs::write(&path, b"{\"version\":99,\"heap\":{}}").unwrap();
        assert!(load(&path).is_none());

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn entries_for_unknown_spheres_are_pruned_on_load() {
        let path = temp_path("prune");
        let mut runtime = HeapRuntime::default();
        runtime.collected.insert(
            "ZZ-9".into(),
            CollectionEvent {
                at_ms: 1,
                source: CollectionSource::Qr,
            },
        );
        assert!(save(&path, &runtime));

        let restored = load(&path).expect("snapshot loads");
        assert!(restored.collected.is_empty());

        let _ = std::fs::remove_file(&path);
    }
}
