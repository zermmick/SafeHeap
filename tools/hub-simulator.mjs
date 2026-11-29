#!/usr/bin/env bun
/**
 * SIMULATED yard hub — not firmware, and not a device.
 *
 * This keeps one enrolled hub showing "Online" on the customer Hubs card by
 * sending the heartbeat described in docs/hub-http-contract.md on a fixed
 * interval. It exists so the dashboard can be demonstrated when no hardware is
 * on the desk. It reports the firmware string "hub-simulator" on purpose, so the
 * Hubs card never looks like a real device is talking.
 *
 * What it does NOT do: upload readings. Telemetry needs registered spheres and a
 * batch, and inventing sensor values would put fake data in the customer's
 * record. Only the heartbeat is simulated.
 *
 * Usage:
 *   SAFEHEAP_HUB_TOKEN=sh_... bun tools/hub-simulator.mjs            # every 120 s
 *   SAFEHEAP_HUB_TOKEN=sh_... bun tools/hub-simulator.mjs --once     # one beat, then exit
 *
 * Environment:
 *   SAFEHEAP_HUB_TOKEN    required, the credential from POST /api/admin/gateways
 *   SAFEHEAP_HUB_ID       default FARM-A-HUB-01
 *   SAFEHEAP_API_BASE     default https://safeheap.onrender.com
 *   SIM_INTERVAL_SECS     default 120 (the API's online window is 300 s)
 *   SIM_QUEUE_DEPTH       default 0
 */

const base = (process.env.SAFEHEAP_API_BASE ?? "https://safeheap.onrender.com").replace(/\/+$/, "");
const hubId = process.env.SAFEHEAP_HUB_ID ?? "FARM-A-HUB-01";
const token = process.env.SAFEHEAP_HUB_TOKEN ?? "";
const intervalSecs = Number(process.env.SIM_INTERVAL_SECS ?? 120);
const queueDepth = Number(process.env.SIM_QUEUE_DEPTH ?? 0);
const once = process.argv.includes("--once");

if (!token) {
  console.error("SAFEHEAP_HUB_TOKEN is required (the credential returned at enrollment).");
  process.exit(1);
}
if (!Number.isFinite(intervalSecs) || intervalSecs <= 0) {
  console.error("SIM_INTERVAL_SECS must be a positive number of seconds.");
  process.exit(1);
}

const endpoint = `${base}/api/gateway/heartbeat`;

async function beat() {
  const startedAt = new Date().toISOString();
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-safeheap-gateway-token": token,
      },
      body: JSON.stringify({
        hubId,
        firmwareVersion: "hub-simulator",
        queueDepth,
      }),
    });
    const body = await response.text();
    console.log(`[simulator ${startedAt}] ${hubId} -> HTTP ${response.status} ${body}`);

    if (response.status === 401) {
      console.error("Credential missing, unknown or revoked. Stopping; re-enrollment is needed.");
      process.exit(1);
    }
    if (!response.ok) {
      console.error("Heartbeat rejected. Check the field rules in docs/hub-http-contract.md.");
      process.exit(1);
    }
  } catch (err) {
    // Network failures are retried on the next tick: a missed beat only makes
    // the hub read as offline until the following one lands.
    console.error(`[simulator ${startedAt}] request failed: ${err instanceof Error ? err.message : err}`);
  }
}

console.log(
  `SIMULATOR: no hardware involved. Beating ${hubId} at ${endpoint} every ${intervalSecs}s ` +
    `(firmware "hub-simulator", queueDepth ${queueDepth}). Ctrl+C to stop.`,
);

await beat();
if (!once) {
  setInterval(beat, intervalSecs * 1000);
}
