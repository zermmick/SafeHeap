//! MongoDB Atlas persistence for the active batch.

use futures_util::TryStreamExt;
use mongodb::{Client, Collection, Database, bson::doc};
use serde::{Deserialize, Serialize};

use crate::heap::{self, HeapRuntime, SensorTelemetry};

const STATE_VERSION: u32 = 1;

#[derive(Clone)]
pub struct MongoStore {
    database: Database,
    states: Collection<HeapStateDocument>,
    readings: Collection<ReadingDocument>,
    closed_batches: Collection<ClosedBatchDocument>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeapStateDocument {
    #[serde(rename = "_id")]
    id: String,
    version: u32,
    heap: HeapRuntime,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadingDocument {
    #[serde(rename = "_id")]
    id: String,
    batch_id: String,
    node_id: String,
    #[serde(default)]
    device_id: String,
    seq: u64,
    moisture: Option<f64>,
    temperature: Option<f64>,
    #[serde(default)]
    telemetry: SensorTelemetry,
    received_at_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClosedBatchDocument {
    #[serde(rename = "_id")]
    id: String,
    sha256: String,
    closed_at_epoch: u64,
}

impl MongoStore {
    pub async fn connect(uri: &str, database_name: &str) -> Result<Self, String> {
        let client = Client::with_uri_str(uri).await.map_err(|_| {
            "MongoDB URI was rejected; check the Atlas connection string".to_string()
        })?;
        let database = client.database(database_name);
        database
            .run_command(doc! { "ping": 1 })
            .await
            .map_err(|_| {
                "MongoDB Atlas ping failed; check the database user and network access".to_string()
            })?;

        Ok(Self {
            database: database.clone(),
            states: database.collection("heap_state"),
            readings: database.collection("readings"),
            closed_batches: database.collection("closed_batches"),
        })
    }

    pub async fn ping(&self) -> Result<(), String> {
        self.database
            .run_command(doc! { "ping": 1 })
            .await
            .map_err(|_| {
                "MongoDB Atlas ping failed; check the database user and network access".to_string()
            })?;
        Ok(())
    }

    pub async fn load_heap(&self, batch_id: &str) -> Result<Option<HeapRuntime>, String> {
        let saved = self
            .states
            .find_one(doc! { "_id": batch_id })
            .await
            .map_err(|_| "MongoDB state read failed".to_string())?;
        let Some(saved) = saved else {
            return Ok(None);
        };
        if saved.version != STATE_VERSION {
            return Err(format!(
                "unsupported MongoDB state version {}; expected {STATE_VERSION}",
                saved.version
            ));
        }
        Ok(Some(saved.heap))
    }

    pub async fn load_readings(
        &self,
        batch_id: &str,
        runtime: &mut HeapRuntime,
    ) -> Result<(), String> {
        let mut cursor = self
            .readings
            .find(doc! { "batchId": batch_id })
            .await
            .map_err(|_| "MongoDB reading query failed".to_string())?;

        while let Some(reading) = cursor
            .try_next()
            .await
            .map_err(|_| "MongoDB reading cursor failed".to_string())?
        {
            if !heap::node_exists(&reading.node_id) {
                continue;
            }
            let previous_seq = runtime.readings.get(&reading.node_id).map(|item| item.seq);
            let mut telemetry = reading.telemetry;
            telemetry.moisture_wet_basis_pct =
                telemetry.moisture_wet_basis_pct.or(reading.moisture);
            telemetry.temperature_c = telemetry.temperature_c.or(reading.temperature);
            if previous_seq.is_none_or(|seq| reading.seq >= seq)
                && heap::record_reading(runtime, &reading.node_id, reading.seq, telemetry)
            {
                if let Some(latest) = runtime.readings.get_mut(&reading.node_id) {
                    latest.at_ms = reading.received_at_ms;
                }
            }
        }
        Ok(())
    }

    pub async fn store_reading(
        &self,
        batch_id: &str,
        node_id: &str,
        device_id: &str,
        seq: u64,
        telemetry: SensorTelemetry,
        received_at_ms: i64,
    ) -> Result<bool, String> {
        let id = format!("{batch_id}:{device_id}:{seq}");
        let reading = ReadingDocument {
            id: id.clone(),
            batch_id: batch_id.to_string(),
            node_id: node_id.to_string(),
            device_id: device_id.to_string(),
            seq,
            moisture: telemetry.moisture_wet_basis_pct,
            temperature: telemetry.temperature_c,
            telemetry,
            received_at_ms,
        };
        let update = mongodb::bson::to_document(&reading)
            .map_err(|_| "could not encode MongoDB reading".to_string())?;
        let result = self
            .readings
            .update_one(doc! { "_id": id }, doc! { "$setOnInsert": update })
            .upsert(true)
            .await
            .map_err(|_| "MongoDB reading write failed".to_string())?;
        Ok(result.upserted_id.is_some())
    }

    pub async fn save_heap(&self, batch_id: &str, heap: &HeapRuntime) -> Result<(), String> {
        let saved = HeapStateDocument {
            id: batch_id.to_string(),
            version: STATE_VERSION,
            heap: heap.clone(),
        };
        self.states
            .replace_one(doc! { "_id": batch_id }, saved)
            .upsert(true)
            .await
            .map_err(|_| "MongoDB state write failed".to_string())?;
        Ok(())
    }

    pub async fn save_closed_batch(
        &self,
        batch_id: &str,
        sha256: &str,
        closed_at_epoch: u64,
    ) -> Result<(), String> {
        let saved = ClosedBatchDocument {
            id: batch_id.to_string(),
            sha256: sha256.to_string(),
            closed_at_epoch,
        };
        self.closed_batches
            .replace_one(doc! { "_id": batch_id }, saved)
            .upsert(true)
            .await
            .map_err(|_| "MongoDB certificate write failed".to_string())?;
        Ok(())
    }
}
