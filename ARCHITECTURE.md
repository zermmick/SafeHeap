# SafeHeap system architecture

**Status:** Working architecture baseline for software and hardware integration.
**Repository reviewed:** 26 November 2026.

This document describes the intended end-to-end system and separates current code from planned hardware behavior. It is intended to guide implementation in this repository.

## 1. Current repository state

The current software stack is:

- React, TypeScript, Vite, and Three.js in **web/**.
- Rust and Axum in **server/**.
- MongoDB Atlas accessed only through the Rust service.
- One Render Docker service serves both the compiled website and API routes. Vercel is optional; the browser must never connect directly to Atlas.

Implemented parts include a single fixed batch, a 27-position layout, a telemetry ingest endpoint, reading deduplication, stored per-sphere reading history with a content digest, Atlas persistence, collection/raking records, and a TypeScript dashboard. The UI polls the API every four seconds. Demo actions and an isolated simulation view also exist.

Important limits in the current code:

- The main demo dashboard still uses one fixed batch ID. The separate customer
  setup workflow supports creating and listing tenant-owned batches.
- The API defines 27 planned slots, drawn on a 3 × 3 × 3 grid for display only; registered spheres fill them in registration order. The hand-off brief says 30. This must be resolved before registering a physical fleet; the target model should support a configurable slot count.
- `firmware/safeheap_ball/` is a reference Arduino sketch for one Wi-Fi ball (ESP32 with an SHT30 or DHT22). It uploads temperature and humidity every 5 s, reports no moisture and `riskLevel: UNKNOWN`, and has not been flashed or field-tested. The real product still needs sphere/hub firmware with ESP-NOW, the local risk decision, a microSD queue and command polling.
- OIDC login, opaque app sessions, a customer sign-in/setup page, operator-provisioned memberships, and per-request tenant authorization are implemented. Memberships are resolved by OIDC issuer plus subject; users with multiple active memberships must select a customer, and the server validates that selection. There is no public signup or role-specific permission model. `SAFEHEAP_INGEST_TOKEN` is required in production but authorizes only the fixed demo batch; customer hubs use operator-enrolled, SHA-256-hashed per-hub credentials in `x-safeheap-gateway-token`, with an explicit opt-in shared-token migration fallback.
- Telemetry supports temperature, humidity, raw pad values, moisture estimates, battery, RSSI, firmware, calibration ID, timestamp, and edge risk index. Hub heartbeat exists as `POST /api/gateway/heartbeat`: it records last seen, firmware version and an optional reported queue depth, and derives online state from a configurable window. Heartbeats are not kept as history, so hub flapping is not yet visible. The water-activity, quality-flags, boot-ID, and calculation-version contract is still incomplete.
- The server currently derives a risk level from moisture thresholds. The brief also describes local decision-making on hardware. The target below makes the hub the authoritative local alarm decision-maker.
- Without MongoDB (`SAFEHEAP_STORAGE=local-json`, the development default) the demo keeps a bounded ring of received readings (2,000 rows, at most 200 per sphere) so the sparkline and CSV stay reproducible across restarts. Atlas keeps the full history; both are read through the same `/api/batches/{id}/readings` route.
- The rendered brick stagger in CrystalLattice.tsx is visual only. Physical coordinates returned by the API still describe the configured grid.
- The exporter and certificate are previews. The drying curve is illustrative, and no validated time-to-microbial-danger estimate exists.

Older documents describe alternative storage stacks such as Firestore or Postgres. Those are not the current implementation. Keep Rust, MongoDB Atlas, and the existing Render deployment unless the project owners explicitly choose a migration.

## 2. Target architecture

~~~mermaid
flowchart LR
  Sensors["SHT4x + four pad front end"] --> Sphere["Sphere ESP32-C3"]
  Sphere <-->|"ESP-NOW: readings, ACK, configuration"| Hub["Totem / hub ESP32-C3"]
  Hub --> Local["Local risk decision, lamp/siren, microSD queue"]
  Hub <-->|"Outbound HTTPS: upload, config, command polling"| API["Rust Axum API on Render"]
  API <--> DB[("MongoDB Atlas")]
  API -->|"same-origin JSON API"| Web["React + TypeScript + Three.js"]
  Web -->|"operator actions"| API
~~~

The internet is not part of the immediate safety loop. Spheres report to the hub, and the hub computes the live alert and drives the totem locally. The hub stores readings while offline and synchronizes them to the cloud when the connection returns. The website is for monitoring, history, recovery, and reporting; it is not required for the physical alert to work.

## 3. Responsibility by component

### Sphere

- Sample the SHT4x temperature and relative humidity.
- Read all four pad channels and report raw readings plus per-face quality/contact information.
- Filter noisy samples and calculate calibrated moisture only when a valid calibration profile is loaded.
- Include a stable device identity, boot identity, and monotonic sequence number.
- Keep a short retry buffer as specified by the final firmware design.
- Accept acknowledgements and configuration from the hub.
- Report an unknown or uncalibrated moisture result as null with a quality flag; never invent a numeric value.

The analog front end and pad wiring are not documented well enough to define ADC units, GPIOs, or a production calibration formula. Those fields must remain explicitly raw/configurable until the board and circuit are confirmed.

### Totem / hub

- Receive and validate sphere frames; map device IDs to the active batch and physical position.
- Add hub receipt time and the radio RSSI measured by the hub.
- Deduplicate using device ID, boot ID, and sequence number.
- Compute the active risk state from the approved calibration and threshold versions.
- Drive its lamp/siren locally, including with no internet.
- Append readings and decisions to local storage; the hand-off brief proposes microSD with a hash chain and a short sphere-side retry ring.
- Upload batches over authenticated HTTPS and retry safely.
- Poll the cloud for new configuration and queued commands. A Render server cannot reach a yard hub at 127.0.0.1; cloud-to-yard communication must be initiated by the hub.

### Rust API

- Authenticate gateway uploads and user actions.
- Validate schema version, batch, device assignment, values, timestamps, and sequence.
- Persist immutable reading events and operational events.
- Maintain queryable latest-state summaries for the dashboard.
- Return batch, position, device, history, recovery, and gateway status to the website.
- Return upload acknowledgements and provide configuration/command responses to hubs.

### MongoDB Atlas

Use Atlas as durable storage. Keep the URI server-side only. Suggested collections:

- **yards:** yard identity and configuration.
- **batches:** batch metadata, crop profile, lifecycle, and configured positions.
- **devices:** permanent sphere and hub identities, firmware, and lifecycle.
- **assignments:** time-bounded device-to-position assignments.
- **readings:** immutable sensor snapshots, uniquely keyed by batch, device, boot, and sequence.
- **gateway_state:** latest hub heartbeat, upload time, storage health, and backlog count.
- **events:** alerts, acknowledgements, inspections, raking, recovery, and calibration changes.
- **commands:** cloud-originated commands with expiry and acknowledgement status.
- **closed_batches:** frozen record digest and certificate metadata.

The existing heap_state document can remain as a fast summary/cache, not the only source of historical truth.

### Website

The website reads the Rust API and never talks to MongoDB. It displays measurements, their source and timestamps, operational state, and histories. It must distinguish no data, stale data, uncalibrated data, and a confirmed alert. A sphere going offline is not evidence that it was collected.

## 4. Identity, position, and counts

Keep these identifiers distinct:

- **yardId:** the yard.
- **batchId:** one stored heap / production batch.
- **hubId:** the totem gateway.
- **deviceId:** permanent physical sphere identity, printed as a QR code, for example SH-001.
- **slotId:** planned location within one batch, using the configured layout ID, for example C2-1.
- **bootId:** changes after a sphere reboot so sequence resets cannot collide.
- **seq:** monotonically increasing reading number within one boot.

The device-to-slot assignment belongs to the batch, not permanently to the sphere. Replacing a sphere preserves both devices' history.

Keep operational counts separate:

- **Planned:** configured positions in the batch.
- **Assigned:** positions with a registered sphere.
- **Deployed:** spheres confirmed placed in the heap.
- **Reporting:** deployed spheres with a recent valid packet.
- **Collected:** spheres explicitly recovered by QR/NFC scan or recorded manual recovery.
- **Still to recover:** deployed minus collected.

Do not count a missing radio packet as recovery. Do not hardcode 27 or 30; make the batch position list authoritative once the team resolves the current mismatch.

## 5. Telemetry contract

Freeze a logical, versioned contract before writing firmware. The sphere protocol and the cloud JSON envelope are separate contracts: the hub translates the compact radio frame into the cloud envelope.

### Sphere to hub: measurement

Required logical fields:

- protocol version and frame type;
- short device identity mapped to permanent deviceId;
- bootId, seq, and uptimeMs;
- capture timestamp only if the device has trustworthy time, plus a time-quality flag;
- temperatureC and humidityPct;
- capPadsRaw: four raw pad measurements;
- four pad quality/contact flags;
- moistureWetBasisPct and optionally dry-basis moisture, only when calibrated;
- calibration/profile version;
- batteryV;
- measurement quality flags such as sensor error, air gap, saturation, or calibration missing.

Firmware version and detailed diagnostic counters can be sent in a less frequent heartbeat frame. RSSI is measured and attached by the hub, not by the sphere. The hub attaches slotId from its assignment table rather than trusting a sphere to choose its own position.

The hand-off brief proposes a 24-byte frame. Treat that as a design target, not an ESP-NOW protocol limit. Espressif documents up to 250 bytes for ESP-NOW v1.0 and 1,470 bytes for v2.0. Define and validate fields/units first; only then choose a compact encoding. See the [ESP-NOW guide](https://docs.espressif.com/projects/esp-idf/en/stable/esp32c3/api-reference/network/esp_now.html).

### Hub to cloud: batch upload

Target envelope, extending the current /api/ingest schema:

~~~json
{
  "schemaVersion": 2,
  "batchId": "POLLACHI-2026-11-B04",
  "yardId": "POLLACHI-YARD-03",
  "hubId": "TH-001",
  "hubBootId": "boot-17",
  "gateway": {
    "receivedAtEpochMs": 1795603200000,
    "firmwareVersion": "0.1.0",
    "wifiOnline": true,
    "storageHealthy": true,
    "queueDepth": 0
  },
  "snapshots": [
    {
      "nodeId": "SH-001",
      "slotId": "C2-1",
      "bootId": "boot-4",
      "seq": 1841,
      "capturedAtEpochMs": null,
      "timestampQuality": "hub-received",
      "temperatureC": 33.4,
      "humidityPct": 81.2,
      "capPadsRaw": [1200, 1188, 1222, 1197],
      "padsContact": [true, true, true, true],
      "moistureWetBasisPct": null,
      "moistureDryBasisPct": null,
      "batteryV": 3.24,
      "rssiDbm": -71,
      "firmwareVersion": "0.1.0",
      "calibrationId": null,
      "qualityFlags": ["CALIBRATION_MISSING"],
      "waterActivity": null,
      "edgeRiskIndex": null,
      "riskLevel": "UNKNOWN",
      "calculationVersion": null,
      "clockHoursRemaining": null
    }
  ]
}
~~~

In the current API, nodeId is treated as the device identity and slotId as the layout position. Keep this mapping or make a deliberate versioned migration; do not conflate these identifiers. Hub receipt time must be preserved separately from sensor capture time.

The hub upload response should include accepted, duplicate, unmapped, and rejected counts with reasons. An upload retry must not create duplicate readings.

### Cloud to hub

The hub initiates HTTPS requests because it sits behind yard networking/NAT. Cloud responses provide:

- current batch and device-to-slot assignments;
- crop/material profile, sampling interval, calibration version, and approved threshold/model version;
- pending command IDs, command type, target, expiry, and acknowledgement state.

The hub acknowledges config version and command ID after applying them. Commands such as find-this-sphere are queued by the API, fetched by the hub, forwarded over ESP-NOW, and marked acknowledged only after hub/device confirmation.

### Cloud to website

The batch response should contain:

- batch metadata and configured position geometry;
- per-position device assignment, latest actual reading, timestamps, quality flags, status, and history reference;
- gateway online/stale state, last receipt, and store-and-forward backlog;
- independent planned/assigned/deployed/reporting/collected counts;
- action and recovery event history.

The existing four-second poll is acceptable for the first vertical slice. Add server-sent events or WebSockets only if measured UI latency requires them.

## 6. Decision and trust rules

- Keep raw pad readings alongside derived values so calibration can be reviewed later.
- Include calibrationId and calculationVersion for every derived moisture or risk value.
- The sphere performs sensor-level processing and calibrated moisture estimation. The hub is the authoritative place for final risk state and local totem alarm. The cloud stores and serves that result; it must not silently substitute another formula.
- The current thresholds are prototype operating bands, not a validated microbial forecast. Do not display a time-to-danger countdown; the API already rejects non-null clockHoursRemaining.
- If moisture is not calibrated, display the raw measurements and “uncalibrated”; do not color the position as safe.
- Keep gateway authentication separate from user sign-in. Require enrolled per-hub credentials for customer uploads in production; `SAFEHEAP_INGEST_TOKEN` authorizes only the demo batch unless the explicit migration fallback is enabled.
- Keep assignment, recovery, threshold, and batch-close writes protected by user authorization.
- For offline buyer verification, the brief's ECDSA P-256 signing plan is more appropriate than the older playbook's HMAC-only certificate idea: a buyer can verify a public-key signature without receiving a shared secret. Keep transport authentication and certificate signing as separate mechanisms.

## 7. Proposed API surface

Retain working routes where possible and add the missing workflow:

Implemented today: `POST /api/gateway/heartbeat`, authenticated with the enrolled per-hub credential rather than a path ID, and `GET /api/customer/gateways`, which returns the caller's tenant only with `online` derived on read. The `/api/gateways/{id}/…` family below is still proposed. The hub-facing subset, with request bodies and firmware rules, is written out in `docs/hub-http-contract.md`.

| Method | Route | Purpose |
|---|---|---|
| GET | /api/health | Service and Atlas status |
| GET | /api/batches | List batches |
| POST | /api/batches | Create a batch and its planned positions |
| GET | /api/batches/{id} | Batch overview, latest positions, counts, gateway status |
| GET | /api/batches/{id}/readings | Implemented: stored readings grouped by sphere, newest points first-capped per sphere, plus a SHA-256 digest of the returned rows |
| POST | /api/admin/gateways | Operator-enroll a tenant-owned hub; return one-time credential |
| POST | /api/admin/gateways/revoke | Operator-revoke an active hub credential |
| POST | /api/ingest | Authenticated hub uploads; idempotent |
| POST | /api/gateway/heartbeat | Implemented: hub last seen, firmware and reported queue depth; last sync and command polling are still proposed |
| GET | /api/customer/gateways | Implemented: tenant-scoped hub list with derived online state |
| POST | /api/customer/batches/{id}/spheres/{hardwareId}/deploy | Implemented: an operator records a sphere as installed; drives the deployed count |
| GET | /api/gateways/{id}/config | Current assignments and versioned configuration |
| GET | /api/gateways/{id}/commands | Poll queued commands |
| POST | /api/gateways/{id}/commands/{commandId}/ack | Record command result |
| POST | /api/batches/{id}/assignments | Register/reassign a sphere to a position |
| POST | /api/batches/{id}/positions/{slotId}/recover | Log a scanned/manual recovery event |
| POST | /api/batches/{id}/positions/{slotId}/actions | Log inspection/raking; queue device action only if needed |
| POST | /api/batches/{id}/close | Freeze and hash/sign the process record |

## 8. Website navigation

Organize the production workflow around:

1. **Yard:** active batch, hub status, alert list, live 3D map, and data freshness.
2. **Sphere detail:** ID/slot, last reading, history, battery, RSSI, calibration, and quality.
3. **Worker:** mobile inspection and raking steps with a recorded outcome.
4. **Recovery:** scan QR/NFC, log retrieval, and reconcile deployed versus recovered.
5. **Batches/Reports:** history, close batch, export process record.
6. **Devices:** enroll hub/spheres, assign positions, see unassigned/stale/replaced devices.
7. **Simulation/Help:** separate demo and explanatory material from live batch data.

The 3D display transform can stagger sphere courses for readability, but it must not change the canonical physical coordinates used for assignment and mesh calculations. If the physical plan itself is staggered, update the backend positions and radio-distance calculation too.

## 9. Implementation order: where to start

### Phase 0 — Freeze the architecture contract

Resolve and document:

1. Is the pilot layout 27 or 30 positions? Current Rust code says 27; the hand-off brief says 30.
2. Confirm that spheres estimate calibrated moisture and the hub owns the final risk/alarm decision.
3. Confirm board model, pad front-end circuit, raw-value units, calibration procedure, sample interval, and firmware framework.
4. Define device ID, boot ID, sequence, timestamps/time-quality, and packet/schema versions.
5. Separate gateway upload authentication from user access and certificate signatures.

Do not block software contract work on GPIO details; keep the sensor driver and pad conversion behind a configurable interface.

### Phase 1 — Build one end-to-end software slice

Create one canonical versioned telemetry contract and one recorded sample fixture. Feed that fixture through Rust ingest, persist it in Atlas, read it back through the batch API, and display its actual device ID, slot, measurement, timestamp, and freshness in the website. A retry must deduplicate. No demo value may appear in the live batch.

### Phase 2 — Add device and batch lifecycle

Add configurable batch positions, sphere registration/assignment history, gateway health, recovery events, and protected operator actions. Keep the current batch data through a safe migration.

### Phase 3 — Implement hub firmware and offline sync

Implement the sphere and hub protocol, local decision, totem output, microSD queue/hash chain, TLS upload, ACK/retry, configuration polling, and command acknowledgement. Integrate sensor drivers only after wiring and calibration are confirmed.

### Phase 4 — Field validation and reports

Measure pad response against oven-dry samples for each material, document error and calibration version, test ESP-NOW packet delivery in the real heap, and validate thresholds with the domain team. Only then enable stronger risk claims or signed buyer records.

## 10. Reference files and conflicts

- Current app navigation and polling: **web/src/App.tsx**.
- Current frontend DTOs and API calls: **web/src/data.ts**, **web/src/api.ts**.
- Current Rust routes/ingest/auth behavior: **server/src/main.rs**.
- Current node geometry, telemetry fields, status rules, and collection state: **server/src/heap.rs**.
- Current Mongo collections: **server/src/mongo_store.rs**.
- Shared prototype thresholds: **shared/thresholds.json**.
- Deployment: **Dockerfile**, **render.yaml**, and **DEPLOYMENT.md**.
- Older planning material (internal playbook and hand-off documents) is not part of this repository. Where it recommended other cloud or database stacks, it must not override the running Rust + Atlas architecture.

