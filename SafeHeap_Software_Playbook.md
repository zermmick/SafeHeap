# SafeHeap — Software Track Playbook

**For:** Clash of Commits, VIT Chennai · 24-hour hackathon
**Scope:** software side (ingest → data → yard board → portal → PDF), team direction, hosting costs and the learning path
**Companions:** `SafeHeap_ClashOfCommits.pptx` / `.pdf`, `web/` (TypeScript UI), `server/` (Rust API), the handover docs.

---

## 1. What exists now

| File | What it is |
|---|---|
| `SafeHeap_ClashOfCommits.pptx` | Filled 8-slide deck on the supplied template |
| `SafeHeap_ClashOfCommits.pdf` | Same deck for sharing/printing |
| `web/` | TypeScript UI (React + Vite): yard monitor, exporter portal, method, printable certificate |
| `server/` | Rust API (Axum): batch read, ingest with dedupe, close/hash, static serving |
| `web/src/api.ts` | Typed client; the UI has no hard-coded readings |
| `web/README.md` · `server/README.md` | Run commands, endpoints, theme tokens, limits |
| `build_deck.py` | Regenerates the deck (edits text, keeps template design) |
| `render/` | Slide PNGs used for the visual check |

**Deck placeholders to fill before presenting:** real names/emails on slide 1, the repo link on slide 8, and the exact track name.

### Run the prototype

```bash
cd server && cargo run          # API on 127.0.0.1:8080
cd web && bun install && bun run dev   # UI on 127.0.0.1:5173
```

Single process: `cd web && bun run build`, then `cd server && cargo run` and open `http://127.0.0.1:8080`. Vite proxies `/api` in development.

---

## 2. How to direct the work

### 2.1 One contract, three tracks

Freeze the JSON payload in the first two hours. Everything else can move in parallel after that.

| Track | Owner | Builds | Does not touch |
|---|---|---|---|
| Data / cloud | Teammate 1 | Ingest, database, dedupe, sync, hash | UI styling |
| Yard UI + portal | Teammate 2 | Board, batch detail, PDF | Firmware, schema |
| Pitch / economics | Teammate 3 | Deck, ROI, judge answers | App code |
| Firmware + contract | Hardware lead | Device payload, gateway POST, IDs/sequence | UI |
| Assembly + demo | Teammate 4 | Props, tethers, totem, rehearsal | Schema changes |

### 2.2 24-hour cadence

| Time | Milestone | Rule |
|---|---|---|
| H+0–2 | Schema frozen, repo, mock generator | No UI before mock data |
| H+2–8 | Vertical slice: mock JSON → DB → G/Y/R board | One end-to-end path |
| H+8–14 | Portal: list, curve, PDF | Same data, no new backend |
| H+14–16 | Real gateway POST replaces mock | Keep a mock switch |
| H+16 | Integration checkpoint | Not integrated = cut |
| H+16–20 | Polish, empty/loading/error states | No new libraries after H+18 |
| H+20 | Feature freeze | Bug fixes and copy only |
| H+20–22 | Rehearse the 3-minute demo 3× | Time it |
| H+22–24 | Buffer, charge, export, submit | Submit early |

### 2.3 Priority ladder

**P0:** ingest endpoint (idempotent) · batch storage + seed data · zone board · PDF download.
**P1:** batch history · copra/peat toggle · roll-call count · hash verify.
**P2 (only after H+18):** auth/multi-org · realtime listeners · maps · CSV export.

If behind at H+16: cut P2, keep P0 plus the mode toggle.

### 2.4 Demo without hardware

Record one `batch.json` with 96 snapshots (24 h at 15-min intervals) for 30 nodes. Replay it: load batch → board green; load hour-14 snapshot → Zone C red; download PDF. 90 seconds, cannot fail on venue Wi-Fi. If the sphere works, show it in addition, not instead.

### 2.5 Prompts you can give me next

