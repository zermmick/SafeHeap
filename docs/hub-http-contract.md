# Hub HTTP contract

What a yard hub (the ESP32-class gateway) sends to the SafeHeap API. This is the
subset of the API that firmware depends on; customer sign-in and the browser
pages are not part of it.

The hub never sends a tenant ID, a customer ID, or a batch's tenant. The server
derives the tenant from the credential it was given at enrollment.

## 1. Enrollment (operator, not the hub)

A SafeHeap operator enrolls the hub once. This returns the credential **once**
and never shows it again, so the hub's credential has to be stored on the hub at
provisioning time.

```http
POST /api/admin/gateways
x-safeheap-admin-token: <operator token>
Content-Type: application/json

{"tenantId": "customer-a", "hubId": "FARM-A-HUB-01"}
```

```json
{"gateway": {"id": "FARM-A-HUB-01", "hubId": "FARM-A-HUB-01", "status": "active", "...": "..."},
 "credential": "sh_..."}
```

The server stores only a SHA-256 hash of that credential. Re-enrolling the same
`hubId` while it is active returns `409`. Revoking is
`POST /api/admin/gateways/revoke` with the same body, and revoking is immediate:
the next request from that hub gets `401`.

## 2. Authentication on every hub request

```http
x-safeheap-gateway-token: <credential>
```

- Missing, unknown, or revoked credential: `401`.
- Valid credential but the request names a different `hubId`: `403`.
- `x-safeheap-token` with `SAFEHEAP_INGEST_TOKEN` is the demo-batch path only. A
  customer hub must not use it; it only works when the operator has explicitly
  enabled `SAFEHEAP_ALLOW_SHARED_INGEST_FALLBACK`.

## 3. Heartbeat

Send this on boot, then on a fixed interval (60 s is a reasonable default).

For a demo without hardware, `tools/hub-simulator.mjs` sends exactly this
heartbeat on an interval and reports the firmware string `hub-simulator`, so the
Hubs card never looks like a real device is talking. It does not upload readings.

```http
POST /api/gateway/heartbeat
x-safeheap-gateway-token: <credential>
Content-Type: application/json

{"hubId": "FARM-A-HUB-01", "firmwareVersion": "1.4.2", "queueDepth": 12}
```

| Field | Type | Required | Rule |
|---|---|---|---|
| `hubId` | string | yes | ≤ 128 chars, trimmed, must equal the credential's hub |
| `firmwareVersion` | string | no | ≤ 64 chars |
| `queueDepth` | integer | no | unsigned 32-bit; readings waiting to upload |

Response `200`:

```json
{"hubId": "FARM-A-HUB-01", "accepted": true, "serverTimeMs": 1790000000000}
```

Behaviour the firmware can rely on:

- **Unknown fields are rejected with `400`.** The body is parsed strictly, so do
  not add fields the server does not know; a firmware update and a server update
  have to land together.
- **`queueDepth` is cleared when you omit it.** It is a live measurement: if a
  heartbeat does not include it, the API stops claiming a depth instead of
  showing a stale one.
- **`firmwareVersion` is kept when you omit it.** It is a device attribute that
  only changes when you update.
- A heartbeat can never create a hub or reactivate a revoked one.
- `serverTimeMs` is the server's clock. Trust it over the device clock for
  anything that has to line up with other hubs.

A hub reads as **online** while its last heartbeat is inside the API's window
(`SAFEHEAP_GATEWAY_ONLINE_WINDOW_SECS`, default 300 s, max 86400). Online is
derived when the customer loads the page; the server does not store a boolean.

## 4. Telemetry upload

```http
POST /api/ingest
x-safeheap-gateway-token: <credential>
Content-Type: application/json

{"schemaVersion": 2, "batchId": "HEAP-...", "hubId": "FARM-A-HUB-01",
 "snapshots": [{"nodeId": "SPHERE-0142", "seq": 41, "...": "..."}]}
```

- `hubId` is required for a non-demo batch; the credential must own it and the
  batch must belong to the same tenant.
- Every `nodeId` must already be registered to that tenant, or the whole batch
  is rejected with `403` listing the unregistered IDs. Register spheres through
  the customer pages or `POST /api/customer/batches/{id}/spheres` first.
- Retries are safe. Readings are keyed by batch, device, boot ID and sequence, so
  a re-sent packet is counted as a duplicate instead of stored twice.
- A reference ESP32 ball sketch that posts this payload every 5 s lives in
  `firmware/safeheap_ball/`; it reports temperature/humidity only, sends
  `riskLevel: "UNKNOWN"`, and is not a production hub.
- The full v2 payload is in `shared/sample-ingest-v2.json`; the server validates
  it, and derived moisture or risk values require `calibrationId` and
  `calculationVersion`. Sensor fields accept both the camelCase names
  (`temperatureC`, `humidityPct`) and the hardware names from the fixture
  (`sht4xTempC`, `sht4xRhPct`), so firmware can send either. A snapshot flagged `CALIBRATION_MISSING` must not also
  report derived moisture, or the batch is rejected with `400`.

## 5. Status codes

| Code | Meaning for firmware |
|---|---|
| 200 / 202 | accepted (202 on ingest) |
| 400 | malformed body, unknown field, or a validation rule the payload breaks |
| 401 | credential missing, unknown, or revoked — stop retrying, re-enrollment needed |
| 403 | credential does not own this `hubId`, or hardware is not registered |
| 404 | the route or batch does not exist |
| 409 | conflict, such as re-enrolling an active hub |
| 503 | storage unavailable — retry with backoff, keep the readings queued |

## 6. What the hub must not do

- Do not measure or claim aflatoxin. The hub reports sensor values and a risk
  level from its local rule set; the cloud stores and forwards that verdict and
  must not substitute its own formula.
- Do not send a time-to-danger estimate. The API rejects that field.
- Do not retry a `401` in a loop. A revoked credential does not come back.
