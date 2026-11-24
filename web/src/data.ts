export type Mode = "copra" | "peat";
export type Status = "GREEN" | "WATCH" | "RED";
export type RiskLevel = "NORMAL" | "RISK" | "CRITICAL";
export type NodeLayer = "SURFACE" | "MID" | "BOTTOM";
export type TotemColor = "GREEN" | "ORANGE" | "RED";
export type CollectionSource = "QR" | "NFC" | "GATEWAY" | "DEMO" | "MANUAL";

export interface Zone {
  id: string;
  name: string;
  depth: string;
  temp: number;
  rh: number;
  emc: number;
  pads: number;
  battery: number;
  rssi: number;
  status: Status;
  position: [number, number, number];
}

export interface MeshGeometry {
  hostId: string;
  pitchM: number;
  maxFromHostM: number;
  maxPairM: number;
  rangeM: number;
  withinBudget: boolean;
  sphereCount: number;
}

export interface SensorTelemetry {
  hardwareId: string | null;
  temperatureC: number | null;
  humidityPct: number | null;
  moistureWetBasisPct: number | null;
  moistureDryBasisPct: number | null;
  capPadsRaw: [number, number, number, number] | null;
  padsContact: [boolean, boolean, boolean, boolean] | null;
  dielectricEstEr: number | null;
  batteryV: number | null;
  rssiDbm: number | null;
  firmwareVersion: string | null;
  calibrationId: string | null;
  timestampEpoch: number | null;
  edgeRiskIndex: number | null;
  clockHoursRemaining: number | null;
  statusColor: string | null;
  findMeActive: boolean | null;
  batchSha256Chain: string | null;
  hmac: string | null;
  zone: string | null;
}

export interface SphereNode {
  id: string;
  zone: string;
  layer: NodeLayer;
  grid: [number, number, number];
  /** Scene position; the drawn spacing is exaggerated for touch targets. */
  position: [number, number, number];
  /** Real offset from the host sphere in metres (+x east, +y up, +z north). */
  offsetM: [number, number, number];
  distanceM: number;
  host: boolean;
  moisture: number | null;
  temperature: number | null;
  telemetry?: SensorTelemetry | null;
  riskLevel: RiskLevel;
  simulated: boolean;
  raked: boolean;
  rakedAtMs: number | null;
  moistureAtRake: number | null;
  detected: boolean;
  lastSeenMs: number | null;
  collected: boolean;
  collectedAtMs: number | null;
  collectionSource: CollectionSource | null;
}

export interface CollectionSummary {
  expected: number;
  detected: number;
  collected: number;
  left: number;
  collectedNodes: string[];
}

export interface TotemCommand {
  color: TotemColor;
  alertActive: boolean;
  activeAlertNodes: string[];
  realertSecs: number;
  autoRealert: boolean;
  serverNowMs: number;
}

export interface Point {
  hour: number;
  mc: number;
  temp: number;
}

export interface BatchMeta {
  id: string;
  yard: string;
  crop: string;
  started: string;
  weightKg: number;
  nodes: number;
  hash: string;
  calibration: string;
}

export const BATCH: BatchMeta = {
  id: "POLLACHI-2026-11-B04",
  yard: "Pollachi · Yard 03",
  crop: "Copra",
  started: "20 Nov 2026, 06:40",
  weightKg: 6000,
  nodes: 30,
  hash: "Not generated",
  calibration: "Not reported by hardware",
};

const META: Array<[string, string, string]> = [
  ["A1", "North apron", "Surface · 12 cm"],
  ["A2", "North ridge", "Surface · 18 cm"],
  ["A3", "North-east corner", "Surface · 14 cm"],
  ["B1", "West wall", "Mid-core · 38 cm"],
  ["B2", "Centre core", "Bottom · 76 cm"],
  ["B3", "East wall", "Mid-core · 34 cm"],
  ["C1", "South-west", "Bottom · 72 cm"],
  ["C2", "South core", "Bottom · 80 cm"],
  ["C3", "South-east", "Mid-core · 30 cm"],
];

