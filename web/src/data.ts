import bands from "../../shared/thresholds.json";

export type Mode = "copra" | "peat";
export type Status = "GREEN" | "WATCH" | "RED";
export type RiskLevel = "UNKNOWN" | "NORMAL" | "RISK" | "CRITICAL";
export type RiskSource = "unknown" | "legacy" | "hub";
export type NodeLayer = "SURFACE" | "MID" | "BOTTOM";
export type TotemColor = "GREEN" | "ORANGE" | "RED";
export type CollectionSource = "QR" | "NFC" | "GATEWAY" | "DEMO" | "MANUAL";

/** A plan cell: geometry and a name. Readings live on the spheres. */
export interface Zone {
  id: string;
  name: string;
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
  bootId: string | null;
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
  capturedAtEpochMs: number | null;
  timestampQuality: string | null;
  qualityFlags: string[];
  waterActivity: number | null;
  calculationVersion: string | null;
  riskLevel: RiskLevel | null;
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
  riskSource: RiskSource;
  deviceId: string | null;
  bootId: string | null;
  seq: number | null;
  capturedAtMs: number | null;
  receivedAtMs: number | null;
  timestampQuality: string | null;
  qualityFlags: string[];
  calculationVersion: string | null;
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

/** Operational lifecycle counts. Null means the stage has no recorded data. */
export interface BatchCounts {
  planned: number;
  assigned: number | null;
  deployed: number | null;
  reporting: number;
  collected: number;
  stillToRecover: number | null;
}

export interface GatewayState {
  hubId: string | null;
  hubBootId: string | null;
  receivedAtMs: number | null;
  firmwareVersion: string | null;
  wifiOnline: boolean | null;
  storageHealthy: boolean | null;
  queueDepth: number | null;
}

export interface TotemCommand {
  color: TotemColor;
  alertActive: boolean;
  activeAlertNodes: string[];
  realertSecs: number;
  autoRealert: boolean;
  serverNowMs: number;
}

export interface CustomerBatchRecord {
  id: string;
  customer: string;
  heap: string;
  yard: string;
  cropMode: Mode;
  weightKg: number | null;
  plannedSpheres: number;
  createdAtMs: number;
}

export interface CustomerSphereRecord {
  id: string;
  batchId: string;
  hardwareId: string;
  label: string | null;
  registeredAtMs: number;
  deployedAtMs: number | null;
  lastReportingAtMs: number | null;
  collectedAtMs: number | null;
  collectionSource: string | null;
}

export interface CustomerBatchCounts {
  planned: number;
  registered: number;
  deployed: number;
  reporting: number;
  collected: number;
  stillToRecover: number;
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

/**
 * The one copy of the moisture bands. `shared/thresholds.json` is also compiled
 * into the Rust API, so the simulation, the yard board and the server cannot
 * disagree about where a reading turns amber or red.
 */
export interface MoistureBand {
  label: string;
  targetLow: number;
  targetHigh: number;
  watchAt: number;
  dangerAt: number;
  dangerInclusive: boolean;
  lowAt: number | null;
}

export const AW_GATE: number = bands.awGate;

const BANDS: Record<Mode, MoistureBand> = {
  copra: bands.copra,
  peat: bands.peat,
};

export function band(mode: Mode): MoistureBand {
  return BANDS[mode];
}

export function thresholds(mode: Mode) {
  return { ...band(mode), unit: "wb" };
}


/** Same rule the API applies to every reported reading. */
export function statusFor(mode: Mode, moisture: number): Status {
  const spec = band(mode);
  if (spec.lowAt != null && moisture < spec.lowAt) return "RED";
  const over = spec.dangerInclusive ? moisture >= spec.dangerAt : moisture > spec.dangerAt;
  if (over) return "RED";
  if (moisture >= spec.watchAt) return "WATCH";
  return "GREEN";
}

/** One stored report, as `/api/batches/:id/readings` returns it. */
export interface ReadingPoint {
  seq: number;
  atMs: number;
  capturedAtMs: number | null;
  moistureWetBasisPct: number | null;
  temperatureC: number | null;
  riskLevel: RiskLevel | null;
}

export interface ReadingSeries {
  nodeId: string;
  hardwareId: string | null;
  /** Oldest first, already capped by the API. */
  points: ReadingPoint[];
}

export interface ReadingHistory {
  batchId: string;
  series: ReadingSeries[];
  /** SHA-256 over exactly these rows, in wire order. Not a signature. */
  digest: string;
}

function csvCell(value: string | number | null): string {
  if (value == null) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The stored readings as CSV: one row per report, no derived values. */
export function readingsCsv(history: ReadingHistory): string {
  const rows: Array<Array<string | number | null>> = [
    ["batch_id", "sphere", "hardware_id", "received_at", "captured_at", "moisture_pct_wb", "temperature_c", "risk_level"],
  ];
  for (const series of history.series) {
    for (const point of series.points) {
      rows.push([
        history.batchId,
        series.nodeId,
        series.hardwareId,
        new Date(point.atMs).toISOString(),
        point.capturedAtMs == null ? null : new Date(point.capturedAtMs).toISOString(),
        point.moistureWetBasisPct,
        point.temperatureC,
        point.riskLevel,
      ]);
    }
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** The recorded recovery events as CSV: one row per sphere with a collection time. */
export function recoveryCsv(batchId: string, zones: Zone[], nodes: SphereNode[]): string {
  const rows: Array<Array<string | number | null>> = [
    ["batch_id", "sphere", "zone", "hardware_id", "collected_at", "source", "status"],
  ];
  const recovered = nodes
    .filter((node): node is SphereNode & { collectedAtMs: number } => node.collectedAtMs != null)
    .sort((left, right) => left.collectedAtMs - right.collectedAtMs);
  for (const node of recovered) {
    const zone = zones.find((item) => item.id === node.zone);
    rows.push([
      batchId,
      node.id,
      zone?.name ?? node.zone,
      node.deviceId ?? node.telemetry?.hardwareId ?? null,
      new Date(node.collectedAtMs).toISOString(),
      node.collectionSource,
      node.collected ? "collected" : "recorded",
    ]);
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
