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

Render deploys from a GitHub repository. This workspace currently has no Git
repository or remote configured. Create a private repository for the app and
push the source files, including `Dockerfile` and `render.yaml`. Do not commit
`.env`, Atlas credentials, generated build folders, or `SafeHeap.zip`.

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

## 4. Confirm it is connected

Open these paths on the deployed app:

- `/api/health` should report `"status":"ok"` and `"storage":"mongodb"`.
- `/api/batches/POLLACHI-2026-11-B04` should return the batch and 30 sphere
  nodes.

In Atlas Data Explorer, the API creates these collections when first used:

- `heap_state` — current state of the active batch.
- `readings` — deduplicated sensor events, keyed by batch, sphere, and sequence.
- `closed_batches` — hashes produced when a batch is closed.

## Local development

Copy `.env.example` to `.env`. Leave `MONGODB_URI` unset to use the local JSON
snapshot, or add your private Atlas connection string for local testing. Start
the API in `server/` with `cargo run`; start the website in `web/` with
`bun run dev`. The website's Vite server forwards `/api` to the local Rust API.

Never put the Atlas URI in `web/`, a `VITE_*` variable, browser code, or a
committed file.
