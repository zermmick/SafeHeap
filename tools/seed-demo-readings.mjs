// Seeds a real multi-point drying trend for the local demo batch.
//
// `node tools/seed-demo-readings.mjs` posts 12 reports per sphere at 15-minute
// intervals through the normal ingest contract, so the yard sparkline and the
// readings CSV show exactly what the API stored. Sequence numbers continue from
// the newest stored report, so running it twice does not reset or duplicate.
//
// The demo batch needs no token when SAFEHEAP_INGEST_TOKEN is unset (local
// development). In production the demo ingest path is closed.
const API = process.env.SAFEHEAP_API ?? "http://127.0.0.1:8080";
const BATCH = process.env.SAFEHEAP_BATCH ?? "POLLACHI-2026-11-B04";
const STEP_MS = 15 * 60 * 1000;
const ROUNDS = 12;
const FLOOR = 6.5;

const spheres = [
  { slot: "A1-1", device: "DEV-A1-1", boot: "sphere-a1-boot-1", from: 13.6, temp: 34.8 },
  { slot: "B2-2", device: "DEV-B2-2", boot: "sphere-b2-boot-1", from: 12.9, temp: 33.9 },
  { slot: "C3-3", device: "DEV-C3-3", boot: "sphere-c3-boot-1", from: 9.4, temp: 32.6 },
];

function riskFor(moisture) {
  if (moisture >= 12) return "CRITICAL";
  if (moisture >= 10.5) return "RISK";
  return "NORMAL";
}

const current = await (await fetch(`${API}/api/batches/${BATCH}/readings?limit=200`)).json();
const lastPoint = (slot) => current.series?.find((series) => series.nodeId === slot)?.points?.at(-1) ?? null;

const base = Math.floor(Date.now() / 60000) * 60000 - ROUNDS * STEP_MS;
let accepted = 0;
let duplicates = 0;

for (let round = 0; round < ROUNDS; round += 1) {
  const receivedAtEpochMs = base + round * STEP_MS;
  const snapshots = spheres.map((sphere, index) => {
    const last = lastPoint(sphere.slot);
    const startMoisture = last?.moistureWetBasisPct ?? sphere.from;
    const endMoisture = Math.max(FLOOR, startMoisture - 1.7);
    const startTemp = last?.temperatureC ?? sphere.temp;
    const t = round / (ROUNDS - 1);
    const wobble = Math.sin((round + index) * 1.7) * 0.12;
    const moisture = Number((startMoisture + (endMoisture - startMoisture) * t + wobble).toFixed(2));
    return {
      nodeId: sphere.device,
      slotId: sphere.slot,
      seq: (last?.seq ?? 0) + 1 + round,
      hardwareId: sphere.device,
      bootId: sphere.boot,
      sht4xTempC: Number((startTemp + round * 0.12 + wobble * 0.5).toFixed(1)),
      humidityPct: Number((68 - round * 0.6).toFixed(1)),
      moistureWetBasisPct: moisture,
      batteryV: 3.91,
      rssiDbm: -62,
      firmwareVersion: "fixture-only",
      calibrationId: "SEED-CAL-COPRA-2026-11",
      calculationVersion: "seed-v1",
      capturedAtEpochMs: receivedAtEpochMs - 5000,
      timestampQuality: "SYNCED",
      qualityFlags: ["SHT4X_OK"],
      riskLevel: riskFor(moisture),
      edgeRiskIndex: Math.round(Math.min(100, Math.max(0, ((moisture - 6) / 6) * 100))),
    };
  });

  const response = await fetch(`${API}/api/ingest`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      schemaVersion: 2,
      batchId: BATCH,
      hubId: "FIXTURE-HUB-01",
      hubBootId: "seed-hub-boot-1",
      yardId: "Pollachi Demo Yard",
      gateway: {
        receivedAtEpochMs,
        firmwareVersion: "fixture-only",
        wifiOnline: true,
        storageHealthy: true,
        queueDepth: 0,
      },
      snapshots,
    }),
  });
  const body = await response.json();
  if (!response.ok) {
    console.error("ingest failed", response.status, body);
    process.exit(1);
  }
  accepted += body.accepted;
  duplicates += body.duplicates;
}

const readings = await (await fetch(`${API}/api/batches/${BATCH}/readings?limit=40`)).json();
console.log(
  JSON.stringify(
    {
      accepted,
      duplicates,
      series: readings.series.map((series) => `${series.nodeId}:${series.points.length}`),
      points: readings.series.reduce((sum, series) => sum + series.points.length, 0),
      digestLength: readings.digest.length,
    },
    null,
    2,
  ),
);