1. "Scaffold the repo: ingest API + Firestore/Supabase schema + mock generator."
2. "Connect `web/src/data.ts` to the ingest API and add loading/error states."
3. "Add auth and per-organisation scoping with security rules."
4. "Add the pre-press roll call and batch history views."
5. "Write the 3-minute demo script and the 8 toughest judge questions."
6. "Review slides 2 and 5 against the fact-check table."

---

## 3. Architecture and contract

```
[30 spheres] --ESP-NOW LR--> [ESP32 gateway]
                                  |-- offline --> [Yard board G/Y/R]
                                  |-- offline --> [microSD + hash chain]
                                  |-- online  --> [Ingest API] --> [DB]
                                                                   |
                                                             [React portal]
                                                                   |
                                                             [PDF record]
```

**The safety loop is local.** The cloud holds records; it does not hold up alerts. That is the answer to every connectivity question.

The prototype implements the middle slice in Rust: `GET /api/batches/:id` returns zones, curve and risk; `POST /api/ingest` validates and dedupes snapshots; `POST /api/batches/:id/close` hashes the record. Dedupe and closed hashes are in memory — the database is the next step, not a hidden dependency.

### 3.1 Payload (v1)

```json
{
  "schema_version": 1,
  "batch_id": "POLLACHI-2026-11-B04",
  "yard_id": "YARD-POLLACHI-03",
  "crop_mode": "MODE_COPRA",
  "node_id": "SH-NODE-14",
  "zone": "ZONE_B_BOTTOM",
  "seq": 1841,
  "timestamp_epoch": 1763971200,
  "firmware_version": "0.9.3",
  "calibration_id": "CAL-COPRA-2026-11-A",
  "sht4x_temp_c": 33.4,
  "sht4x_rh_pct": 81.2,
  "cap_pads_raw": [18, 64, 62, 19],
  "pads_contact": [false, true, true, false],
  "dielectric_est_er": 6.85,
  "emc_dry_basis_pct": 14.92,
  "emc_wet_basis_pct": 12.98,
  "risk_index": 0.71,
  "clock_hours_remaining": null,
  "status_color": "RED",
  "find_me_active": true,
  "battery_v": 3.24,
  "rssi_dbm": -71,
  "batch_sha256_chain": "8f3c…a91e",
  "hmac": "b7d1…"
}
```

Rules:

- `clock_hours_remaining` stays `null` until you have real *Aspergillus* kinetics. Do not ship a fake countdown.
- Dedupe key: `(batch_id, node_id, seq)`. Use a deterministic document ID or a unique constraint.
- `pads_contact` explains rejected faces and makes debugging honest.
- `calibration_id` lets you invalidate old readings when calibration changes.
- `hmac` is what makes the log tamper-evident; a plain SHA-256 chain from the same gateway is only internal consistency.

