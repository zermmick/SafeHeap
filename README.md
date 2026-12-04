# SafeHeap

**Moisture-aware storage for copra heaps.** Sensor spheres report from inside the
heap, the yard hub makes the risk decision, and the same verdict reaches the
worker's screen, the miller's dashboard, and a signed batch record the exporter
can verify later.

**Live demo:** <https://safeheap.onrender.com> — the free host sleeps when idle,
so the first load can take about a minute.

> SafeHeap is a prototype. Thresholds are published operating bands, not a
> validated microbial forecast, and it is not a safety interlock. See
> [Honest limits](#honest-limits).

## The problem

Copra and other dried commodities reabsorb moisture in storage. Once free
moisture and temperature line up, *Aspergillus flavus* can germinate and produce
aflatoxin — a contaminant that survives most downstream processing and destroys
the export value of an entire lot. The failure is invisible from outside the
heap and is usually discovered by the buyer, not the farmer.

SafeHeap makes the inside of the heap legible: which pocket is wet, whether the
batch is inside its drying band, which sphere is missing, and what the record
said at the moment the batch closed.

## What works today

| Capability | Status |
|---|---|
| Live telemetry ingest with dedupe by batch, device, boot ID and sequence | Working |
| 27-sphere 3D heap map with risk bands (6–7 % target, 12 % danger for copra) | Working |
| Anchor-free mesh positioning from link loss, plus a Tikhonov wet-pocket solve | Working |
| USB serial bridge from a bench hub to the dashboard, with totem commands back | Working |
| Customer batches, sphere registration, recovery, tenant-scoped authorization | Working |
| OIDC sign-in, opaque hashed sessions, CSRF-checked mutations | Working |
| ECDSA P-256 signed process record with an offline-verifiable public key | Working |
| ESP-NOW sphere and hub firmware, field validation | Reference sketches only |

## Architecture

```mermaid
flowchart LR
  S["Sensor spheres<br/>ESP32-C3 · SHT4x + pads"] <-->|"ESP-NOW"| H["Yard hub<br/>risk decision · local alarm"]
  H <-->|"HTTPS · per-hub credential"| API["Rust / Axum API"]
  API <--> DB[("MongoDB Atlas")]
  API -->|"same-origin JSON"| WEB["React · TypeScript · Three.js"]
  B["Bench hub"] -->|"USB serial"| BR["hub-bridge.py"] --> API
```

- The internet is **not** in the local safety loop. The hub owns the alarm; the
  cloud stores, serves, and reports it.
- The browser never sees a database credential. One service serves both the
  built website and `/api`.
- Every reading keeps its source: raw pads, calibration ID, calculation version,
  and the hub's own risk verdict.

## Repository layout

| Path | What it is |
|---|---|
| `server/` | Rust/Axum API: ingest, batches, auth, tenant scoping, mesh solve, signing |
| `web/` | React + TypeScript + Vite + Three.js dashboard |
| `firmware/` | Reference ESP-NOW hub and sphere sketches, plus a Wi-Fi ball sketch |
| `tools/` | USB serial bridge, hub simulator, demo seeding |
| `shared/` | Threshold bands and a sample ingest payload used by both sides |
| `docs/` | The hub HTTP contract that firmware is written against |
| `ARCHITECTURE.md` | Intended end-to-end system and where the code falls short |
| `DEPLOYMENT.md` | Atlas + Render + Vercel setup, fail-closed production rules |

## Run it locally

Prerequisites: Rust 1.85+ (edition 2024), Bun, and optionally a MongoDB
connection string. With no `MONGODB_URI` the API keeps a local JSON snapshot, so
the demo runs with no database.

```bash
# terminal 1 — API on 127.0.0.1:8080, demo data included
cd server
cp ../.env.example .env      # PowerShell: Copy-Item ..\.env.example .env
cargo run

# terminal 2 — dashboard on 127.0.0.1:5173
cd web
bun install
bun run dev
```

Vite proxies `/api` to the API, so there is no CORS setup. To run a single
production process instead, `cd web && bun run build` then `cd ../server && cargo
run` serves the built site at <http://127.0.0.1:8080>.

### Try the demo without hardware

- The yard opens on a seeded demo batch: one zone on watch, live 3D heap, drying
  curve, recovery counts.
- **Simulate wet pocket** raises one position to `CRITICAL` and the banner names
  it; **Coco peat** moves the bands to 15–18 %.
- **Close batch** hashes the process record; the Record view exports it.
- `node tools/hub-simulator.mjs` fakes an enrolled hub heartbeat so the hardware
  card is not empty.
- `python tools/hub-bridge.py --port COM5 --base-url http://127.0.0.1:8080`
  forwards real packets from a bench hub over USB. Reads ESP-NOW output from the
  hub and writes `PING:<id>` / totem colour commands back.

## Connecting hardware

The hub talks to the API over HTTPS with a per-hub credential enrolled by an
operator, and never sends a tenant ID — the server derives ownership from the
credential. The full contract, including status codes and the fields firmware
may not send, is in [`docs/hub-http-contract.md`](docs/hub-http-contract.md).

```http
POST /api/gateway/heartbeat
x-safeheap-gateway-token: sh_...
{"hubId": "FARM-A-HUB-01", "firmwareVersion": "1.4.2", "queueDepth": 12}
```

`firmware/README.md` has wiring tables, library versions, and the failure modes
you will actually hit. The quickest path to seeing a real board on the site is
the Wi-Fi ball sketch: one ESP32, one SHT30 or DHT22, one `config.h`.

## API surface

36 routes, documented route by route in [`server/README.md`](server/README.md).
The ones that matter for a demo:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | Storage backend, environment, demo-route state |
| `GET` | `/api/batches/{id}` | Heap state, 27 positions, mesh geometry, risk bands |
| `GET` | `/api/batches/{id}/readings` | Stored readings per sphere + a SHA-256 digest |
| `POST` | `/api/ingest` | Hub upload, idempotent, v1 and v2 schemas |
| `POST` | `/api/heap/telemetry` | Live bench packets from the USB bridge |
| `GET` | `/api/heap/live` | Newest packet per sphere, totem colour, neighbour bonds |
| `POST` | `/api/customer/batches` | Create a tenant-owned batch (session + CSRF) |
| `POST` | `/api/admin/gateways` | Operator-enroll a hub, credential returned once |

## Security posture

SafeHeap is small, but the trust boundaries are real ones:

- Credentials never reach the browser. Mongo URI, admin token, shared ingest
  token, and hub credentials are server-side only; `.env` is git-ignored and
  `.env.example` holds placeholders only.
- OIDC Authorization Code + PKCE, one-time `state` and `nonce`, opaque session
  tokens stored as SHA-256 hashes, `HttpOnly` + `SameSite=Lax` cookies, and a
  separate CSRF token checked together with a strict `Origin`.
- Tenant isolation is enforced server-side on every customer read and write; a
  header can only *select* among the identity's active memberships.
- Hub credentials are hashed at rest, revocable immediately, and bound to one
  tenant and hub ID.
- Production fails closed: missing Mongo or required secrets stop startup, and
  unauthenticated demo routes are unmounted unless deliberately enabled.
- `SECURITY.md` documents the deliberate demo-mode exceptions.

## Tests and CI

```bash
cd server && cargo fmt --check && cargo test --locked   # 125 tests
cd web && bun run build                                 # tsc --noEmit + vite build
```

GitHub Actions runs both jobs, with a real `mongod` service so the Mongo store
cases execute instead of skipping, plus a keepalive workflow that pings the free
Render service during a demo day.

## Honest limits

- The 27-position layout and the drying curve are prototype data. The reference
  brief says 30; the code says 27. That is unresolved and documented in
  `ARCHITECTURE.md`.
- No validated time-to-microbial-danger estimate is displayed; the API rejects
  that field rather than inventing one.
- Moisture requires the copper pads plus a per-material calibration. The Wi-Fi
  ball sketch measures air temperature and humidity only and says so on screen.
- ESP-NOW range, the microSD store-and-forward queue, and the hash-chained
  offline log are designed but not field-tested.
- Deployment and "still to recover" counts are not implemented; a sphere going
  quiet is never treated as recovered.
- Depth fusion and SMACOF-style MDS are not implemented; positioning uses the
  log-distance estimate from link loss.

## Documentation

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — target system, responsibilities, contracts
- [`DEPLOYMENT.md`](DEPLOYMENT.md) — Atlas, Render, Vercel, production rules
- [`server/README.md`](server/README.md) — every route, env var, and auth rule
- [`web/README.md`](web/README.md) — UI views and the design system
- [`firmware/README.md`](firmware/README.md) — boards, wiring, flashing
- [`docs/hub-http-contract.md`](docs/hub-http-contract.md) — firmware contract

## License

MIT — see [`LICENSE`](LICENSE).
