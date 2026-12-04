# Security policy

SafeHeap is a working prototype, not a certified safety or food-safety system.
It is deployed as a public demo on `https://safeheap.onrender.com`, which runs
with demo mutation routes explicitly enabled for judging. Treat that deployment
as demo data only.

## Reporting a vulnerability

Please email the repository owner privately through the GitHub profile at
<https://github.com/zermmick> rather than opening a public issue. Include the
path or endpoint, what you sent, and what happened. Please do not run automated
scans against the hosted demo, and do not attempt to write into a workspace you
were not given.

## What is already implemented

- No credential is ever sent to the browser: MongoDB, the ingest token and
  per-hub gateway credentials stay server-side.
- Hub uploads use per-hub credentials enrolled by an operator; only the SHA-256
  hash is stored, and revocation is immediate.
- Production startup fails closed: it refuses to run without MongoDB and the
  required secrets, and demo mutation routes are unmounted unless explicitly
  enabled.
- Closed batch records can be signed with ECDSA P-256 so a buyer can verify them
  offline against the published public key.

## Known gaps, by design at this stage

- There are no user accounts and no sign-in. The demo runs in a single open
  workspace, so anyone with the URL can create a batch and register a sphere in
  it. Do not put real customer data in the hosted demo.
- The hosted demo enables unauthenticated demo routes (`/api/heap/demo/*`,
  `/api/heap/nodes/*`) so judges can drive the simulation. They are disabled by
  default in production.
- Thresholds and the drying curve are prototype operating bands, not a
  validated microbial prediction, and the system is not a safety interlock.
- Firmware in this repository is reference firmware. It has not been field
  validated, and the ball sketch uses `setInsecure()` for HTTPS to keep the demo
  simple; pin a CA certificate before any real deployment.