### 3.2 API

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/ingest` | Gateway pushes snapshots; device token; idempotent |
| GET | `/api/batches` | List batches for the org |
| GET | `/api/batches/:id` | Batch + readings (downsampled) |
| POST | `/api/batches/:id/close` | Freeze batch, compute certificate hash |
| GET | `/api/batches/:id/certificate` | Signed JSON or PDF |
| GET | `/health` | Liveness |

Response: `202 { accepted, duplicates, batch_id }`. Never silently drop a reject.

### 3.3 Data model

Firestore: `yards/{id}`, `batches/{id}`, `batches/{id}/snapshots/{ts}`, `devices/{node}`, `alerts/{id}`.
Postgres: `yards`, `batches`, `readings (batch_id,node_id,ts) PK`, `devices`, `alerts`. Index `readings(batch_id, ts desc)`.

Retention: raw 15-minute readings for 90 days; hourly aggregates for 3 years; certificate forever. This is the difference between ₹0 and a surprise bill.

### 3.4 Trust model

1. Gateway hashes each snapshot into a chain, writes to microSD.
2. Gateway signs the chain head with an HMAC key it holds.
3. Server verifies on ingest and stores the head.
4. PDF shows batch, devices, calibration, chain head, verify link, and a clear "process record, not a lab test" disclaimer.

That is **tamper-evident**. Tamper-*proof* needs a trusted clock and an external anchor (timestamp authority, public ledger, or customer-held key). The ESP32 has no reliable RTC: add a DS3231 or set time at gateway sync.

### 3.5 Security checklist

- Device token per gateway, rotated per batch.
- No client writes to `batches`/`readings`; gateway writes through the API.
- Scope every query by `org_id`; never trust a client-supplied `yard_id`.
- Rate-limit ingest; validate schema version, enums, array lengths, timestamp bounds.
- HMAC key never reaches the browser (PDF is generated client-side).
- Set a billing budget/spend cap before the demo.

### 3.6 Tests worth the time

Contract validation (30 min) · replay determinism (30) · dedupe (20) · dry/wet threshold + hysteresis (20) · PDF smoke (20) · offline board (15). Skip the full pyramid.

---

## 4. Professional hosting costs

Assumptions: 30 spheres/yard, one reading per 15 min = 2,880 readings/day; gateway **batches** to 96 snapshot writes/day; ~8 KB/snapshot; 90-day raw retention. ₹88 ≈ $1 for intuition.

### 4.1 Entry prices (checked Nov 2026)

| Provider | Entry price | Included | Best for |
|---|---|---|---|
| **Firebase Spark** | **$0** | Firestore 1 GiB, 20k writes/day, 50k reads/day, 10 GiB egress; Hosting 10 GB | Hackathon, first pilots |
| **Firebase Blaze** | usage-based, Spark quotas still free | ~$0.104/100k writes, ~$0.035/100k reads in Mumbai | Scale, same stack |
| **Cloudflare Workers Paid** | **$5/mo** | 10M requests, 30M CPU-ms; D1 5 GB + 25B reads/50M writes; R2 10 GB free | Cheapest serious production |
| **Supabase Pro** | **$25/mo** | 8 GB Postgres, 250 GB egress, 100 GB storage, 100k MAU, backups | Professional Postgres + auth |
| **Railway** | $5 Hobby / $20 Pro minimum | Usage-based CPU/RAM, Postgres templates | Fast Node deploys |
| **Render** | $0 Hobby, $7/service; $25 Pro | Fixed instances; Postgres from ~$19 | Always-on API |
| **Fly.io** | ~$2.19–4.26 small Machine | Pay-as-you-go; managed Postgres $38 | Low-latency single service |
| **DigitalOcean** | $5 droplet + ~$15 managed PG | Predictable VPS + DB | More control/ops |
| **AWS Lightsail** | $5–10 | VPS; add RDS/S3 | Existing AWS skills |

### 4.2 Cost by scale

| Scale | Writes/month | Storage/month | Firebase | Cloudflare | Supabase |
|---|---|---|---|---|---|
| 1 yard | 2.9k | 23 MB | **$0** | **$0** | **$0** |
| 10 yards | 28.8k | 230 MB | **$0** | **$5** | **$0–25** |
| 100 yards | 288k | 2.3 GB | **$0–2** | **$5** | **$25** |
| 1,000 yards | 2.88M | 23 GB | **~$8–15** | **~$18–25** | **~$27–35** |

Why Firebase stays cheap: 20k free writes/day supports ~208 yards at 96 writes/day. At 1,000 yards, 2.88M writes/month is only a few dollars; storage dominates.

**Batching is the cost decision.** If each of the 2,880 daily readings is its own write, 1,000 yards becomes ~86M writes/month — about 30× the cost.

### 4.3 Recommendation

| Stage | Stack | Monthly |
|---|---|---|
| Hackathon | Axum on a laptop + static UI | **₹0** |
| 1–3 yard pilot | Free static UI + Render free service (sleeps) or Fly small Machine | **₹0–400** |
| 10–100 paying yards | Rust API on Fly/Render + free Neon or Supabase Postgres | **₹650–2,500** |
| 1,000 yards | Two Rust instances + managed Postgres + monitoring | **₹4,000–8,000** |
| Enterprise | Managed Postgres with SLA + multi-region API | ₹50,000+ |

**Rust deployment changes the host choice.** Cloudflare Workers cannot run an Axum server directly; that needs `workers-rs`/WASM, a different code path. Keep the static UI on Cloudflare Pages (free), and run the Rust API as a container on Fly.io, Render or Railway. A small always-on API plus managed Postgres lands around $10–30/month; the serverless $5 Cloudflare figure applies to a TypeScript API, not this one.

**Judge line:** "The pilot runs at ₹0 on a laptop. Hosted, the Rust API plus Postgres costs about $10–30/month at 100 yards. Hardware and calibration are the real costs, not the cloud."

### 4.4 Hidden costs

Domain ₹800–1,200/yr · transactional email $0–20/mo · SMS/IVR if added later (₹0.15–0.60/SMS, ₹1–3/call) · backups · egress (Firebase after 10 GiB) · auth MAU beyond 50k · monitoring (free tiers exist) · WPC ETA per model · GST if selling.

### 4.5 Controls

Batch writes · downsample charts server-side · 90-day TTL + hourly aggregates · cache batch lists · budget alert $10 + spend cap · separate dev/prod projects.

---

## 5. Learning the software side from scratch

Honest estimate: **40–60 hours** to build this slice with guidance; **120–150 hours** to be a confident junior contributor. Six weeks at 10 h/week.

| Week | Learn | Build in the repo |
|---|---|---|
| 1 | HTML/CSS/JS, Git, terminal | Static 3×3 zone grid from JSON |
| 2 | React components/state/lists, TypeScript basics | Interactive board, mode toggle, legend |
| 3 | Rust ownership, structs, enums, `serde`, Axum routing/extractors | `/api/ingest` + `/api/batches` returning JSON |
| 4 | Auth, env vars, Postgres, container deploy | Deploy the UI static + Rust API; device token; one protected route |
| 5 | Charts, tables, PDF generation | Batch detail, drying curve, PDF |
| 6 | Tests, error/loading states, logging | Replay + dedupe tests, empty states, rehearsal |

**Resources, in order:** CS50x (first 4 lectures) · freeCodeCamp Responsive Web Design + JavaScript · The Odin Project Foundations · MDN · react.dev "Learn React" · TypeScript Handbook (first 3 chapters) · **The Rust Book (chapters 1–10)** · **Axum examples** · Tokio tutorial · SQLBolt · Learn Git Branching · Frontend Mentor (one challenge).

**If Rust is new, do this five-day pass first:** Book ch 1–4 (ownership, borrowing) → ch 5–8 (structs, enums, `Result`, collections) → write a JSON CLI with `serde` and unit tests → Axum hello-world, one route, one extractor → shared state, CORS, `cargo build --release`, deploy the binary. Do not start with async traits or macros.

**7-day crash plan:** styled grid (day 1) → React JSON grid (2) → Axum batch endpoint (3) → typed fetch in TypeScript (4) → ingest + dedupe (5) → static deploy + container deploy (6) → PDF + rehearsal (7).

**Avoid:** tutorial hell (rebuild without looking), framework shopping (one of each), premature ML (no labelled data), design perfection, and deploying only at the end.

**Role focus:** Teammate 1 — Rust handlers, `serde`, validation, idempotency, indexes, env vars, container deploy. Teammate 2 — React/TypeScript state, grid/flex, accessible status, charts, PDF, loading/error states. Teammate 3 — spreadsheets, unit economics, source checking, narrative; enough SQL to query batches.

Keep the boundary clean: the UI never computes a safety status. Thresholds, status and risk live in `server/src/data.rs`; TypeScript only renders what the API returns. That is what lets one test cover the rule that matters.

---

## 6. Fact-check: fix these before pitching

| Claim in the docs | Status | Say instead |
|---|---|---|
| TeleSense **US10690644B2**; Centaur **US10371682B2** | **Wrong numbers** | US10690644B2 is OPTIM plant diagnosis; US10371682B2 is Dräger gas monitoring. Cite **TeleSense US12013257B2 / US12069770B2**; **Centaur US10296863B2**. |
| Aflatoxin "within hours"; "5 hours until germination" | **Overstated** | FAO: aflatoxin within **10 days** at aw > 0.82. *A. flavus* grows 10–43 °C (optimum >30); toxin 15–37 °C. Use a risk index, not a countdown. |
| EU "5–10 ppb" | **Imprecise** | EU 2023/915: B1 **2 ppb** (sum 4) for oilseeds for direct consumption; **8 ppb** (sum 15) for sorting/processing. FDA: **20 ppb total**. |
| 433 MHz caps LoRa at "10 kHz bandwidth" | **Misread** | 2022 rules: 10 mW ERP, ≤10% duty, no bandwidth limit; >250 kHz gets 1 mW and −13 dBm/10 kHz density. 10 kHz is a power-density reference, not a channel cap. |
| "30 dB per 14 mm EWP" | **Imprecise** | Peden 2021 measured up to **30 dB** (instrument ceiling), valid to **14.3 mm**; at 30 dB the fitted EWP is ~11 mm. |
| εr 2.3 dry / 7.43 wet copra | **Unsourced** | Plausible design estimates, not measured. Say "expected"; calibrate at the actual excitation frequency. |
| LiFePO4 "stable well past 60 °C" | **Wrong at boundary** | Typical discharge limit **60 °C**, charge **0–45 °C**. A 60 °C kiln is at the limit. Isolate, derate, never charge >45 °C. |
| SHA-256 log = "tamper-proof" | **Too strong** | Use HMAC + trusted time + optional anchor; call it **tamper-evident**. |
| 10×10 m × 1–1.5 m = 6–10 t | **Geometry mismatch** | Copra bulk density ~400–420 kg/m³; 100 m² × 1.25 m ≈ **50 t**, not 6–10 t. Reconcile the layer depth or the batch mass. |
| 28–30 spheres at 1.5–2.0 m on 100 m² | **Count mismatch** | 2 m spacing = 25/layer; two layers = 50. At 1.5 m, 49/layer. 30 implies ~2.6 m. Define coverage per sphere. |
| Coco peat "15–18% Goldilocks" | **Upper edge** | Export specs commonly say **<15%** or **<18–20%**. RHP is certification, not a moisture number. Call 15–18% an operating band. |
| 15–20% post-harvest loss | **Unverified** | Keep as a sourced assumption, or use the conservative 2% case. |
| ₹1,200/ball BOM | **Optimistic at pilot volume** | Small-volume build plausibly ₹1,500–2,500. Get three quotes; present ₹1,200 as a scale target. |
| 6 batches/yr → payback "~4 months" | **Arithmetic drift** | ₹39.5k ÷ ₹14.4k = **2.74 batches**; at 6/year that is **~5.5 months**. Say "under 3 batches". |
| MSP ₹12,027/qtl (2026) | **Verified** | PIB, 12 Dec 2025: milling ₹12,027; ball ₹12,500. |
| Firebase Spark quotas | **Verified** | 20k writes/day, 50k reads/day, 1 GiB, 10 GiB/month egress. |

**Two claims that hold:** 12% wb = 13.64% db (correct), and ≤12% wb for sun/hot-air-dried copra (FAO/Philippine guidance). Both should stay.

---

## 7. Judge questions (software)

**"How do you prove the data wasn't edited?"**
"We don't claim tamper-proof. The gateway hashes each snapshot into a chain and signs the head with an HMAC key it holds; the server verifies it on ingest. The PDF shows the chain head and a verification link. A trusted timestamp and external anchor are Phase 2."

**"What happens when the internet is down?"**
"The safety loop never uses it. The gateway drives the board over its own Wi-Fi AP and logs to microSD. Alerts still work; only the remote dashboard is delayed."

**"Why not AWS IoT Core?"**
"At 30 devices per yard it is more setup and cost than the problem needs. One authenticated POST per snapshot batch. The pilot API is Axum on a laptop; hosted it is one small container on Fly or Render for about $7/month plus Postgres. Batching keeps it at 96 writes per yard per day."

**"Why Rust for this?"**
"The ingest path is small, long-running and validation-heavy, which suits Rust: one static binary, predictable memory, no runtime to patch on a small host. TypeScript stays where it earns its place — the UI. The trade-off is compile time and a smaller hiring pool; the service is deliberately small enough that one person can own it."

**"How does it scale to 10,000 devices?"**
"Batching, not more servers. 2,880 readings/day becomes 96 writes/yard/day. 1,000 yards = 2.9M writes/month, a few dollars. Add 90-day retention, hourly aggregates and server-side downsampling."

**"What is genuinely new on the software side?"**
"The contract between edge physics and the record: raw pad counts, contact flags, calibration ID and a hash chain travel with the batch, so it can be replayed and audited. The floor UI is a traffic light, not a chart. One pipeline runs both crops."

---

## 8. Sources

- PIB, MSP for copra 2026 — https://www.pib.gov.in/PressReleasePage.aspx?PRID=2202999
- FAO, HACCP manual for mycotoxins — https://openknowledge.fao.org/server/api/core/bitstreams/41d1136f-fa10-43f6-b4bc-22c7e3cf798d/content
- FAO, copra cake and meal (≤12% wb) — https://www.fao.org/4/y1390e/y1390e0l.htm
- Philippine BAFS, copra quality bulletin — https://bafs.da.gov.ph/wp-content/uploads/2025/04/TB-Copra_final.pdf
- Diamante 1995, copra isotherms — https://atr.vsu.edu.ph/article/view/576
- Peden et al. 2021, 2.4 GHz water content — https://www.scirp.net/pdf/jemaa_2021082714333646.pdf
- EU 2023/915 Annex I — https://eur-lex.europa.eu/eli/reg/2023/915/2026-08-19
- FDA CPG 555.400 — https://www.fda.gov/media/149666/download
- TeleSense US12013257B2 — https://patents.google.com/patent/US12013257B2/en
- Centaur US10296863B2 — https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/10296863
- WPC 865–868 MHz GSR 853(E) — https://thc.nic.in/Central%20Governmental%20Rules/use%20of%20low%20power%20Equipment%20in%20the%20frequency%20band%20865%20to%20868%20MHz%20for%20Short%20Range%20Devices%20Exemption%20from%20Licence%20Rules,2021.pdf
- WPC 433 MHz rules 2022 — https://eservices.dot.gov.in/sites/default/files/circular-notifications/the-use-of-low-power-radio-frequency-devices-in-the-frequency-band-433.05-to-434.79-mhz-exemption-from-license-rules-2022.pdf
- Espressif ESP-NOW docs — https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/network/esp_now.html
- Firebase pricing / quotas — https://firebase.google.com/pricing · https://firebase.google.com/docs/firestore/quotas
- Cloudflare Workers/D1/R2 — https://developers.cloudflare.com/workers/platform/pricing · https://developers.cloudflare.com/d1/platform/pricing
- Supabase pricing — https://supabase.com/pricing
- Railway — https://railway.com/pricing · Render — https://render.com/pricing · Fly.io — https://fly.io/pricing
- TI LiFePO4 note — https://www.ti.com/lit/pdf/sluaar1
- Copra bulk density/stowage — https://www.cargohandbook.com/Copra
- The Rust Book — https://doc.rust-lang.org/book/
- Axum examples — https://github.com/tokio-rs/axum/tree/main/examples
- Tokio tutorial — https://tokio.rs/tokio/tutorial
- Rust containers on Fly/Render — https://fly.io/docs/languages-and-frameworks/ · https://render.com/docs/docker

*Prices and quotas checked November 2026; re-check before committing to a paid plan.*
