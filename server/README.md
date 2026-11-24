# SafeHeap API

The API is a Rust/Axum server. The React + TypeScript website calls it at the
same `/api` origin. In the cloud, this server also serves the built website so
the browser never receives MongoDB credentials.

## Run locally

```powershell
Copy-Item ..\.env.example ..\.env
cargo run
```

Without `MONGODB_URI`, the API uses a versioned local JSON snapshot at
`data/heap-state.json`. With an Atlas URI, it connects to MongoDB and restores
the active batch. Set `SAFEHEAP_REQUIRE_MONGODB=true` to make startup fail if
the database is not configured or reachable.

## Routes

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Service version and current storage (`mongodb` or `local-json`) |
| GET | `/api/batches/{id}?mode=copra\|peat&wet=true\|false` | Batch metadata, 30 lattice nodes, risk bands, collection counts, curve |
| POST | `/api/ingest` | Accept 1–500 gateway readings; deduplicate by batch, sphere, and sequence |
| POST | `/api/heap/nodes/{id}/rake` | Record a raking action |
| POST | `/api/heap/nodes/{id}/ping` | Ask the gateway to locate a sphere |
| POST | `/api/heap/nodes/{id}/collect` | Record QR/NFC/manual recovery |
| POST | `/api/heap/demo/{action}` | Demo controls: risk, critical, dry, auto, collect, reset-collection |
| POST | `/api/batches/{id}/close` | Hash the submitted process record |

`/api/ingest` accepts this shape:

```json
{
  "schemaVersion": 1,
  "batchId": "POLLACHI-2026-11-B04",
  "snapshots": [
    { "nodeId": "C2-1", "seq": 1841, "moisture": 13.6, "temperature": 35.4 }
  ]
}
```

Moisture and temperature are optional. Unknown sphere IDs are counted but do
not change the 3D lattice. In Atlas mode, the raw reading event is retained and
the latest heap snapshot is written to `heap_state`; recovery hashes are stored
in `closed_batches`. In local mode, the latest state is saved to JSON and the
dedupe set resets on restart.

## Settings

| Variable | Purpose |
|---|---|
| `MONGODB_URI` | Private Atlas connection string; set only on the server/host |
| `MONGODB_DATABASE` | Database name; defaults to `safeheap` |
| `SAFEHEAP_REQUIRE_MONGODB` | Refuse startup without a working Atlas connection |
| `SAFEHEAP_PORT` / `PORT` | Listening port; defaults to `8080` |
| `SAFEHEAP_HOST` | Bind address; defaults to `0.0.0.0` |
| `WEB_DIST` | Built website folder; Docker sets this automatically |
| `SAFEHEAP_STATE` | Local JSON snapshot path; defaults to `data/heap-state.json` |
| `SAFEHEAP_REALERT_SECS` | Re-alert timeout; defaults to `7200` seconds |
| `SAFEHEAP_TOTEM_URL` | Gateway totem endpoint |
| `SAFEHEAP_PING_URL` | Gateway ping endpoint |

See the root [deployment guide](../DEPLOYMENT.md) for Atlas and hosting steps.

## Important limits

- The 30-sphere layout and the drying curve are prototype data. Microbial growth
  timing is not calculated or validated by this API.
- Gateway authentication and user accounts are not implemented yet. Do not
  treat the public demo endpoints as a production control system.
- Keep immediate safety alerts on the gateway. The cloud API stores readings
  and updates the dashboard; it is not the real-time safety loop.
