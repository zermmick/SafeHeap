# SafeHeap API

The API is a Rust/Axum server. The React + TypeScript website calls it at the
same `/api` origin. In the cloud, this server also serves the built website so
the browser never receives MongoDB credentials.

## Run locally

```powershell
Copy-Item ..\.env.example .env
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
| GET | `/api/batches/{id}?mode=copra\|peat&wet=true\|false` | Batch metadata, 30 lattice nodes with host-relative offsets, mesh geometry, risk bands, collection counts, curve |
| POST | `/api/ingest` | Accept 1–500 gateway readings; deduplicate by batch, sphere, and sequence |
| POST | `/api/heap/nodes/{id}/rake` | Record a raking action |
| POST | `/api/heap/nodes/{id}/ping` | Ask the gateway to locate a sphere |
| POST | `/api/heap/nodes/{id}/collect` | Record QR/NFC/manual recovery |
| POST | `/api/heap/demo/{action}` | Demo controls: risk, critical, dry, auto, collect, reset-collection |
| POST | `/api/batches/{id}/close` | Hash the submitted process record |

`/api/ingest` accepts a batch envelope or a single top-level snapshot. Field
aliases accept the snake_case names used by the hardware brief and the
camelCase names returned by the website. Example batch:

```json
{
  "schema_version": 1,
  "batch_id": "POLLACHI-2026-11-B04",
  "yard_id": "POLLACHI-YARD-03",
  "crop_mode": "MODE_COCO_PEAT",
  "snapshots": [
    {
      "node_id": "SH-NODE-14",
      "slot_id": "C2-1",
      "seq": 1841,
      "sht4x_temp_c": 35.4,
      "sht4x_rh_pct": 72.1,
      "cap_pads_raw": [1200, 1188, 1222, 1197],
      "pads_contact": [true, true, true, true],
      "moisture_wet_basis_pct": 13.6,
      "moisture_dry_basis_pct": 15.7,
      "battery_v": 3.82,
      "rssi_dbm": -61,
      "firmware_version": "0.1.0",
      "calibration_id": "field-cal-01",
      "timestamp_epoch": 1795603200,
      "risk_index": null,
      "clock_hours_remaining": null
    }
  ]
}
```

Moisture and temperature are optional. `clock_hours_remaining` must remain
null or be omitted until a field-validated model exists. `node_id` is the
stable hardware identity. Set `slot_id` to a configured lattice position such
as `C2-1` so that device updates the matching 3D sphere. For an early
prototype without separate identities, `node_id` can itself be the slot ID.
Other IDs without a known `slot_id` are retained in Atlas and counted as
unmapped in the ingest response. In Atlas mode, each reading event is retained and
the latest heap snapshot is written to `heap_state`; recovery hashes are stored
in `closed_batches`. In local mode, the latest state is saved to JSON and the
dedupe set resets on restart.

Set `SAFEHEAP_INGEST_TOKEN` on the API host before connecting a physical hub.
When configured, every ingest request must include the same value in the
`x-safeheap-token` header. Without it, `/api/ingest` is open, which is useful for
the current setup demo but not suitable for a deployed sensor fleet.

## Mesh geometry

One sphere is the host: it is placed first and is the origin every other
sphere is measured from. It is the middle-column, front-row, mid-core cell
(`B3-1` in the current layout), so no sphere is more than half a metre from it.

The trellis sits on a 20 cm pitch:

| Measure | Value |
|---|---|
| Pitch between neighbours | 0.20 m |
| Farthest sphere from the host | 0.49 m |
| Worst-case pair distance | 0.917 m |
| Link budget enforced | < 1.00 m |

The 1 m range is only a design target. `heap::mesh()` computes planned
distances from the configured lattice; it does not measure radio connectivity.
The ESP-NOW LR link needs a field test in an actual loaded heap. The geometry
check only verifies that the plan stays below the selected target.

`GET /api/batches/{id}` returns that check as `mesh`
(`hostId`, `pitchM`, `maxFromHostM`, `maxPairM`, `rangeM`, `withinBudget`), and
every node carries `host`, `offsetM` (`[x, y, z]` in metres, `+x` east, `+y` up,
`+z north) and planned `distanceM` from the host. The 3D scene draws the
spheres further apart than 20 cm so they stay touchable on a tablet; these are
configured positions, not surveyed coordinates.

## Settings

| Variable | Purpose |
|---|---|
| `MONGODB_URI` | Private Atlas connection string; set only on the server/host |
| `MONGODB_DATABASE` | Database name; defaults to `safeheap` |
| `SAFEHEAP_REQUIRE_MONGODB` | Refuse startup without a working Atlas connection |
| `SAFEHEAP_INGEST_TOKEN` | Optional shared secret required by `/api/ingest` when configured |
| `SAFEHEAP_PORT` / `PORT` | Listening port; defaults to `8080` |
| `SAFEHEAP_HOST` | Bind address; defaults to `0.0.0.0` |
| `SAFEHEAP_ALLOWED_ORIGINS` | Comma-separated exact website origins allowed for cross-origin browser calls; leave unset for same-origin hosting |
| `WEB_DIST` | Built website folder; Docker sets this automatically |
| `SAFEHEAP_STATE` | Local JSON snapshot path; defaults to `data/heap-state.json` |
| `SAFEHEAP_REALERT_SECS` | Re-alert timeout; defaults to `7200` seconds |
| `SAFEHEAP_TOTEM_URL` | Gateway totem endpoint |
| `SAFEHEAP_PING_URL` | Gateway ping endpoint |

See the root [deployment guide](../DEPLOYMENT.md) for Atlas and hosting steps.

## Important limits

- The 30-sphere layout and the drying curve are prototype data. Microbial growth
  timing is not calculated or validated by this API.
- The gateway shared token is optional, and user accounts are not implemented.
  Configure the token before connecting the ESP32 hub; do not treat the public
  demo endpoints as a production control system.
- Keep immediate safety alerts on the gateway. The cloud API stores readings
  and updates the dashboard; it is not the real-time safety loop.
