<div align="center">

<img src="docs/assets/yard.png" alt="SafeHeap live yard: a 3D lattice of sensor spheres with three positions marked prototype-critical, next to the batch risk index and a registered sphere reporting 17.4% moisture" width="100%">

# SafeHeap

**Moisture-aware storage for copra heaps.**
Spheres read the inside of the pile, the yard hub makes the risk call, and the
same verdict reaches the worker, the miller and the buyer — with a signed record
the buyer can verify offline.

[**Live demo**](https://safeheap.onrender.com) · [Architecture](ARCHITECTURE.md) · [Deployment](DEPLOYMENT.md) · [API](server/README.md) · [Firmware](firmware/README.md)

[![Tests](https://github.com/zermmick/SafeHeap/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/zermmick/SafeHeap/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-1F4D3A)](LICENSE)
[![Rust 1.85+](https://img.shields.io/badge/Rust-1.85%2B-B4552D?logo=rust&logoColor=white)](server/Cargo.toml)
[![React 19](https://img.shields.io/badge/React-19-1F4D3A?logo=react&logoColor=white)](web/package.json)
[![MongoDB Atlas](https://img.shields.io/badge/MongoDB-Atlas-2C7454?logo=mongodb&logoColor=white)](DEPLOYMENT.md)
[![ESP32-C3](https://img.shields.io/badge/hardware-ESP32--C3-B4552D?logo=espressif&logoColor=white)](firmware/README.md)

</div>

> **Prototype, not a certification.** Thresholds are published operating bands,
> not a validated microbial forecast, and nothing here is a safety interlock.
> [Honest limits ↓](#honest-limits)

---

## The problem

Copra and other dried commodities reabsorb moisture in storage. Once free water
and temperature line up, *Aspergillus flavus* can germinate and produce
aflatoxin — a contaminant that survives most downstream processing and can
destroy the export value of a whole lot.

The failure is invisible from outside the heap. A wet pocket forms in the middle,
the surface looks fine, and the problem is discovered by the buyer rather than
the farmer. SafeHeap exists to make the inside of the heap legible: **which
pocket is wet, whether the batch is inside its drying band, which sphere has gone
quiet, and what the record said when the batch closed.**

## What it does

- 📍 **Turns a pile into a map.** Twenty-seven planned positions on a 3 × 3 × 3
  lattice at three depths (12, 35, 75 cm), drawn as a 3D heap you can orbit and
  tap. A position with no data stays empty — it is never coloured "safe".
- 🌡️ **Reports what the spheres measured.** Moisture (wet basis), temperature,
  air humidity, battery, RSSI, contact pads and the hub's own edge risk verdict,
  with the calibration ID and calculation version attached to every derived value.
- 🧠 **Decides at the edge.** The hub owns the local alarm and the totem. The
  internet is not in the safety loop; readings queue while offline and sync later.
- 🧾 **Produces a record a buyer can check.** Closing a batch hashes its readings
  (SHA-256) and signs the record with ECDSA P-256, so verification needs a public
  key, not a shared secret.
- 🔐 **Keeps tenants apart.** Customer batches, spheres, gateways and readings are
  owned server-side; a request header can only *select* among a signed-in
  identity's memberships.

## Registered sphere → reading on screen

The flow this repo is built around: register hardware, watch it report, and see
the same values in the batch record.

<img src="docs/assets/record.png" alt="SafeHeap record view: mean and wettest reported moisture, drying curve against the 12% action line, and a batch record with a SHA-256 readings digest and an ECDSA P-256 signature" width="100%">

```bash
# 1. create a batch (signed-out demo workspace)
curl -X POST http://127.0.0.1:8080/api/customer/batches \
  -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8080' \
  -d '{"batchId":"DEMO-01","customer":"Co-op","heap":"North heap","yard":"Yard 03",
       "cropMode":"copra","weightKg":6000,"plannedSpheres":27}'

# 2. register a sphere under it
curl -X POST http://127.0.0.1:8080/api/customer/batches/DEMO-01/spheres \
  -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8080' \
  -d '{"hardwareId":"SH-77","label":"Sphere 77"}'

# 3. send one packet from a hub or the bench bridge
curl -X POST http://127.0.0.1:8080/api/heap/telemetry \
  -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8080' \
  -d '{"node_id":"SH-77","seq":13,"temp_c":31.2,"rh_pct":82.1,
       "moisture_wb":17.4,"active_pads":1,"hub_rssi":-46,"risk_level":"CRITICAL"}'
```

Customer uploads on `/api/ingest` accept only hardware registered to that
customer, and the bench route above links a packet to registered spheres
**inside the open workspace tenant** — so an unauthenticated bench route can
never write into another customer's batch.

## Feature status

| Area | What works | Status |
|---|---|---|
| Ingest | v1 + v2 payloads, dedupe on batch · device · boot · sequence | ✅ |
| Yard view | 27-position 3D lattice, depth layers, risk bands, recovery counts | ✅ |
| Live hardware | USB serial bridge, per-sphere latest packet, totem, neighbour bonds | ✅ |
| Mesh | Anchor-free positioning from link loss, Tikhonov wet-pocket solve | ✅ |
| Records | Batch close, SHA-256 readings digest, ECDSA P-256 signature, CSV export | ✅ |
| Customers | Batches, sphere registration, recovery, tenant-scoped auth, OIDC | ✅ |
| Hubs | Operator-enrolled credentials (hashed), heartbeat, online window | ✅ |
| Firmware | ESP-NOW sphere + hub sketches, Wi-Fi ball sketch | 🚧 reference only |
| Offline | microSD store-and-forward queue, hash-chained offline log | 🚧 designed |
| Field validation | Pad calibration, ESP-NOW range, surveyed coordinates | 🚧 not done |

## How it works

```mermaid
flowchart TD
  S["Sensor spheres · ESP32-C3"]
  H["Yard hub · edge risk + totem"]
  API["Rust API · ingest · dedupe · tenancy"]
  DB[("MongoDB Atlas")]
  W["Dashboard · React + Three.js"]

  S <-->|"ESP-NOW"| H
  H <-->|"HTTPS + per-hub token"| API
  API <--> DB
  API -->|"JSON"| W

  style S fill:#F5F0E4,stroke:#B4552D
  style H fill:#F5F0E4,stroke:#B4552D
  style API fill:#F5F0E4,stroke:#1F4D3A
  style W fill:#F5F0E4,stroke:#1F4D3A
```

- One Rust service serves both the built website and `/api`, so the browser never
  talks to Atlas and there is no CORS layer to misconfigure.
- Distance comes from a log-distance model (`-40 dBm` at 1 m, exponent 2.6,
  clamped 0.4–4.5 m). It places a sphere on the floor; it never feeds the
  moisture or risk decision.
- Wet pockets are solved on the lattice with a Tikhonov-regularised least-squares
  fit, so one noisy sphere does not invent a pocket.
- A sphere silent for 10 s is drawn with a grey dashed ring and stops driving the
  totem. Silence is never treated as recovery.

## Quick start

Requires Rust 1.85+ (edition 2024) and Bun. MongoDB is optional — with no
`MONGODB_URI` the API keeps a local JSON snapshot and the demo runs with no
database.

```bash
git clone https://github.com/zermmick/SafeHeap.git
cd SafeHeap

# terminal 1 — API on 127.0.0.1:8080, demo data included
cd server
cp ../.env.example .env       # PowerShell: Copy-Item ..\.env.example .env
cargo run

# terminal 2 — dashboard on 127.0.0.1:5173
cd web
bun install
bun run dev
```

Vite proxies `/api` to the API, so there is no API URL to configure. To run a
single production process instead:

```bash
cd web && bun run build
cd ../server && cargo run     # http://127.0.0.1:8080
```

## What to click in the demo

1. The yard opens on a seeded fixture: one position on watch, three reported.
2. **Preview Red Alert** → the prototype-critical positions turn red and the
   banner names them.
3. **Coco peat** → the bands move to 15–18 % and the curve follows.
4. **Record** → export the readings CSV, then open the process record.
5. **Register hardware** → create a batch, register a sphere, watch it report.

Without a board: `node tools/hub-simulator.mjs` fakes an enrolled hub heartbeat,
and `python tools/hub-bridge.py --port COM5 --base-url http://127.0.0.1:8080`
forwards real packets from a bench hub over USB.

## Connecting hardware

A hub authenticates with a per-hub credential enrolled by an operator, and never
sends a tenant ID — the server derives ownership from the credential.

```http
POST /api/gateway/heartbeat
x-safeheap-gateway-token: sh_...
{"hubId": "FARM-A-HUB-01", "firmwareVersion": "1.4.2", "queueDepth": 12}
```

The full contract — every field, every status code, and what firmware must not
send — is [`docs/hub-http-contract.md`](docs/hub-http-contract.md). Wiring tables
and the failures you will actually hit are in [`firmware/README.md`](firmware/README.md).
The fastest path to a real board on the site is the Wi-Fi ball sketch: one ESP32,
one SHT30 or DHT22, one `config.h`.

## API at a glance

36 routes, documented individually in [`server/README.md`](server/README.md).

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | Storage backend, environment, demo-route state |
| `GET` | `/api/batches/{id}` | Heap state, 27 positions, mesh geometry, risk bands |
| `GET` | `/api/batches/{id}/readings` | Stored readings per sphere + SHA-256 digest |
| `POST` | `/api/ingest` | Hub upload, idempotent, v1 and v2 schemas |
| `POST` | `/api/heap/telemetry` | Live bench packets from the serial bridge |
| `GET` | `/api/heap/live` | Newest packet per sphere, totem, neighbour bonds |
| `POST` | `/api/customer/batches` | Create a tenant-owned batch (session + CSRF) |
| `POST` | `/api/admin/gateways` | Operator-enroll a hub; credential returned once |

## Repository tour

| Path | What it is |
|---|---|
| `server/` | Rust/Axum API — ingest, batches, auth, tenant scoping, mesh solve, signing |
| `web/` | React + TypeScript + Vite + Three.js dashboard |
| `firmware/` | Reference ESP-NOW hub and sphere sketches, plus a Wi-Fi ball sketch |
| `tools/` | USB serial bridge, hub simulator, demo seeding |
| `shared/` | Threshold bands and a sample ingest payload used by both sides |
| `docs/` | Hub HTTP contract and README screenshots |
| `ARCHITECTURE.md` | Intended end-to-end system and where the code falls short |
| `DEPLOYMENT.md` | Atlas + Render + Vercel setup and production rules |

## Security

Small codebase, real trust boundaries:

- **Nothing secret reaches the browser.** The Mongo URI, admin token, shared
  ingest token and hub credentials live only on the server. `.env` is ignored;
  `.env.example` has placeholders.
- **Sessions.** OIDC Authorization Code + PKCE with one-time `state` and `nonce`,
  opaque session tokens stored as SHA-256 hashes, `HttpOnly` + `SameSite=Lax`
  cookies, and a separate CSRF token checked with a strict `Origin`.
- **Tenancy.** Ownership is resolved server-side on every read and write; a
  header can only select among the identity's active memberships.
- **Hubs.** Credentials are SHA-256 hashed at rest, bound to one tenant and hub
  ID, and revocation takes effect on the next request.
- **Fail closed.** Production refuses to start without MongoDB and its required
  secrets, and unauthenticated demo routes are unmounted unless enabled.

The hosted demo deliberately enables those demo routes so judges can drive the
simulation. Read [`SECURITY.md`](SECURITY.md) before treating any deployment as
production.

## Tests and CI

```bash
cd server && cargo fmt --check && cargo test --locked   # 125 tests
cd web && bun run build                                # tsc --noEmit + vite build
```

GitHub Actions runs both jobs on every push, with a real `mongod` service so the
Mongo store cases execute instead of skipping. A separate keepalive workflow
pings the free Render service so the demo stays awake during judging.

## Honest limits

- The 27-position layout and the drying curve are prototype data. The reference
  brief says 30; the code says 27. It is unresolved and documented in
  [`ARCHITECTURE.md`](ARCHITECTURE.md).
- No time-to-microbial-danger estimate is shown; the API rejects that field
  rather than inventing one.
- Moisture needs the copper pads plus a per-material calibration. The Wi-Fi ball
  sketch measures air temperature and humidity only, and says so on screen.
- ESP-NOW range, the microSD queue and the hash-chained offline log are designed
  but not field-tested.
- Deployment and "still to recover" counts are not implemented; a quiet sphere is
  never counted as recovered.
- Depth fusion and SMACOF-style MDS are not implemented; positioning is the
  log-distance estimate from link loss.

## Documentation

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — target system, responsibilities, contracts
- [`DEPLOYMENT.md`](DEPLOYMENT.md) — Atlas, Render, Vercel, production rules
- [`server/README.md`](server/README.md) — every route, env var and auth rule
- [`web/README.md`](web/README.md) — UI views and the design system
- [`firmware/README.md`](firmware/README.md) — boards, wiring, flashing
- [`docs/hub-http-contract.md`](docs/hub-http-contract.md) — the firmware contract

## License

[MIT](LICENSE)
