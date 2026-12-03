//! MongoDB Atlas persistence for the active batch.

use std::time::Duration;

use futures_util::TryStreamExt;
use mongodb::{
    Client, Collection, Database, IndexModel,
    bson::{Bson, DateTime, Document, doc},
    options::IndexOptions,
};
use serde::{Deserialize, Serialize};

use crate::CustomerReading;
use crate::data::{
    CustomerBatchRecord, CustomerGatewayRecord, CustomerMembership, CustomerSphereRecord,
    GatewayStatus, HistoryReading, TenantId, reading_dedupe_key,
};
use crate::heap::{self, HeapRuntime, SensorTelemetry};

const STATE_VERSION: u32 = 1;
const APP_SESSIONS_COLLECTION: &str = "app_sessions";
const OIDC_STATES_COLLECTION: &str = "oidc_states";
const CUSTOMER_MEMBERSHIPS_COLLECTION: &str = "customer_memberships";
const CUSTOMER_GATEWAYS_COLLECTION: &str = "customer_gateways";

#[derive(Clone)]
pub struct MongoStore {
    database: Database,
    states: Collection<HeapStateDocument>,
    readings: Collection<ReadingDocument>,
    closed_batches: Collection<ClosedBatchDocument>,
    customer_batches: Collection<CustomerBatchRecord>,
    customer_spheres: Collection<CustomerSphereRecord>,
    customer_memberships: Collection<CustomerMembership>,
    customer_gateways: Collection<CustomerGatewayRecord>,
    app_sessions: Collection<AppSessionDocument>,
    oidc_states: Collection<PendingAuthDocument>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionIdentity {
    pub oidc_sub: String,
    pub issuer: String,
}

#[derive(Clone, Debug)]
pub struct SessionRecord {
    pub identity: SessionIdentity,
    pub expires_at_ms: i64,
    pub revoked: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingAuth {
    pub nonce: String,
    pub pkce_verifier: String,
    pub return_to: String,
    pub created_at_ms: i64,
    pub expires_at_ms: i64,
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
    #[serde(default)]
    tenant_id: Option<TenantId>,
    #[serde(default)]
    batch_kind: Option<String>,
    node_id: String,
    #[serde(default)]
    device_id: String,
    #[serde(default)]
    boot_id: Option<String>,
    seq: u64,
    #[serde(default)]
    captured_at_ms: Option<i64>,
    #[serde(default)]
    risk_level: Option<String>,
    moisture: Option<f64>,
    temperature: Option<f64>,
    #[serde(default)]
    telemetry: SensorTelemetry,
    received_at_ms: i64,
}

impl ReadingDocument {
    fn history_row(self) -> HistoryReading {
        let ReadingDocument {
            node_id,
            device_id,
            seq,
            captured_at_ms,
            risk_level,
            moisture,
            temperature,
            telemetry,
            received_at_ms,
            ..
        } = self;
        HistoryReading {
            node_id,
            device_id: Some(device_id).filter(|id| !id.trim().is_empty()),
            seq,
            received_at_ms,
            captured_at_ms: telemetry.captured_at_epoch_ms.or(captured_at_ms),
            moisture_wet_basis_pct: telemetry.moisture_wet_basis_pct.or(moisture),
            temperature_c: telemetry.temperature_c.or(temperature),
            risk_level: telemetry
                .risk_level
                .map(heap::risk_level_label)
                .or(risk_level),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClosedBatchDocument {
    #[serde(rename = "_id")]
    id: String,
    sha256: String,
    closed_at_epoch: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppSessionDocument {
    #[serde(rename = "_id")]
    id: String,
    oidc_sub: String,
    issuer: String,
    expires_at: DateTime,
    #[serde(default)]
    revoked: bool,
    #[serde(default)]
    revoked_at: Option<DateTime>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingAuthDocument {
    #[serde(rename = "_id")]
    id: String,
    nonce: String,
    pkce_verifier: String,
    return_to: String,
    created_at_ms: i64,
    expires_at_ms: i64,
    expires_at: DateTime,
}

fn tenant_batches_filter(tenant_id: &TenantId) -> Document {
    doc! { "tenantId": tenant_id.as_str() }
}

fn tenant_batch_filter(tenant_id: &TenantId, batch_id: &str) -> Document {
    doc! { "tenantId": tenant_id.as_str(), "_id": batch_id }
}

fn tenant_spheres_filter(tenant_id: &TenantId, batch_id: &str) -> Document {
    doc! { "tenantId": tenant_id.as_str(), "batchId": batch_id }
}

fn tenant_sphere_id_filter(tenant_id: &TenantId, sphere_id: &str) -> Document {
    doc! { "tenantId": tenant_id.as_str(), "_id": sphere_id }
}

fn tenant_gateway_filter(tenant_id: &TenantId, hub_id: &str) -> Document {
    doc! { "tenantId": tenant_id.as_str(), "hubId": hub_id }
}

#[allow(dead_code)]
pub fn tenant_readings_filter(tenant_id: &TenantId, batch_id: &str) -> Document {
    doc! { "tenantId": tenant_id.as_str(), "batchId": batch_id }
}

fn reading_document(
    batch_id: &str,
    batch_kind: &str,
    tenant_id: Option<&TenantId>,
    node_id: &str,
    device_id: &str,
    boot_id: Option<&str>,
    seq: u64,
    telemetry: SensorTelemetry,
    received_at_ms: i64,
) -> ReadingDocument {
    let boot = boot_id.filter(|boot| !boot.trim().is_empty());
    let id = reading_dedupe_key(batch_id, device_id, boot, seq);
    ReadingDocument {
        id,
        batch_id: batch_id.to_string(),
        tenant_id: tenant_id.cloned(),
        batch_kind: Some(batch_kind.to_string()),
        node_id: node_id.to_string(),
        device_id: device_id.to_string(),
        boot_id: boot.map(str::to_string),
        seq,
        captured_at_ms: telemetry.captured_at_epoch_ms,
        risk_level: telemetry.risk_level.map(heap::risk_level_label),
        moisture: telemetry.moisture_wet_basis_pct,
        temperature: telemetry.temperature_c,
        telemetry,
        received_at_ms,
    }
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
            customer_batches: database.collection("customer_batches"),
            customer_spheres: database.collection("customer_spheres"),
            customer_memberships: database.collection(CUSTOMER_MEMBERSHIPS_COLLECTION),
            customer_gateways: database.collection(CUSTOMER_GATEWAYS_COLLECTION),
            app_sessions: database.collection(APP_SESSIONS_COLLECTION),
            oidc_states: database.collection(OIDC_STATES_COLLECTION),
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
            telemetry.boot_id = telemetry.boot_id.or(reading.boot_id);
            telemetry.captured_at_epoch_ms =
                telemetry.captured_at_epoch_ms.or(reading.captured_at_ms);
            if previous_seq.is_none_or(|seq| reading.seq >= seq)
                && heap::record_reading_with(
                    runtime,
                    &reading.node_id,
                    reading.seq,
                    telemetry,
                    reading.received_at_ms,
                )
            {
                if let Some(latest) = runtime.readings.get_mut(&reading.node_id) {
                    latest.at_ms = reading.received_at_ms;
                }
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn store_reading(
        &self,
        batch_id: &str,
        batch_kind: &str,
        node_id: &str,
        device_id: &str,
        boot_id: Option<&str>,
        seq: u64,
        telemetry: SensorTelemetry,
        received_at_ms: i64,
    ) -> Result<bool, String> {
        self.store_reading_with_tenant(
            None,
            batch_id,
            batch_kind,
            node_id,
            device_id,
            boot_id,
            seq,
            telemetry,
            received_at_ms,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn store_customer_reading_for_tenant(
        &self,
        tenant_id: &TenantId,
        batch_id: &str,
        node_id: &str,
        device_id: &str,
        boot_id: Option<&str>,
        seq: u64,
        telemetry: SensorTelemetry,
        received_at_ms: i64,
    ) -> Result<bool, String> {
        self.store_reading_with_tenant(
            Some(tenant_id),
            batch_id,
            "customer",
            node_id,
            device_id,
            boot_id,
            seq,
            telemetry,
            received_at_ms,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn store_reading_with_tenant(
        &self,
        tenant_id: Option<&TenantId>,
        batch_id: &str,
        batch_kind: &str,
        node_id: &str,
        device_id: &str,
        boot_id: Option<&str>,
        seq: u64,
        telemetry: SensorTelemetry,
        received_at_ms: i64,
    ) -> Result<bool, String> {
        let reading = reading_document(
            batch_id,
            batch_kind,
            tenant_id,
            node_id,
            device_id,
            boot_id,
            seq,
            telemetry,
            received_at_ms,
        );
        let id = reading.id.clone();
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

    pub async fn create_customer_batch(&self, batch: &CustomerBatchRecord) -> Result<(), String> {
        self.customer_batches
            .insert_one(batch)
            .await
            .map_err(|_| "could not create batch; the batch ID may already exist".to_string())?;
        Ok(())
    }

    pub async fn customer_batch(
        &self,
        batch_id: &str,
    ) -> Result<Option<CustomerBatchRecord>, String> {
        self.customer_batches
            .find_one(doc! { "_id": batch_id })
            .await
            .map_err(|_| "MongoDB customer batch read failed".to_string())
    }

    pub async fn create_customer_batch_for_tenant(
        &self,
        tenant_id: &TenantId,
        batch: &CustomerBatchRecord,
    ) -> Result<(), String> {
        if batch.tenant_id.as_ref() != Some(tenant_id) {
            return Err("batch tenant does not match the requested tenant".to_string());
        }
        self.create_customer_batch(batch).await
    }

    pub async fn customer_batch_for_tenant(
        &self,
        tenant_id: &TenantId,
        batch_id: &str,
    ) -> Result<Option<CustomerBatchRecord>, String> {
        self.customer_batches
            .find_one(tenant_batch_filter(tenant_id, batch_id))
            .await
            .map_err(|_| "MongoDB customer batch read failed".to_string())
    }

    pub async fn customer_batches_for_tenant(
        &self,
        tenant_id: &TenantId,
    ) -> Result<Vec<CustomerBatchRecord>, String> {
        let mut cursor = self
            .customer_batches
            .find(tenant_batches_filter(tenant_id))
            .await
            .map_err(|_| "MongoDB customer batch query failed".to_string())?;
        let mut batches = Vec::new();
        while let Some(batch) = cursor
            .try_next()
            .await
            .map_err(|_| "MongoDB customer batch cursor failed".to_string())?
        {
            batches.push(batch);
        }
        Ok(batches)
    }

    pub async fn register_customer_sphere(
        &self,
        sphere: &CustomerSphereRecord,
    ) -> Result<bool, String> {
        let update = mongodb::bson::to_document(sphere)
            .map_err(|_| "could not encode MongoDB sphere".to_string())?;
        let result = self
            .customer_spheres
            .update_one(doc! { "_id": &sphere.id }, doc! { "$setOnInsert": update })
            .upsert(true)
            .await
            .map_err(|_| "MongoDB sphere registration failed".to_string())?;
        Ok(result.upserted_id.is_some())
    }

    pub async fn customer_spheres(
        &self,
        batch_id: &str,
    ) -> Result<Vec<CustomerSphereRecord>, String> {
        let mut cursor = self
            .customer_spheres
            .find(doc! { "batchId": batch_id })
            .await
            .map_err(|_| "MongoDB sphere query failed".to_string())?;
        let mut spheres = Vec::new();
        while let Some(sphere) = cursor
            .try_next()
            .await
            .map_err(|_| "MongoDB sphere cursor failed".to_string())?
        {
            spheres.push(sphere);
        }
        Ok(spheres)
    }

    pub async fn register_customer_sphere_for_tenant(
        &self,
        tenant_id: &TenantId,
        sphere: &CustomerSphereRecord,
    ) -> Result<bool, String> {
        if sphere.tenant_id.as_ref() != Some(tenant_id) {
            return Err("sphere tenant does not match the requested tenant".to_string());
        }
        self.register_customer_sphere(sphere).await
    }

    /// Stored readings for one customer batch, newest first so the caller can
    /// cap the window without loading the whole collection.
    pub async fn customer_reading_history_for_tenant(
        &self,
        tenant_id: &TenantId,
        batch_id: &str,
        limit: usize,
    ) -> Result<Vec<HistoryReading>, String> {
        self.reading_history(
            doc! {
                "batchId": batch_id,
                "batchKind": "customer",
                "tenantId": tenant_id.as_str(),
            },
            limit,
        )
        .await
    }

    /// Stored readings for the public demo fixture. Legacy rows written before
    /// `batchKind` existed have no value, so only customer rows are excluded.
    pub async fn demo_reading_history(
        &self,
        batch_id: &str,
        limit: usize,
    ) -> Result<Vec<HistoryReading>, String> {
        self.reading_history(
            doc! {
                "batchId": batch_id,
                "batchKind": { "$ne": "customer" },
            },
            limit,
        )
        .await
    }

    async fn reading_history(
        &self,
        filter: Document,
        limit: usize,
    ) -> Result<Vec<HistoryReading>, String> {
        let mut cursor = self
            .readings
            .find(filter)
            .sort(doc! { "receivedAtMs": -1 })
            .limit(limit as i64)
            .await
            .map_err(|_| "MongoDB reading history query failed".to_string())?;
        let mut rows = Vec::new();
        while let Some(reading) = cursor
            .try_next()
            .await
            .map_err(|_| "MongoDB reading history cursor failed".to_string())?
        {
            rows.push(reading.history_row());
        }
        Ok(rows)
    }

    /// Latest reading per node for one customer batch, so the customer UI can
    /// show the measured values instead of only a last-report timestamp.
    pub async fn latest_customer_readings_for_tenant(
        &self,
        tenant_id: &TenantId,
        batch_id: &str,
    ) -> Result<Vec<CustomerReading>, String> {
        let mut cursor = self
            .readings
            .find(doc! {
                "batchId": batch_id,
                "batchKind": "customer",
                "tenantId": tenant_id.as_str(),
            })
            .limit(2000)
            .await
            .map_err(|_| "MongoDB reading query failed".to_string())?;
        let mut latest: Vec<CustomerReading> = Vec::new();
        while let Some(reading) = cursor
            .try_next()
            .await
            .map_err(|_| "MongoDB reading cursor failed".to_string())?
        {
            let risk_level = reading
                .telemetry
                .risk_level
                .map(heap::risk_level_label)
                .or(reading.risk_level.clone());
            let candidate = CustomerReading {
                node_id: reading.node_id.clone(),
                seq: reading.seq,
                moisture_wet_basis_pct: reading
                    .telemetry
                    .moisture_wet_basis_pct
                    .or(reading.moisture),
                temperature_c: reading.telemetry.temperature_c.or(reading.temperature),
                humidity_pct: reading.telemetry.humidity_pct,
                risk_level,
                risk_index: reading.telemetry.edge_risk_index,
                captured_at_ms: reading
                    .telemetry
                    .captured_at_epoch_ms
                    .or(reading.captured_at_ms),
                received_at_ms: reading.received_at_ms,
            };
            match latest
                .iter_mut()
                .find(|item| item.node_id == candidate.node_id)
            {
                Some(existing) => {
                    if (candidate.seq, candidate.received_at_ms)
                        > (existing.seq, existing.received_at_ms)
                    {
                        *existing = candidate;
                    }
                }
                None => latest.push(candidate),
            }
        }
        latest.sort_by(|a, b| a.node_id.cmp(&b.node_id));
        Ok(latest)
    }

    pub async fn delete_customer_sphere_for_tenant(
        &self,
        tenant_id: &TenantId,
        batch_id: &str,
        hardware_id: &str,
    ) -> Result<bool, String> {
        let result = self
            .customer_spheres
            .delete_one(doc! {
                "_id": format!("{batch_id}:{hardware_id}"),
                "batchId": batch_id,
                "tenantId": tenant_id.as_str(),
            })
            .await
            .map_err(|_| "MongoDB sphere delete failed".to_string())?;
        Ok(result.deleted_count > 0)
    }

    pub async fn customer_spheres_for_tenant(
        &self,
        tenant_id: &TenantId,
        batch_id: &str,
    ) -> Result<Vec<CustomerSphereRecord>, String> {
        let mut cursor = self
            .customer_spheres
            .find(tenant_spheres_filter(tenant_id, batch_id))
            .await
            .map_err(|_| "MongoDB sphere query failed".to_string())?;
        let mut spheres = Vec::new();
        while let Some(sphere) = cursor
            .try_next()
            .await
            .map_err(|_| "MongoDB sphere cursor failed".to_string())?
        {
            spheres.push(sphere);
        }
        Ok(spheres)
    }

    /// Spheres registered under one hardware ID in a tenant, across batches.
    /// A live serial packet names only the hardware ID, so this is how it finds
    /// the registration that should display it.
    pub async fn customer_spheres_by_hardware_for_tenant(
        &self,
        tenant_id: &TenantId,
        hardware_id: &str,
    ) -> Result<Vec<CustomerSphereRecord>, String> {
        let mut cursor = self
            .customer_spheres
            .find(doc! { "tenantId": tenant_id.as_str(), "hardwareId": hardware_id })
            .await
            .map_err(|_| "MongoDB sphere query failed".to_string())?;
        let mut spheres = Vec::new();
        while let Some(sphere) = cursor
            .try_next()
            .await
            .map_err(|_| "MongoDB sphere cursor failed".to_string())?
        {
            spheres.push(sphere);
        }
        Ok(spheres)
    }

    pub async fn collect_customer_sphere_for_tenant(
        &self,
        tenant_id: &TenantId,
        sphere_id: &str,
        collected_at_ms: i64,
        source: Option<&str>,
    ) -> Result<bool, String> {
        let result = self
            .customer_spheres
            .update_one(
                tenant_sphere_id_filter(tenant_id, sphere_id),
                doc! { "$set": { "collectedAtMs": collected_at_ms, "collectionSource": source } },
            )
            .await
            .map_err(|_| "MongoDB collection write failed".to_string())?;
        Ok(result.matched_count == 1)
    }

    pub async fn deploy_customer_sphere_for_tenant(
        &self,
        tenant_id: &TenantId,
        sphere_id: &str,
        deployed_at_ms: i64,
    ) -> Result<bool, String> {
        let result = self
            .customer_spheres
            .update_one(
                tenant_sphere_id_filter(tenant_id, sphere_id),
                doc! { "$set": { "deployedAtMs": deployed_at_ms } },
            )
            .await
            .map_err(|_| "MongoDB deployment write failed".to_string())?;
        Ok(result.matched_count == 1)
    }

    pub async fn mark_customer_spheres_reporting_for_tenant(
        &self,
        tenant_id: &TenantId,
        batch_id: &str,
        reports: &[(String, i64)],
    ) -> Result<usize, String> {
        let mut marked = 0usize;
        for (hardware_id, reported_at_ms) in reports {
            let sphere_id = format!("{batch_id}:{hardware_id}");
            let result = self
                .customer_spheres
                .update_one(
                    tenant_sphere_id_filter(tenant_id, &sphere_id),
                    doc! { "$max": { "lastReportingAtMs": reported_at_ms } },
                )
                .await
                .map_err(|_| "MongoDB sphere report update failed".to_string())?;
            marked += usize::from(result.matched_count == 1);
        }
        Ok(marked)
    }

    pub async fn enroll_customer_gateway_for_tenant(
        &self,
        tenant_id: &TenantId,
        gateway: &CustomerGatewayRecord,
    ) -> Result<(), String> {
        if gateway.tenant_id != *tenant_id {
            return Err("gateway tenant does not match the requested tenant".to_string());
        }
        let existing = self
            .customer_gateways
            .find_one(doc! { "_id": &gateway.id })
            .await
            .map_err(|_| "MongoDB gateway query failed".to_string())?;
        if existing.is_some_and(|gateway| gateway.status == GatewayStatus::Active) {
            return Err("gateway is already active".to_string());
        }
        self.customer_gateways
            .replace_one(doc! { "_id": &gateway.id }, gateway)
            .upsert(true)
            .await
            .map_err(|_| "MongoDB gateway enrollment failed".to_string())?;
        Ok(())
    }

    pub async fn customer_gateway_by_hub(
        &self,
        hub_id: &str,
    ) -> Result<Option<CustomerGatewayRecord>, String> {
        self.customer_gateways
            .find_one(doc! { "hubId": hub_id, "status": GatewayStatus::Active.as_str() })
            .await
            .map_err(|_| "MongoDB gateway query failed".to_string())
    }

    pub async fn customer_gateway_by_token_hash(
        &self,
        token_hash: &str,
    ) -> Result<Option<CustomerGatewayRecord>, String> {
        self.customer_gateways
            .find_one(doc! { "tokenHash": token_hash, "status": GatewayStatus::Active.as_str() })
            .await
            .map_err(|_| "MongoDB gateway credential query failed".to_string())
    }

    pub async fn revoke_customer_gateway_for_tenant(
        &self,
        tenant_id: &TenantId,
        hub_id: &str,
        revoked_at_ms: i64,
    ) -> Result<bool, String> {
        let mut filter = tenant_gateway_filter(tenant_id, hub_id);
        filter.insert("status", GatewayStatus::Active.as_str());
        let result = self
            .customer_gateways
            .update_one(
                filter,
                doc! { "$set": { "status": GatewayStatus::Revoked.as_str(), "revokedAtMs": revoked_at_ms } },
            )
            .await
            .map_err(|_| "MongoDB gateway revoke failed".to_string())?;
        Ok(result.matched_count == 1)
    }

    pub async fn record_customer_heartbeat(
        &self,
        tenant_id: &TenantId,
        hub_id: &str,
        last_seen_at_ms: i64,
        firmware_version: Option<&str>,
        queue_depth: Option<u32>,
    ) -> Result<bool, String> {
        let mut filter = tenant_gateway_filter(tenant_id, hub_id);
        filter.insert("status", GatewayStatus::Active.as_str());
        let mut update = Document::new();
        update.insert("lastSeenAtMs", last_seen_at_ms);
        if let Some(firmware_version) = firmware_version {
            update.insert("firmwareVersion", firmware_version);
        }
        update.insert("queueDepth", queue_depth.map(i64::from));
        let result = self
            .customer_gateways
            .update_one(filter, doc! { "$set": update })
            .await
            .map_err(|_| "MongoDB gateway heartbeat failed".to_string())?;
        Ok(result.matched_count == 1)
    }

    pub async fn customer_gateways_for_tenant(
        &self,
        tenant_id: &TenantId,
    ) -> Result<Vec<CustomerGatewayRecord>, String> {
        let mut cursor = self
            .customer_gateways
            .find(doc! { "tenantId": tenant_id.as_str() })
            .await
            .map_err(|_| "MongoDB gateway query failed".to_string())?;
        let mut gateways = Vec::new();
        while let Some(gateway) = cursor
            .try_next()
            .await
            .map_err(|_| "MongoDB gateway cursor failed".to_string())?
        {
            gateways.push(gateway);
        }
        Ok(gateways)
    }

    pub async fn ensure_customer_indexes(&self) -> Result<(), String> {
        let membership_index = IndexOptions::builder()
            .unique(true)
            .name("safeheap_customer_memberships_identity_v1".to_string())
            .build();
        let batch_index = IndexOptions::builder()
            .name("safeheap_customer_batches_tenant_v1".to_string())
            .build();
        let sphere_index = IndexOptions::builder()
            .name("safeheap_customer_spheres_tenant_v1".to_string())
            .build();
        let reading_index = IndexOptions::builder()
            .name("safeheap_readings_tenant_v1".to_string())
            .build();
        let gateway_hub_index = IndexOptions::builder()
            .unique(true)
            .name("safeheap_customer_gateways_hub_v1".to_string())
            .build();
        let gateway_token_index = IndexOptions::builder()
            .unique(true)
            .name("safeheap_customer_gateways_token_v1".to_string())
            .build();
        let gateway_tenant_index = IndexOptions::builder()
            .name("safeheap_customer_gateways_tenant_v1".to_string())
            .build();

        self.customer_memberships
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "issuer": 1, "oidcSub": 1, "customerId": 1 })
                    .options(membership_index)
                    .build(),
            )
            .await
            .map_err(|_| "MongoDB customer membership index creation failed".to_string())?;
        self.customer_batches
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "tenantId": 1 })
                    .options(batch_index)
                    .build(),
            )
            .await
            .map_err(|_| "MongoDB customer batch tenant index creation failed".to_string())?;
        self.customer_spheres
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "tenantId": 1, "batchId": 1 })
                    .options(sphere_index)
                    .build(),
            )
            .await
            .map_err(|_| "MongoDB customer sphere tenant index creation failed".to_string())?;
        self.readings
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "tenantId": 1, "batchId": 1 })
                    .options(reading_index)
                    .build(),
            )
            .await
            .map_err(|_| "MongoDB reading tenant index creation failed".to_string())?;
        self.customer_gateways
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "hubId": 1 })
                    .options(gateway_hub_index)
                    .build(),
            )
            .await
            .map_err(|_| "MongoDB gateway hub index creation failed".to_string())?;
        self.customer_gateways
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "tokenHash": 1 })
                    .options(gateway_token_index)
                    .build(),
            )
            .await
            .map_err(|_| "MongoDB gateway token index creation failed".to_string())?;
        self.customer_gateways
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "tenantId": 1 })
                    .options(gateway_tenant_index)
                    .build(),
            )
            .await
            .map_err(|_| "MongoDB gateway tenant index creation failed".to_string())?;
        Ok(())
    }

    pub async fn upsert_customer_membership(
        &self,
        membership: &CustomerMembership,
    ) -> Result<(), String> {
        self.customer_memberships
            .replace_one(
                doc! {
                    "issuer": &membership.issuer,
                    "oidcSub": &membership.oidc_sub,
                    "customerId": membership.customer_id.as_str(),
                },
                membership,
            )
            .upsert(true)
            .await
            .map_err(|_| "MongoDB customer membership write failed".to_string())?;
        Ok(())
    }

    pub async fn customer_memberships_for_identity(
        &self,
        issuer: &str,
        oidc_sub: &str,
    ) -> Result<Vec<CustomerMembership>, String> {
        let mut cursor = self
            .customer_memberships
            .find(doc! { "issuer": issuer, "oidcSub": oidc_sub })
            .await
            .map_err(|_| "MongoDB customer membership query failed".to_string())?;
        let mut memberships = Vec::new();
        while let Some(membership) = cursor
            .try_next()
            .await
            .map_err(|_| "MongoDB customer membership cursor failed".to_string())?
        {
            memberships.push(membership);
        }
        Ok(memberships)
    }

    pub async fn tenantless_counts(&self) -> Result<(usize, usize, usize), String> {
        let tenantless_filter = doc! {
            "$or": [
                { "tenantId": { "$exists": false } },
                { "tenantId": Bson::Null },
            ]
        };
        let batches = self
            .customer_batches
            .count_documents(tenantless_filter.clone())
            .await
            .map_err(|_| "MongoDB tenant migration report failed".to_string())?;
        let spheres = self
            .customer_spheres
            .count_documents(tenantless_filter.clone())
            .await
            .map_err(|_| "MongoDB tenant migration report failed".to_string())?;
        let readings = self
            .readings
            .count_documents(doc! {
                "batchKind": { "$ne": "demo" },
                "$or": [
                    { "tenantId": { "$exists": false } },
                    { "tenantId": Bson::Null },
                ]
            })
            .await
            .map_err(|_| "MongoDB tenant migration report failed".to_string())?;
        Ok((batches as usize, spheres as usize, readings as usize))
    }

    pub async fn ensure_auth_indexes(&self) -> Result<(), String> {
        let session_ttl = IndexOptions::builder()
            .expire_after(Duration::from_secs(0))
            .name("safeheap_app_sessions_ttl_v1".to_string())
            .build();
        let state_ttl = IndexOptions::builder()
            .expire_after(Duration::from_secs(0))
            .name("safeheap_oidc_states_ttl_v1".to_string())
            .build();
        self.app_sessions
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "expiresAt": 1 })
                    .options(session_ttl)
                    .build(),
            )
            .await
            .map_err(|_| "MongoDB session TTL index creation failed".to_string())?;
        self.oidc_states
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "expiresAt": 1 })
                    .options(state_ttl)
                    .build(),
            )
            .await
            .map_err(|_| "MongoDB OIDC state TTL index creation failed".to_string())?;
        Ok(())
    }

    pub async fn insert_app_session(
        &self,
        token_hash: &str,
        identity: &SessionIdentity,
        expires_at_ms: i64,
    ) -> Result<(), String> {
        let session = AppSessionDocument {
            id: token_hash.to_string(),
            oidc_sub: identity.oidc_sub.clone(),
            issuer: identity.issuer.clone(),
            expires_at: DateTime::from_millis(expires_at_ms),
            revoked: false,
            revoked_at: None,
        };
        self.app_sessions
            .insert_one(session)
            .await
            .map_err(|_| "MongoDB session write failed".to_string())?;
        Ok(())
    }

    pub async fn app_session(&self, token_hash: &str) -> Result<Option<SessionRecord>, String> {
        let session = self
            .app_sessions
            .find_one(doc! { "_id": token_hash })
            .await
            .map_err(|_| "MongoDB session read failed".to_string())?;
        Ok(session.map(|session| SessionRecord {
            identity: SessionIdentity {
                oidc_sub: session.oidc_sub,
                issuer: session.issuer,
            },
            expires_at_ms: session.expires_at.timestamp_millis(),
            revoked: session.revoked,
        }))
    }

    pub async fn revoke_app_session(&self, token_hash: &str, now_ms: i64) -> Result<(), String> {
        let now = DateTime::from_millis(now_ms);
        self.app_sessions
            .update_one(
                doc! { "_id": token_hash },
                doc! {
                    "$set": { "revoked": true, "revokedAt": now },
                    "$min": { "expiresAt": now },
                },
            )
            .await
            .map_err(|_| "MongoDB session revocation failed".to_string())?;
        Ok(())
    }

    pub async fn insert_pending_auth(
        &self,
        state: &str,
        pending: &PendingAuth,
        expires_at_ms: i64,
    ) -> Result<(), String> {
        let record = PendingAuthDocument {
            id: state.to_string(),
            nonce: pending.nonce.clone(),
            pkce_verifier: pending.pkce_verifier.clone(),
            return_to: pending.return_to.clone(),
            created_at_ms: pending.created_at_ms,
            expires_at_ms: pending.expires_at_ms,
            expires_at: DateTime::from_millis(expires_at_ms),
        };
        self.oidc_states
            .insert_one(record)
            .await
            .map_err(|_| "MongoDB OIDC state write failed".to_string())?;
        Ok(())
    }

    pub async fn consume_pending_auth(
        &self,
        state: &str,
        now_ms: i64,
    ) -> Result<Option<PendingAuth>, String> {
        let record = self
            .oidc_states
            .find_one_and_delete(doc! {
                "_id": state,
                "expiresAt": { "$gt": DateTime::from_millis(now_ms) },
            })
            .await
            .map_err(|_| "MongoDB OIDC state consume failed".to_string())?;
        Ok(record.map(|record| PendingAuth {
            nonce: record.nonce,
            pkce_verifier: record.pkce_verifier,
            return_to: record.return_to,
            created_at_ms: record.created_at_ms,
            expires_at_ms: record.expires_at_ms,
        }))
    }

    #[cfg(test)]
    pub async fn find_pending_auth(&self, state: &str) -> Result<Option<PendingAuth>, String> {
        let record = self
            .oidc_states
            .find_one(doc! { "_id": state })
            .await
            .map_err(|_| "MongoDB OIDC state read failed".to_string())?;
        Ok(record.map(|record| PendingAuth {
            nonce: record.nonce,
            pkce_verifier: record.pkce_verifier,
            return_to: record.return_to,
            created_at_ms: record.created_at_ms,
            expires_at_ms: record.expires_at_ms,
        }))
    }

    #[cfg(test)]
    pub async fn set_app_session_expiry(
        &self,
        token_hash: &str,
        expires_at_ms: i64,
    ) -> Result<(), String> {
        self.app_sessions
            .update_one(
                doc! { "_id": token_hash },
                doc! { "$set": { "expiresAt": DateTime::from_millis(expires_at_ms) } },
            )
            .await
            .map_err(|_| "MongoDB session test update failed".to_string())?;
        Ok(())
    }

    #[cfg(test)]
    pub async fn set_pending_auth_expiry(
        &self,
        state: &str,
        expires_at_ms: i64,
    ) -> Result<(), String> {
        self.oidc_states
            .update_one(
                doc! { "_id": state },
                doc! { "$set": { "expiresAt": DateTime::from_millis(expires_at_ms) } },
            )
            .await
            .map_err(|_| "MongoDB OIDC state test update failed".to_string())?;
        Ok(())
    }

    #[cfg(test)]
    pub async fn drop_database_for_test(&self) -> Result<(), String> {
        self.database
            .drop()
            .await
            .map_err(|_| "MongoDB test database cleanup failed".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_reading_documents_still_deserialize() {
        let document = doc! {
            "_id": "B:DEV-1:7",
            "batchId": "B",
            "nodeId": "DEV-1",
            "deviceId": "DEV-1",
            "seq": 7_i64,
            "moisture": 12.5_f64,
            "temperature": 31.0_f64,
            "receivedAtMs": 1_i64,
        };
        let reading: ReadingDocument = mongodb::bson::from_document(document)
            .expect("pre-v2 reading document still deserializes");

        assert_eq!(reading.id, "B:DEV-1:7");
        assert_eq!(reading.tenant_id, None);
        assert_eq!(reading.batch_kind, None);
        assert_eq!(reading.boot_id, None);
        assert_eq!(reading.captured_at_ms, None);
        assert_eq!(reading.risk_level, None);
        assert_eq!(reading.moisture, Some(12.5));
        assert_eq!(reading.temperature, Some(31.0));
        assert_eq!(reading.received_at_ms, 1);
    }

    #[test]
    fn tenant_owned_reading_documents_include_tenant_id() {
        let tenant = TenantId::parse("TENANT-1").unwrap();
        let reading = reading_document(
            "HEAP-1",
            "customer",
            Some(&tenant),
            "A1-1",
            "SPH-1",
            Some("boot-1"),
            7,
            SensorTelemetry::default(),
            1,
        );
        assert_eq!(reading.tenant_id.as_ref(), Some(&tenant));
        let value = mongodb::bson::to_document(&reading).unwrap();
        assert_eq!(value.get_str("tenantId").unwrap(), "TENANT-1");
        assert_eq!(value.get_str("batchKind").unwrap(), "customer");
    }

    #[test]
    fn demo_reading_documents_remain_unassigned() {
        let reading = reading_document(
            "POLLACHI-2026-11-B04",
            "demo",
            None,
            "A1-1",
            "DEV-A1-1",
            Some("boot-1"),
            7,
            SensorTelemetry::default(),
            1,
        );
        assert_eq!(reading.tenant_id, None);
        let value = mongodb::bson::to_document(&reading).unwrap();
        assert!(
            value
                .get("tenantId")
                .map_or(true, |value| value.as_null().is_some())
        );
        assert_eq!(value.get_str("batchKind").unwrap(), "demo");
    }

    #[test]
    fn tenant_filters_require_an_explicit_owner() {
        let tenant = TenantId::parse("TENANT-1").unwrap();
        let batches = tenant_batches_filter(&tenant);
        assert_eq!(batches.get_str("tenantId").unwrap(), "TENANT-1");
        assert!(batches.get("_id").is_none());

        let batch = tenant_batch_filter(&tenant, "HEAP-1");
        assert_eq!(batch.get_str("tenantId").unwrap(), "TENANT-1");
        assert_eq!(batch.get_str("_id").unwrap(), "HEAP-1");

        let spheres = tenant_spheres_filter(&tenant, "HEAP-1");
        assert_eq!(spheres.get_str("tenantId").unwrap(), "TENANT-1");
        assert_eq!(spheres.get_str("batchId").unwrap(), "HEAP-1");

        let sphere = tenant_sphere_id_filter(&tenant, "HEAP-1:SPH-1");
        assert_eq!(sphere.get_str("tenantId").unwrap(), "TENANT-1");
        assert_eq!(sphere.get_str("_id").unwrap(), "HEAP-1:SPH-1");

        let readings = tenant_readings_filter(&tenant, "HEAP-1");
        assert_eq!(readings.get_str("tenantId").unwrap(), "TENANT-1");
        assert_eq!(readings.get_str("batchId").unwrap(), "HEAP-1");

        let gateway = tenant_gateway_filter(&tenant, "HUB-1");
        assert_eq!(gateway.get_str("tenantId").unwrap(), "TENANT-1");
        assert_eq!(gateway.get_str("hubId").unwrap(), "HUB-1");
    }
}
