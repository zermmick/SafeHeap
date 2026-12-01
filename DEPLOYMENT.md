# SafeHeap cloud setup

## What runs where

- The React + TypeScript website is built into the Docker image.
- One Rust/Axum service serves the website and its `/api` routes from the same
  address.
- The Rust service connects privately to MongoDB Atlas. The browser never sees
  `MONGODB_URI` or talks directly to the database.
- Atlas stores the active demo heap snapshot, telemetry history, closed-batch
  hashes, and customer batch/sphere records. The API can use local JSON while
  developing without Atlas.

The setup is still a prototype: sphere layout, drying curve, and 3D positions
are sample data, and it does not estimate validated time to microbial danger.
Before connecting a physical ESP32 hub, set the production variables below.

## Production safety baseline

Set `SAFEHEAP_ENV=production` on the hosted API. Production startup exits with
status 1 unless all of these are present:

- `SAFEHEAP_REQUIRE_MONGODB=true`
- `MONGODB_URI`
- `SAFEHEAP_INGEST_TOKEN`

Startup verifies the Atlas connection before serving. `SAFEHEAP_INGEST_TOKEN`,
sent in `x-safeheap-token`, authorizes only the fixed demo batch. Customer hub
uploads must use `schemaVersion: 2`, a matching `hubId`, and the per-hub
credential enrolled by an operator in `x-safeheap-gateway-token`. Do not use an
unauthenticated ingest endpoint or a shared token as a fleet-wide credential.

`SAFEHEAP_ALLOW_SHARED_INGEST_FALLBACK` defaults to `false` in production. If
needed during rollout, set it to `true` explicitly: customer uploads may then
use the shared ingest token only for an already-enrolled active hub, and hub,
tenant, batch, and sphere checks still apply. Remove it after credentials are
deployed.

Demo mutation routes are omitted in production by default, so
`/api/heap/demo/*`, `/api/heap/nodes/*`, and `/api/batches/*/close` return 404.
Set `SAFEHEAP_ENABLE_DEMO_MUTATIONS=true` only for an intentional hosted demo;
those routes have no authentication. Local development still defaults to demo
routes enabled and no tokens required.

Customer routes use the OIDC login and an active customer membership. The
server derives the tenant from the signed-in identity and checks every selected
customer ID against that identity's active memberships. `SAFEHEAP_ADMIN_TOKEN`
is only for operator-controlled membership provisioning, gateway
enrollment/revocation, and read-only tenant migration reports; it must never be
sent by the customer website. Without OIDC configuration, browser sessions
cannot be created and customer routes return 401.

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
   private. Do not put it in `web/`, a `VITE_*` variable, or a committed file.

## 2. Put the project in GitHub

Render (and Vercel) deploy from a GitHub repository. Connect a private remote
for this repository and push the source files, including `Dockerfile`,
`render.yaml`, and `web/vercel.json`. Do not commit `.env`, Atlas credentials,
generated build folders, or `SafeHeap.zip`.

## 3. Create the hosted app

1. In Render, choose **New → Blueprint** and connect the repository.
2. Render reads the root `render.yaml`, builds the website and API with the
   `Dockerfile`, and creates the web service. Do not change hosted settings
   from this workspace.
3. Keep the Blueprint-provided values: `MONGODB_DATABASE=safeheap`,
   `SAFEHEAP_REQUIRE_MONGODB=true`, and `SAFEHEAP_HOST=0.0.0.0`.