const COPRA: Array<[number, number, number]> = [
  [33.2, 72, 9.4],
  [34.0, 76, 10.1],
  [33.6, 74, 9.8],
  [35.1, 81, 10.2],
  [34.8, 79, 10.2],
  [33.9, 75, 9.6],
  [32.8, 70, 8.9],
  [34.1, 78, 10.0],
  [33.0, 71, 9.1],
];

const PEAT: Array<[number, number, number]> = [
  [31.4, 64, 16.1],
  [32.0, 68, 16.8],
  [31.6, 66, 16.4],
  [32.4, 71, 17.8],
  [31.9, 69, 16.9],
  [31.2, 63, 15.8],
  [30.8, 61, 15.4],
  [31.7, 67, 16.6],
  [30.9, 62, 15.6],
];

function statusFor(mode: Mode, emc: number): Status {
  if (mode === "copra") {
    if (emc >= 12) return "RED";
    if (emc >= 10.5) return "WATCH";
    return "GREEN";
  }
  if (emc > 18 || emc < 12) return "RED";
  if (emc >= 17.5) return "WATCH";
  return "GREEN";
}

export function getZones(mode: Mode, wet: boolean): Zone[] {
  const rows = mode === "copra" ? COPRA : PEAT;
  return META.map(([id, name, depth], i) => {
    let [temp, rh, emc] = rows[i];
    if (wet && id === "C2") {
      temp = mode === "copra" ? 34.9 : 32.8;
      rh = mode === "copra" ? 93 : 89;
      emc = mode === "copra" ? 16.8 : 22.4;
    }
    const x = (i % 3) - 1;
    const z = Math.floor(i / 3) - 1;
    const y = depth.startsWith("Surface") ? 2.05 : depth.startsWith("Mid-core") ? 1.35 : 0.62;
    return {
      id,
      name,
      depth,
      temp,
      rh,
      emc,
      pads: wet && id === "C2" ? 4 : id === "B1" ? 3 : 2,
      battery: 3.12 + ((i * 7) % 9) / 100,
      rssi: -58 - ((i * 5) % 22),
      status: statusFor(mode, emc),
      position: [x * 2.35, y, z * 2.35],
    };
  });
}

export function getCurve(mode: Mode): Point[] {
  const n = 96;
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    const wobble = Math.sin(i * 0.72) * 0.08;
    const mc =
      mode === "copra"
        ? 6.8 + 43 * Math.exp(-3.6 * t) + wobble
        : 16.2 + 47 * Math.exp(-4.8 * t) + wobble;
    const temp = (mode === "copra" ? 34.2 : 32.1) - 4.2 * t + Math.sin(i * 0.3) * 0.25;
    return { hour: i / 4, mc, temp };
  });
}

export function riskFor(zones: Zone[]): number {
  if (zones.some((z) => z.status === "RED")) return 78;
  const watches = zones.filter((z) => z.status === "WATCH").length;
  return Math.min(94, 10 + watches * 12);
}

export function thresholds(mode: Mode) {
  return mode === "copra"
    ? { danger: 12, targetLow: 6, targetHigh: 7, unit: "wb" }
    : { danger: 18, targetLow: 15, targetHigh: 18, unit: "wb" };
}

export function zoneAction(zone: Zone, mode: Mode): string {
  if (zone.status === "RED") {
    return mode === "copra"
      ? "Rake this zone now and isolate the wet copra. Re-check in 6 hours."
      : "Pull the sphere, break the mound and re-dry this batch before pressing.";
  }
  if (zone.status === "WATCH") {
    return "Turn this zone within 24 hours. The next automatic check is in 15 minutes.";
  }
  return "On curve. No action; the gateway will check again in 15 minutes.";
}

export function batchSummary(zones: Zone[]) {
  const max = Math.max(...zones.map((z) => z.emc));
  const mean = zones.reduce((s, z) => s + z.emc, 0) / zones.length;
  return { max, mean };
}
