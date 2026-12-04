# SafeHeap prototype

TypeScript UI (React + Vite + Three.js) with a Rust API (Axum). The UI holds no sensor readings: every zone, curve point, sphere signal and recovery count comes from the API.

```
Browser ──same origin──▶ Rust/Axum API ──private connection string──▶ MongoDB Atlas
                           └── serves this built website
```

## Run

Two terminals:

```bash
# terminal 1 — API on 127.0.0.1:8080
cd server
cargo run

# terminal 2 — UI on 127.0.0.1:5173
cd web
bun install
bun run dev
```

Vite proxies `/api` to `127.0.0.1:8080` (see `vite.config.ts`).

Single process, production build:

```bash
cd web && bun run build
cd ../server && cargo run
# http://127.0.0.1:8080
```

Axum serves `web/dist` when it exists, and falls back to `index.html` for client routes.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Service and version |
| GET | `/api/batches/:id?mode=copra\|peat&wet=true\|false` | Batch, zones, curve, risk |
| POST | `/api/ingest` | Batched snapshots, deduped by `(batch, node, seq)` |
| POST | `/api/batches/:id/close` | SHA-256 of the submitted readings |

```bash
curl "http://127.0.0.1:8080/api/batches/POLLACHI-2026-11-B04?mode=copra&wet=true"

curl -X POST http://127.0.0.1:8080/api/ingest \
  -H 'content-type: application/json' \
  -d '{"schemaVersion":1,"batchId":"POLLACHI-2026-11-B04","snapshots":[{"nodeId":"SH-NODE-14","seq":1841}]}'
```

The Rust source is split into `server/src/main.rs` (routes, state, static serving) and `server/src/data.rs` (deterministic batch and threshold logic). `cargo test` covers the wet-pocket rule, the drying curve and the coco-peat band.

## Views

| View | What it demonstrates |
|---|---|
| **Yard monitor** | 3D heap of 27 planned slots with G/Y/R + words, risk index, selected-sphere detail, gateway status |
| **Exporter portal** | KPIs, SVG drying curve with action line, batch metadata, hash chain, readings table |
| **How it works** | sensing → edge decision → record, architecture strip, scope and non-claims |
| **Certificate** | printable A4 process record with per-zone table, chain head and disclaimer |

Demo beats:

1. Yard is on curve, one zone on watch.
2. Press **Simulate wet pocket** → C2 turns red, risk jumps to 78, banner names the zone.
3. Toggle **Coco peat** → thresholds move to 15–18% and the server returns the peat batch.
4. **Exporter portal → Download PDF → Print / save as PDF**.
5. Stop the API and reload → the UI shows the API-offline panel instead of stale numbers.

## Theme — "Laterite"

Warm laterite soil, paddy green and kraft paper. It reads as agricultural and field-ready rather than a generic blue SaaS dashboard, while keeping signal colours unambiguous.

| Token | Hex | Use |
|---|---|---|
| `--paper` | `#F5F0E4` | page background |
| `--card` | `#FFFDF7` | panels |
| `--ink` | `#17241D` | text |
| `--forest` | `#1F4D3A` | primary actions, stable state |
| `--clay` | `#B4552D` | accent, selected states, curve |
| `--green` | `#2C7454` | stable |
| `--amber` | `#B9851D` | watch |
| `--red` | `#AD3B2C` | act now |
| `--line` | `#E0D6C3` | borders |

Type: **Fraunces** (display, warm editorial serif) + **Inter** (UI). Status is always colour **and** a word, never colour alone.

## Deploy

For a Vercel frontend with a separately hosted Rust API, `web/vercel.json`
proxies `/api/*` to `https://safeheap.onrender.com`. Change that destination if
Render gives the API a different URL. This same-origin proxy means no browser
CORS setting is needed. Keep the Atlas URI only on the API host. The app also
supports direct API calls using `VITE_API_BASE_URL` plus an exact
`SAFEHEAP_ALLOWED_ORIGINS` entry, if you choose not to use Vercel's rewrite.
The root `Dockerfile` and `render.yaml` can also host the website and API
together on Render. Follow [DEPLOYMENT.md](../DEPLOYMENT.md) for the setup steps.

The website can also be hosted on Vercel while the Rust API stays on Render.
Import the repository with **Root Directory** set to `web`; `web/vercel.json`
runs `bun run build` and rewrites `/api/*` to the Render URL, so the browser
still calls same-origin `/api` paths. Change the rewrite destination if the
Render service has a different hostname. Atlas credentials belong only in
Render's environment, never in this folder.

## Honest limits

- Atlas persistence is implemented for readings, the active heap state, and
  certificate hashes. Local development can still use a JSON snapshot.
- The batch and the drying curve are prototype data. The website does not yet
  calculate a validated time-to-microbial-danger estimate.
- Customer routes use OIDC login plus an operator-provisioned membership, and
  hub uploads use per-hub enrolled credentials. There is no public signup, no
  role model beyond an active membership, and the hosted demo enables
  unauthenticated demo routes on purpose; see `SECURITY.md`.
- Dielectric/EMC values are illustrative, not calibrated. The certificate is a
  mocked process record, not a laboratory aflatoxin test.