4. Add these service environment values in Render:

   | Variable | Required | Notes |
   |---|---|---|
   | `MONGODB_URI` | Yes | Blueprint marks it for manual entry; set the private Atlas string |
   | `SAFEHEAP_ENV` | Yes | Set to `production` to enable fail-closed validation |
    | `SAFEHEAP_INGEST_TOKEN` | Yes | Long random secret sent as `x-safeheap-token`; authorizes the fixed demo batch only |
    | `SAFEHEAP_ALLOW_SHARED_INGEST_FALLBACK` | No | Explicit migration opt-in; default `false`; allow shared token only for already-enrolled customer hubs |
    | `SAFEHEAP_ADMIN_TOKEN` | Optional for operator tasks | Server-only token for membership provisioning, gateway enrollment/revocation, and tenant migration reports |

   | `SAFEHEAP_OIDC_ISSUER` | If customer sign-in is used | OIDC issuer URL |
   | `SAFEHEAP_OIDC_CLIENT_ID` | If customer sign-in is used | Registered OIDC client ID |
   | `SAFEHEAP_OIDC_CLIENT_SECRET` | Optional | Server-only secret for a confidential OIDC client |
   | `SAFEHEAP_OIDC_REDIRECT_URI` | If customer sign-in is used | Exact browser-visible `/api/auth/callback` URL |
   | `SAFEHEAP_OIDC_SCOPES` | Optional | Defaults to `email profile`; `openid` is added automatically |
   | `SAFEHEAP_PUBLIC_ORIGIN` | If needed | Browser origin used by strict CSRF checks; set it for a Vercel rewrite |
   | `SAFEHEAP_SESSION_TTL_SECS` | Optional | Session duration; defaults to 86400 seconds |
   | `SAFEHEAP_ENABLE_DEMO_MUTATIONS` | No | Leave unset in production; set `true` only for an intentional demo |
   | `SAFEHEAP_ALLOWED_ORIGINS` | Only with a separate frontend | Exact browser origin, e.g. `https://your-site.vercel.app` |
   | `VITE_API_BASE_URL` | Only with a separate frontend | Build-time frontend value; not a server secret |

   `MONGODB_DATABASE`, `SAFEHEAP_REQUIRE_MONGODB`, and `SAFEHEAP_HOST` are
   already in `render.yaml`. `SAFEHEAP_ENV`, `SAFEHEAP_INGEST_TOKEN`, and
   `SAFEHEAP_ADMIN_TOKEN` are not; add them in the Render dashboard.

5. Deploy. If a required production value is missing or Atlas is unreachable,
   startup exits with status 1 and the service does not become healthy.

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
   health response must still report `"storage":"mongodb"` and
   `"environment":"production"`; it is being served by Render, not Vercel.

For customer sign-in through this rewrite, register
`https://<project>.vercel.app/api/auth/callback` with the OIDC provider, set
that exact URL as `SAFEHEAP_OIDC_REDIRECT_URI`, and set
`SAFEHEAP_PUBLIC_ORIGIN=https://<project>.vercel.app`. The session cookie is
`SameSite=Lax`, so serve the customer page and its `/api` requests from one
browser origin; a direct cross-site browser call to the Render API will not
send the customer session cookie.

Keep `MONGODB_URI` and `SAFEHEAP_INGEST_TOKEN` only in Render's environment
settings. Nothing in `web/` needs an Atlas value, and no `VITE_*` variable
should hold a secret.

Render's free plan sleeps after 15 minutes without traffic, so the first request
from Vercel after a quiet period can take about a minute. The dataset is small,
so proxy latency through the rewrite is negligible; move the API to an
always-on plan if the cold start matters during a demo.

## 5. Confirm it is connected

Open these paths on the deployed app:

- `/api/health` should report `"status":"ok"`, `"storage":"mongodb"`,
  `"environment":"production"`, and `"demoMutationsEnabled":false`.
- `/api/batches/POLLACHI-2026-11-B04` should return the batch and 27 sphere
  nodes.
- `POST /api/heap/demo/risk` should return 404 unless demo mutations were
  explicitly enabled.
- `/api/auth/me` should return 401 when no OIDC session is present.
- `/api/customer/batches` should return 401 without a session, 403 for an
  authenticated identity without an active customer membership, and 400 when
  an identity with multiple active memberships omits its customer selector.

In Atlas Data Explorer, the API creates these collections when first used:

- `heap_state` — current state of the active demo batch.
- `readings` — deduplicated telemetry keyed by batch, hardware ID, boot ID, and
  sequence.
