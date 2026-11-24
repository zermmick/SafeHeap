# SafeHeap cloud setup

## What runs where

- The React + TypeScript website is built into the Docker image.
- One Rust/Axum service serves the website and its `/api` routes from the same
  address.
- The Rust service connects privately to MongoDB Atlas. The browser never sees
  `MONGODB_URI` or talks directly to the database.
- Atlas stores the active heap snapshot, telemetry history, and closed-batch
  hashes. The API can use local JSON while developing without Atlas.

The current setup is a prototype: sphere layout and drying curve are sample
data, and it does not yet estimate validated time to microbial danger.

Before connecting a physical ESP32 hub, add a long random
`SAFEHEAP_INGEST_TOKEN` secret to the Render service environment. The hub must
send it in the `x-safeheap-token` header when posting `/api/ingest`. If it is
unset, the ingest route accepts unauthenticated uploads.

Note that Vercel can only host the static website build. The Rust API and its
Atlas connection must run somewhere that executes a server process, such as
Render; see [section 4](#4-optional-host-the-website-on-vercel).

## 1. Create the Atlas database

1. Create a MongoDB Atlas project and cluster.
2. Create an application database user with `readWrite` access to the database
   named `safeheap`.
3. In the Atlas project, open **Network Access** and add the outbound IP ranges
   for the app host. For Render, find these on the service's **Connect →
   Outbound** panel after creating the service. Add the listed CIDR ranges to
   Atlas; do not use `0.0.0.0/0` for a normal deployment.
4. Copy the Atlas connection string. Replace its username/password placeholders
   and URL-encode reserved password characters if needed. Keep this value
   private.

## 2. Put the project in GitHub

Render (and Vercel) deploy from a GitHub repository. This workspace currently
has no Git repository or remote. Create a private repository for the app and
push the source files, including `Dockerfile`, `render.yaml` and
`web/vercel.json`. Do not commit `.env`, Atlas credentials, generated build
folders, or `SafeHeap.zip`.

## 3. Create the hosted app

1. In Render, choose **New → Blueprint** and connect the repository.
2. Render reads the root `render.yaml`, builds the website and API with the
   `Dockerfile`, and creates the web service.
3. Set the `MONGODB_URI` secret for the service to the Atlas connection string.
   Keep `MONGODB_DATABASE=safeheap` and
   `SAFEHEAP_REQUIRE_MONGODB=true`.
4. Deploy. The startup check connects to Atlas and pings the database; if the
   URI or Atlas network access is wrong, the service will not report healthy.

The Blueprint uses Render's free plan for a demo. A free service may sleep
after 15 minutes without requests, take about a minute to wake, and lose local
files on restart. Atlas remains the durable copy. Choose a paid always-on plan
if the dashboard needs to respond without a cold start.

### Keep the free service awake

`.github/workflows/keepalive.yml` pings `/api/health` every 10 minutes from
GitHub Actions, which keeps a free Render service from sleeping during a demo
day at no cost. It needs one repository variable: **Settings → Secrets and
variables → Actions → Variables → New repository variable**, name
`SAFEHEAP_API_URL`, value the service origin such as
`https://safeheap.onrender.com` (no trailing `/api`). Run it once by hand from
the Actions tab to confirm it reports the health payload.

The ping is best effort: GitHub can delay scheduled runs under load, scheduled
workflows stop after 60 days without repository activity, and a free service is
capped at 750 instance hours a month. If the UI still catches a cold start, it
shows a **Waking up** panel with a countdown and retries itself every 5 seconds
for up to 90 seconds before reporting the API as offline.

## 4. Optional: host the website on Vercel

Vercel serves only the built website. It cannot run the Rust API or hold the
Atlas connection string, so keep the Render service from section 3 as the API
and put the TypeScript frontend on Vercel in front of it.

1. In Vercel, choose **Add New → Project** and import the same GitHub repository.
2. Set **Root Directory** to `web`. Vercel reads `web/vercel.json`, which pins
   the Vite framework, `bun install --frozen-lockfile`, `bun run build` and the
   `dist` output directory, so the dashboard does not need those settings.
3. Edit the `rewrites` destination in `web/vercel.json` if your Render URL is
   not `https://safeheap.onrender.com`. The rewrite proxies `/api/*` from the
   Vercel domain to the Render service, so the browser keeps using same-origin
   `/api` calls and no CORS layer or API URL is exposed in the frontend.
4. Deploy, then open `https://<project>.vercel.app` and `.../api/health`. The
   health response must still report `"storage":"mongodb"`; it is being served
   by Render, not by Vercel.

Keep `MONGODB_URI` only in Render's environment settings. Nothing in `web/`
needs an Atlas value, and no `VITE_*` variable should hold a secret.

Render's free plan sleeps after 15 minutes without traffic, so the first request
from Vercel after a quiet period can take about a minute. The dataset is small,
so proxy latency through the rewrite is negligible; move the API to an
always-on plan if the cold start matters during a demo.

## 5. Confirm it is connected

Open these paths on the deployed app:

- `/api/health` should report `"status":"ok"` and `"storage":"mongodb"`.
- `/api/batches/POLLACHI-2026-11-B04` should return the batch and 30 sphere
  nodes.

In Atlas Data Explorer, the API creates these collections when first used:

- `heap_state` — current state of the active batch.
- `readings` — deduplicated sensor events, keyed by batch, sphere, and sequence.
- `closed_batches` — hashes produced when a batch is closed.

## Local development

From `server/`, copy `..\.env.example` to `.env`. Leave `MONGODB_URI` unset to
use the local JSON snapshot, or add your private Atlas connection string for
local testing. Start the API with `cargo run`; start the website in `web/` with
`bun run dev`. The website's Vite server forwards `/api` to the local Rust API.

Never put the Atlas URI in `web/`, a `VITE_*` variable, browser code, or a
committed file.