- `closed_batches` — hashes produced when a demo batch is closed.
- `customer_batches` — customer-defined batches and planned sphere counts.
- `customer_spheres` — spheres registered by stable hardware ID, last-report
  time, and recovery events.
- `app_sessions` — hashed app session tokens with server-side expiry/revocation.
- `oidc_states` — single-use OIDC transactions with server-side expiry.
- `customer_memberships` — OIDC issuer/subject to customer membership and status.
- `customer_gateways` — tenant-owned hub records with hashed credentials and active/revoked status.

New customer batches, spheres, and readings receive `tenantId` from the
server-side membership context. Existing documents without it remain
unassigned and inaccessible; no owner is guessed. Mongo startup creates
tenant-scoped query indexes and a unique membership index, but does not backfill
records. See [tenant ownership and memberships](server/README.md#tenant-ownership-and-memberships)
for the index definitions and read-only migration checks.

OIDC login is optional. To enable the customer sign-in page, register the exact
API callback URL with a provider and set `SAFEHEAP_OIDC_ISSUER`,
`SAFEHEAP_OIDC_CLIENT_ID`, and `SAFEHEAP_OIDC_REDIRECT_URI` on the server, plus
`SAFEHEAP_OIDC_CLIENT_SECRET` for a confidential client. Production requires
HTTPS issuer and callback URLs and fails closed if MongoDB-backed session
storage is unavailable. After sign-in, an operator must provision at least one
membership through `/api/admin/memberships`; there is no public self-signup.
See [the OIDC backend foundation](server/README.md#oidc-backend-foundation) for
session, cookie, and CSRF details.

## Enroll customer gateways

Customer hubs cannot use the demo token. An operator provisions each hub with
`POST /api/admin/gateways` using `x-safeheap-admin-token` and this body:

```json
{ "tenantId": "CUSTOMER-A", "hubId": "TOTEM-01" }
```

The response returns `credential` exactly once. Provision that value on the hub
as `x-safeheap-gateway-token`; the API stores only its SHA-256 hash. The gateway
record contains `tenantId`, stable `hubId`, `active`/`revoked` status, and
creation/revocation timestamps. Store the credential outside the repository and
do not put it in `web/` or a `VITE_*` variable.

To disable a hub, call `POST /api/admin/gateways/revoke` with the same
`tenantId` and `hubId`. To rotate or restore it, enroll the same stable `hubId`
again; the old credential becomes invalid and a new one-time credential is
returned. During temporary rollout only, `SAFEHEAP_ALLOW_SHARED_INGEST_FALLBACK=true`
allows `x-safeheap-token` for enrolled active hubs; keep hub, tenant, batch,
and sphere checks enforced and remove the flag after rollout.

## Local development

From `server/`, copy `..\.env.example` to `.env`. Leave `MONGODB_URI` unset to
use the local JSON snapshot with demo routes enabled, or add your private Atlas
connection string for local testing. Start the API with `cargo run`; start the
website in `web/` with `bun run dev`. The website's Vite server forwards `/api`
to the local Rust API.

Never put the Atlas URI, shared ingest token, per-hub gateway credentials, or
admin token in `web/`, a `VITE_*` variable, browser code, or a committed file.
Optional Mongo integration tests use only `SAFEHEAP_TEST_MONGODB_URI`, a
dedicated non-Atlas URI that must never reuse the live `MONGODB_URI`.

## Still unimplemented

- Self-service membership invitations and role-specific permissions. OIDC login,
  operator-provisioned memberships, tenant-scoped customer routes, and enrolled
  per-hub gateway credentials are implemented.
- Verified deployment/recovery lifecycle; `deployed` and `stillToRecover`
  remain unavailable.
- Field-validated calibration, real radio mesh testing, surveyed coordinates,
  and live hardware verification. `firmware/safeheap_ball/` is a reference
  Wi-Fi ball sketch for temperature/humidity only; it is not a production hub
  and reports no moisture.
- Validated microbial-growth timing; keep immediate safety decisions on the
  gateway rather than the cloud dashboard.
