import { Suspense, lazy, useEffect, useState } from "react";
import {
  AW_GATE,
  band,
  statusFor,
  thresholds,
  type Mode,
  type NodeLayer,
  type RiskLevel,
  type SphereNode,
  type Status,
  type TotemCommand,
  type Zone,
} from "../data";
import type { Layer } from "../lattice";

const CrystalLattice = lazy(() => import("./CrystalLattice"));

type BandId = "surface" | "mid" | "bottom" | "core";

interface BandSpec {
  id: BandId;
  label: string;
  depthCm: number;
  color: string;
  /** Days for the band to lose ~63 % of its gap to equilibrium. The core lags. */
  tauDays: number;
  /** Percentage points drier than the wet pocket when the heap is loaded. */
  lead: number;
  /** True for the three layers the lattice actually places spheres in. */
  sensorLayer: boolean;
}

const BANDS: BandSpec[] = [
  { id: "surface", label: "Surface layer", depthCm: 12, color: "#b9851d", tauDays: 1.2, lead: 5, sensorLayer: true },
  { id: "mid", label: "Mid-core", depthCm: 35, color: "#b4552d", tauDays: 2.4, lead: 3.6, sensorLayer: true },
  { id: "bottom", label: "Bottom layer", depthCm: 75, color: "#2c7454", tauDays: 3.6, lead: 2.4, sensorLayer: true },
  { id: "core", label: "Lagging wet core", depthCm: 95, color: "#ad3b2c", tauDays: 9.5, lead: 0, sensorLayer: false },
];

const CORE = BANDS[BANDS.length - 1];
const DAYS_MAX = 7;
const CURVE_STEPS = 29;
const CURVE_DAYS = Array.from({ length: CURVE_STEPS }, (_, i) => (i * DAYS_MAX) / (CURVE_STEPS - 1));

const DEFAULTS = { initial: 18, temp: 30, rh: 58, day: 1.8 };
const BASELINE_RH = 58;
const AW_DRY = 0.58;
const COPRA = band("copra");
/** aw per point of moisture, from the two corroborated copra anchors. */
const AW_SLOPE = (AW_GATE - AW_DRY) / (COPRA.dangerAt - COPRA.targetLow);

interface Lattice {
  cols: number;
  rows: number;
  layers: number;
}

const SIZE_START: Lattice = { cols: 4, rows: 3, layers: 3 };
const SIZE_LIMITS: Record<keyof Lattice, [number, number]> = {
  cols: [2, 5],
  rows: [2, 5],
  layers: [1, 3],
};
/** Simulated hours that pass per real second. */
const SPEEDS = [1, 6, 12, 24] as const;
const SPEED_START = 6;
const JUMP_DAYS = [1, 3, 4.5, 6];
/** Scene footprint the lattice is spread across, in scene units. */
const SPAN = 3;

const STATUS_WORD: Record<Status, string> = {
  GREEN: "Within band",
  WATCH: "Watch line",
  RED: "Over the line",
};

const LEGEND: Array<{ state: string; label: string; color: string }> = [
  { state: "stable", label: "Within band", color: "#2b6a4f" },
  { state: "risk", label: "Watch", color: "#8e5b0b" },
  { state: "drying", label: "Turned · drying", color: "#6e560b" },
  { state: "critical", label: "Critical", color: "#96291f" },
];

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/**
 * Water activity from the two corroborated copra anchors: 6.0 % wb ↔ aw 0.58
 * and 12.0 % wb ↔ aw 0.82 (FAO). Linear between them, clamped beyond.
 */
function moistureToAw(mc: number): number {
  return clamp(AW_DRY + AW_SLOPE * (mc - COPRA.targetLow), 0.11, 0.98);
}

/** Moisture the heap tends toward in air at this RH, on the same anchor line. */
function equilibriumMoisture(rh: number): number {
  return clamp(COPRA.targetLow + (rh - BASELINE_RH) / 4, 3.2, 20);
}

function moistureAt(spec: BandSpec, initial: number, temp: number, rh: number, day: number): number {
  const emc = equilibriumMoisture(rh);
  const start = Math.max(3, initial - spec.lead);
  // Warmer, drier air pulls moisture out faster; the lag of the core stays.
  const tempFactor = 1 / (1 + (temp - 26) * 0.06);
  const rhFactor = 1 + (rh - BASELINE_RH) / 150;
  const tau = spec.tauDays * tempFactor * rhFactor;
  return emc + (start - emc) * Math.exp(-day / tau);
}

/** Aflatoxin biosynthesis peaks near 28–30 °C and is blocked at 37 °C. */
function thermalBump(temp: number): number {
  if (temp <= 22 || temp >= 38) return 0;
  if (temp <= 30) return (temp - 22) / 8;
  return (38 - temp) / 8;
}

function riskRun(initial: number, temp: number, rh: number, day: number) {
  const hours = Math.round(day * 24);
  const bump = thermalBump(temp);
  let units = 0;
  let wetHours = 0;
  for (let h = 0; h < hours; h++) {
    const aw = moistureToAw(moistureAt(CORE, initial, temp, rh, (h + 0.5) / 24));
    if (aw <= AW_GATE) continue;
    wetHours += 1;
    // 1.4 units ≈ one hour at full wetness inside the temperature window;
    // 100 units ≈ 72 h of that exposure.
    units += 1.4 * ((aw - AW_GATE) / (1 - AW_GATE)) * bump;
  }
  return { index: Math.min(100, Math.round(units)), wetHours };
}

function bandNote(spec: BandSpec, status: Status, mode: Mode): string {
  const limits = band(mode);
  if (status === "RED") {
    return mode === "copra"
      ? `Above ${limits.dangerAt}% — grade and aflatoxin exposure both at risk.`
      : `Outside the ${limits.lowAt}–${limits.dangerAt}% band for coco peat.`;
  }
  if (status === "WATCH") {
    return `Within ${(limits.dangerAt - limits.watchAt).toFixed(1)} points of the action line.`;
  }
  return spec.sensorLayer ? "Dries first; it hides the pocket below." : "Model band only; no sphere sits here.";
}

function riskLevelFor(status: Status): RiskLevel {
  if (status === "RED") return "CRITICAL";
  if (status === "WATCH") return "RISK";
  return "NORMAL";
}

/** Which model band a depth layer reports. */
function bandForLayer(index: number, layers: number): BandSpec {
  if (layers <= 1 || index === 0) return BANDS[0];
  if (index === layers - 1) return BANDS[2];
  return BANDS[1];
}

function nodeLayerFor(spec: BandSpec): NodeLayer {
  if (spec.id === "surface") return "SURFACE";
  if (spec.id === "mid") return "MID";
  return "BOTTOM";
}

function layerWord(layer: NodeLayer): string {
  return layer === "SURFACE" ? "Surface" : layer === "MID" ? "Mid-core" : "Bottom";
}

function layerIdFor(layer: NodeLayer): Exclude<Layer, "all"> {
  return layer === "SURFACE" ? "surface" : layer === "MID" ? "mid" : "bottom";
}

function SimChart({
  curves,
  mode,
  day,
}: {
  curves: Array<{ spec: BandSpec; values: number[]; mc: number }>;
  mode: Mode;
  day: number;
}) {
  const W = 760;
  const H = 300;
  const PAD = { l: 44, r: 18, t: 26, b: 36 };
  const maxY = 24;
  const lines = thresholds(mode);
  const x = (d: number) => PAD.l + (d / DAYS_MAX) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - Math.min(v, maxY) / maxY) * (H - PAD.t - PAD.b);
  const cursor = x(day);
  const coreValue = curves[curves.length - 1].mc;

  return (
    <svg
      className="curve"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Simulated moisture by depth band over ${DAYS_MAX} days`}
    >
      {[6, 12, 18, 24].map((v) => (
        <g key={v}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="grid-line" />
          <text x={PAD.l - 9} y={y(v) + 4} className="axis-label" textAnchor="end">
            {v}
          </text>
        </g>
      ))}

      <line x1={PAD.l} x2={W - PAD.r} y1={y(lines.watchAt)} y2={y(lines.watchAt)} className="sim-watch-line" />
      <text x={PAD.l + 6} y={y(lines.watchAt) + 13} className="sim-watch-label">
        {lines.watchAt}% watch
      </text>

      <line x1={PAD.l} x2={W - PAD.r} y1={y(lines.dangerAt)} y2={y(lines.dangerAt)} className="danger-line" />
      <text x={W - PAD.r} y={y(lines.dangerAt) - 7} className="danger-label" textAnchor="end">
        {mode === "copra" ? `${lines.dangerAt}% danger` : `${lines.dangerAt}% over-dry / mould limit`}
      </text>

      {curves.map(({ spec, values }) => (
        <path
          key={spec.id}
          d={values
            .map((mc, i) => `${i === 0 ? "M" : "L"}${x(CURVE_DAYS[i]).toFixed(1)},${y(mc).toFixed(1)}`)
            .join(" ")}
          fill="none"
          stroke={spec.color}
          strokeWidth={spec.id === "core" ? 2.6 : 2}
          strokeLinejoin="round"
          strokeLinecap="round"
          opacity={spec.sensorLayer ? 0.9 : 1}
        />
      ))}

      <line x1={cursor} x2={cursor} y1={PAD.t} y2={H - PAD.b} className="cursor-line" />
      {curves.map(({ spec, mc }) => (
        <circle key={spec.id} cx={cursor} cy={y(mc)} r="4.5" fill={spec.color} stroke="#fff" strokeWidth="1.6" />
      ))}

      <g>
        <rect x={Math.min(cursor + 12, W - 150)} y={PAD.t + 4} width="138" height="44" rx="8" className="cursor-tag" />
        <text x={Math.min(cursor + 24, W - 138)} y={PAD.t + 22} className="cursor-tag-label">
          Day {day.toFixed(1)}
        </text>
        <text x={Math.min(cursor + 24, W - 138)} y={PAD.t + 39} className="cursor-tag-value">
          core {coreValue.toFixed(1)}% wb
        </text>
      </g>

      {Array.from({ length: DAYS_MAX + 1 }, (_, d) => (
        <text key={d} x={x(d)} y={H - 10} className="axis-label" textAnchor="middle">
          D{d}
        </text>
      ))}

      <text x={PAD.l} y={14} className="axis-title">
        MODELLED MOISTURE · % WET BASIS
      </text>
    </svg>
  );
}

interface StepperProps {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (next: number) => void;
}

function Stepper({ label, value, min, max, onChange }: StepperProps) {
  return (
    <div className="sim-stepper-row">
      <span>{label}</span>
      <div className="sim-stepper">
        <button onClick={() => onChange(value - 1)} disabled={value <= min} aria-label={`Fewer ${label.toLowerCase()}`}>
          −
        </button>
        <b>{value}</b>
        <button onClick={() => onChange(value + 1)} disabled={value >= max} aria-label={`More ${label.toLowerCase()}`}>
          +
        </button>
      </div>
    </div>
  );
}

export default function SimulationView({ mode, onMode }: { mode: Mode; onMode: (mode: Mode) => void }) {
  const [initial, setInitial] = useState(DEFAULTS.initial);
  const [temp, setTemp] = useState(DEFAULTS.temp);
  const [rh, setRh] = useState(DEFAULTS.rh);
  const [day, setDay] = useState(DEFAULTS.day);
  const [running, setRunning] = useState(true);
  const [speed, setSpeed] = useState<number>(SPEED_START);
  const [size, setSize] = useState<Lattice>(SIZE_START);
  const [selected, setSelected] = useState("");
  const [layer, setLayer] = useState<Layer>("all");
  const [resetView, setResetView] = useState(0);
  const [turned, setTurned] = useState<string[]>([]);
  const [offline, setOffline] = useState(false);

  // The simulated clock. `speed` is simulated hours per real second.
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setDay((current) => {
        const next = current + speed / 3600 / 2;
        if (next >= DAYS_MAX) {
          setRunning(false);
          return DAYS_MAX;
        }
        return next;
      });
    }, 500);
    return () => window.clearInterval(timer);
  }, [running, speed]);

  // Esc always pulls the camera back, whatever is inspected.
  useEffect(() => {
    if (!selected) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelected("");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  const lines = thresholds(mode);
  const bands = BANDS.map((spec) => ({
    spec,
    mc: moistureAt(spec, initial, temp, rh, day),
    values: CURVE_DAYS.map((d) => moistureAt(spec, initial, temp, rh, d)),
  }));
  const mcByBand = new Map(bands.map(({ spec, mc }) => [spec.id, mc]));
  const coreBand = bands[bands.length - 1];
  const coreAw = moistureToAw(coreBand.mc);
  const risk = riskRun(initial, temp, rh, day);

  const xAt = (col: number) => (size.cols <= 1 ? 0 : -SPAN / 2 + (col * SPAN) / (size.cols - 1));
  const zAt = (row: number) => (size.rows <= 1 ? 0 : -SPAN / 2 + (row * SPAN) / (size.rows - 1));
  const yAt = (index: number) => (size.layers <= 1 ? 2 : 3.35 - (index * 2.65) / (size.layers - 1));

  const simZones: Zone[] = [];
  for (let row = 0; row < size.rows; row += 1) {
    for (let col = 0; col < size.cols; col += 1) {
      const id = `${String.fromCharCode(65 + row)}${col + 1}`;
      simZones.push({
        id,
        name: "Plan cell",
        position: [xAt(col), 0.02, zAt(row)],
      });
    }
  }

  const simNodes: SphereNode[] = [];
  for (let layerIndex = 0; layerIndex < size.layers; layerIndex += 1) {
    const spec = bandForLayer(layerIndex, size.layers);
    const nodeLayer = nodeLayerFor(spec);
    const mc = mcByBand.get(spec.id) ?? 0;
    const status = statusFor(mode, mc);
    for (let row = 0; row < size.rows; row += 1) {
      for (let col = 0; col < size.cols; col += 1) {
        const zone = `${String.fromCharCode(65 + row)}${col + 1}`;
        const id = `${zone}-${layerIndex + 1}`;
        const host =
          col === Math.floor(size.cols / 2) &&
          row === Math.floor(size.rows / 2) &&
          layerIndex === Math.floor(size.layers / 2);
        simNodes.push({
          id,
          zone,
          layer: nodeLayer,
          grid: [col, row, layerIndex],
          position: [xAt(col), yAt(layerIndex), zAt(row)],
          offsetM: [0, 0, 0],
          distanceM: 0,
          host,
          moisture: Math.round(mc * 10) / 10,
          temperature: temp,
          telemetry: null,
          riskLevel: riskLevelFor(status),
          riskSource: "legacy",
          deviceId: null,
          bootId: null,
          seq: null,
          capturedAtMs: null,
          receivedAtMs: null,
          timestampQuality: null,
          qualityFlags: [],
          calculationVersion: null,
          simulated: true,
          raked: turned.includes(id),
          rakedAtMs: null,
          moistureAtRake: null,
          detected: false,
          lastSeenMs: null,
          collected: false,
          collectedAtMs: null,
          collectionSource: null,
        });
      }
    }
  }

  const alerts = simNodes.filter((node) => !node.raked && node.riskLevel !== "NORMAL");
  const critical = alerts.filter((node) => node.riskLevel === "CRITICAL");
  const totem: TotemCommand = {
    color: critical.length ? "RED" : alerts.length ? "ORANGE" : "GREEN",
    alertActive: alerts.length > 0,
    activeAlertNodes: alerts.map((node) => node.id),
    realertSecs: 20,
    autoRealert: true,
    serverNowMs: Date.now(),
  };

  const counts: Record<Status, number> = { GREEN: 0, WATCH: 0, RED: 0 };
  simNodes.forEach((node) => {
    counts[statusFor(mode, node.moisture ?? 0)] += 1;
  });

  const active = selected ? simNodes.find((node) => node.id === selected) ?? null : null;
  const activeStatus = active ? statusFor(mode, active.moisture ?? 0) : "GREEN";
  const activeTone = active
    ? active.raked
      ? "yellow"
      : activeStatus === "RED"
        ? "red"
        : activeStatus === "WATCH"
          ? "amber"
          : "green"
    : "green";

  const presentLayers = [...new Set(simNodes.map((node) => node.layer))];
  const layerChips: Array<{ id: Layer; label: string; hint: string }> = [
    { id: "all", label: "All layers", hint: `${simNodes.length} spheres` },
    ...presentLayers.map((item) => ({
      id: layerIdFor(item),
      label: layerWord(item),
      hint: `${simNodes.filter((node) => node.layer === item).length} spheres`,
    })),
  ];

  const overBands = bands.filter(({ mc }) => statusFor(mode, mc) === "RED").length;
  const watchBands = bands.filter(({ mc }) => statusFor(mode, mc) === "WATCH").length;
  const bandPill = overBands
    ? `${overBands} band${overBands === 1 ? "" : "s"} over the line`
    : watchBands
      ? `${watchBands} band${watchBands === 1 ? "" : "s"} near the line`
      : "All bands inside";

  function resize(key: keyof Lattice, next: number) {
    const [min, max] = SIZE_LIMITS[key];
    const value = clamp(next, min, max);
    setSize((prev) => ({ ...prev, [key]: value }));
    setSelected("");
    // A layer that no longer exists would leave an empty yard.
    setLayer("all");
    setResetView((token) => token + 1);
  }

  function toggleTurn(id: string) {
    setTurned((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function resetRun() {
    setRunning(false);
    setDay(0);
    setTurned([]);
    setSelected("");
    setSize(SIZE_START);
    setResetView((token) => token + 1);
  }

  function resetViewNow() {
    setSelected("");
    setResetView((token) => token + 1);
  }

  return (
    <div className="view simulation">
      <div className="section-head">
        <div>
          <p className="eyebrow">Simulation panel · {mode === "copra" ? "copra" : "coco peat"} profile</p>
          <h1>Test a heap layout without building it.</h1>
          <p className="lede">
            A working yard monitor for the demo round: a lattice you can resize, a clock you can run at speed and a
            totem that reacts to the model. Nothing here changes the live batch, the stored readings or the yard totem.
          </p>
        </div>
        <div className="head-meta">
          <span className="batch-chip">SIM · no live data</span>
          <span className="muted">
            {size.cols} × {size.rows} × {size.layers} · {simNodes.length} simulated spheres · target {lines.targetLow}–
            {lines.targetHigh}% wb
          </span>
        </div>
      </div>

      <div className="kpi-row">
        <article className="kpi">
          <span>Horizon</span>
          <strong>
            {day.toFixed(2)}
            <small>days</small>
          </strong>
          <em>
            {running ? `running at ${speed} h / s` : "clock paused"} · of {DAYS_MAX} days
          </em>
        </article>
        <article className={`kpi ${statusFor(mode, coreBand.mc) === "RED" ? "alert" : ""}`}>
          <span>Wet-core moisture</span>
          <strong>
            {coreBand.mc.toFixed(1)}
            <small>% wb</small>
          </strong>
          <em>deepest modelled band</em>
        </article>
        <article className="kpi">
          <span>Wet-core water activity</span>
          <strong>{coreAw.toFixed(2)}</strong>
          <em>{coreAw > AW_GATE ? `above the ${AW_GATE} gate` : `below the ${AW_GATE} gate`}</em>
        </article>
        <article className={`kpi ${risk.index >= 65 ? "alert" : ""}`}>
          <span>Modelled risk index</span>
          <strong>
            {risk.index}
            <small>/100</small>
          </strong>
          <em>
            {risk.wetHours} h above aw {AW_GATE}
            {thermalBump(temp) === 0 ? " · thermal gate closed" : ""}
          </em>
        </article>
      </div>

      <div className="yard-layout">
        <div className="sim-main">
          <section className="panel sim-yard-panel" aria-label="Simulated yard">
            <div className="panel-head">
              <div>
                <h2>Simulated yard</h2>
                <p>
                  Every sphere reports the dry-down model at this hour. Tap one to zoom in; tap it again or press Esc to
                  pull back.
                </p>
              </div>
              <div className="sim-yard-tools">
                <span className={`pill ${totem.color === "RED" ? "red" : totem.color === "ORANGE" ? "amber" : "green"}`}>
                  {totem.color} · {alerts.length} alerting
                </span>
                <button className="btn btn-ghost" onClick={resetViewNow}>
                  Reset view
                </button>
              </div>
            </div>

            <div className="layer-switch" role="group" aria-label="Depth layer">
              {layerChips.map((item) => (
                <button
                  key={item.id}
                  className={layer === item.id ? "active" : ""}
                  onClick={() => {
                    setLayer(item.id);
                    if (active && item.id !== "all" && layerIdFor(active.layer) !== item.id) {
                      setSelected("");
                    }
                  }}
                  aria-pressed={layer === item.id}
                >
                  {item.label}
                  <small>{item.hint}</small>
                </button>
              ))}
            </div>

            <div className="yard-canvas sim-canvas" aria-label={`Simulated lattice with ${simNodes.length} spheres`}>
              <Suspense fallback={<div className="lattice-fallback">Building the simulated lattice…</div>}>
                <CrystalLattice
                  nodes={simNodes}
                  zones={simZones}
                  totem={totem}
                  selected={selected}
                  onSelect={setSelected}
                  layer={layer}
                  pingedId={null}
                  pingAt={null}
                  resetView={resetView}
                />
              </Suspense>
              <span className="canvas-hint">
                {active
                  ? "Drag to look around · tap the sphere again or press Esc to go back"
                  : "Drag to orbit · tap a sphere to zoom in"}
              </span>
              <span className={`canvas-alert totem ${totem.color.toLowerCase()}`}>
                <i className="status-dot" style={{ background: totem.color }} />
                {`Sim totem · ${totem.color.toLowerCase()}`}
                {totem.alertActive ? ` · ${alerts.length} alerting` : " · clear"}
              </span>

              {active && (
                <div className={`inspect-hud ${activeTone}`} role="dialog" aria-label={`Inspecting sphere ${active.id}`}>
                  <div className="inspect-head">
                    <span className="inspect-id">{active.id}</span>
                    <button className="inspect-close" onClick={() => setSelected("")} aria-label="Back to yard">
                      Close
                    </button>
                  </div>
                  <span className={`node-state-chip ${activeTone}`}>
                    {active.raked ? "Turned · drying" : STATUS_WORD[activeStatus]}
                  </span>
                  <dl>
                    <div>
                      <dt>Modelled moisture</dt>
                      <dd>{(active.moisture ?? 0).toFixed(1)}% wb</dd>
                    </div>
                    <div>
                      <dt>Layer</dt>
                      <dd>{layerWord(active.layer)}</dd>
                    </div>
                    <div>
                      <dt>Simulated air</dt>
                      <dd>
                        {temp} °C · {rh}% RH
                      </dd>
                    </div>
                    <div>
                      <dt>Zone</dt>
                      <dd>{active.zone}</dd>
                    </div>
                  </dl>
                  <button className="inspect-back" onClick={() => toggleTurn(active.id)}>
                    {active.raked ? "Undo turn" : "Turn this pocket"}
                  </button>
                  <button className="inspect-back" onClick={() => setSelected("")}>
                    ← Back to yard
                  </button>
                </div>
              )}
            </div>

            <div className="sim-legend-row">
              {LEGEND.map((item) => (
                <span key={item.state} className="legend-item">
                  <i className="legend-dot" style={{ background: item.color }} /> {item.label}
                </span>
              ))}
            </div>

            <div className="sim-strip">
              <span>{active ? `SH-${active.id}` : `${simNodes.length} spheres · ${size.cols} × ${size.rows} × ${size.layers} plan`}</span>
              <span>{active ? `${layerWord(active.layer)} · ${active.raked ? "turned" : STATUS_WORD[activeStatus]}` : `core ${coreBand.mc.toFixed(1)}% wb`}</span>
              <span>{active ? `${(active.moisture ?? 0).toFixed(1)}% wb · ${temp} °C` : `risk ${risk.index}/100`}</span>
            </div>
          </section>

          <section className="panel chart-panel">
            <div className="panel-head">
              <div>
                <h2>Layer dry-down</h2>
                <p>
                  Each band dries toward the equilibrium moisture of the air you set; the core lags and keeps the pocket
                  alive.
                </p>
              </div>
              <span className={`pill ${overBands ? "red" : watchBands ? "amber" : "green"}`}>{bandPill}</span>
            </div>

            <SimChart curves={bands} mode={mode} day={day} />

            <div className="chart-legend sim-legend">
              {bands.map(({ spec }) => (
                <span key={spec.id}>
                  <i className="swatch" style={{ background: spec.color }} />
                  {spec.label}
                </span>
              ))}
            </div>
            <p className="fineprint">
              An anchor-derived model, not a sensor reading: aw is interpolated between {COPRA.targetLow.toFixed(1)} %
              wb ↔ {AW_DRY} and {COPRA.dangerAt.toFixed(1)} % wb ↔ {AW_GATE}. Surface and mid-core dry fastest; a
              compacted base and the wet core hold moisture far longer.
            </p>
          </section>

          <section className="panel">
            <div className="panel-head compact">
              <div>
                <h2>Depth bands at day {day.toFixed(2)}</h2>
                <p>Modelled moisture at each band depth. No live reading is used.</p>
              </div>
            </div>
            <table className="sim-table">
              <thead>
                <tr>
                  <th>Band</th>
                  <th>Moisture</th>
                  <th>aw</th>
                  <th>Status</th>
                  <th className="sim-hide">What it means</th>
                </tr>
              </thead>
              <tbody>
                {bands.map(({ spec, mc }) => {
                  const status = statusFor(mode, mc);
                  return (
                    <tr key={spec.id} className={spec.id === "core" ? "sim-core-row" : ""}>
                      <td>
                        <span className="sim-band">
                          <i className="sim-dot" style={{ background: spec.color }} />
                          <span>
                            <b>{spec.label}</b>
                            <small>{spec.depthCm} cm deep</small>
                          </span>
                        </span>
                      </td>
                      <td className="sim-num">{mc.toFixed(1)}%</td>
                      <td className="sim-num">{moistureToAw(mc).toFixed(2)}</td>
                      <td>
                        <span className={`status-chip ${status}`}>
                          {status === "GREEN" ? "OK" : status === "WATCH" ? "WATCH" : "OVER"}
                        </span>
                      </td>
                      <td className="sim-hide sim-note">{bandNote(spec, status, mode)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </div>

        <aside className="side">
          <section className="panel sim-controls" aria-label="Simulation controls">
            <div className="panel-head compact">
              <div>
                <h2>Simulation controls</h2>
                <p>The demo runs at {speed} simulated hours per real second.</p>
              </div>
            </div>

            <div className="sim-run-row">
              <button className="btn btn-primary sim-run" onClick={() => setRunning(!running)}>
                {running ? "Pause" : "Run"}
              </button>
              <label className="sim-speed">
                <span className="sim-speed-label">Speed</span>
                <select value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
                  {SPEEDS.map((value) => (
                    <option key={value} value={value}>
                      {value} h / s
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn btn-ghost" onClick={resetRun}>
                Reset run
              </button>
            </div>

            <p className="sim-label">Jump the drying clock</p>
            <div className="sim-presets">
              {JUMP_DAYS.map((value) => (
                <button
                  key={value}
                  className={Math.abs(day - value) < 0.05 ? "active" : ""}
                  onClick={() => setDay(value)}
                >
                  day {value}
                </button>
              ))}
            </div>

            <p className="sim-label">
              Lattice size <span>{simNodes.length} spheres</span>
            </p>
            <Stepper
              label="Columns"
              value={size.cols}
              min={SIZE_LIMITS.cols[0]}
              max={SIZE_LIMITS.cols[1]}
              onChange={(next) => resize("cols", next)}
            />
            <Stepper
              label="Rows"
              value={size.rows}
              min={SIZE_LIMITS.rows[0]}
              max={SIZE_LIMITS.rows[1]}
              onChange={(next) => resize("rows", next)}
            />
            <Stepper
              label="Layers"
              value={size.layers}
              min={SIZE_LIMITS.layers[0]}
              max={SIZE_LIMITS.layers[1]}
              onChange={(next) => resize("layers", next)}
            />
            <p className="fineprint">Resizing keeps the drying run and any turned pockets.</p>

            <div className="sim-row">
              <div>
                <strong>Firmware crop mode</strong>
                <small>One sphere, two crops — thresholds swap on the hub.</small>
              </div>
              <div className="mode-switch sim-mode" role="group" aria-label="Simulated crop mode">
                <button className={mode === "copra" ? "active" : ""} onClick={() => onMode("copra")}>
                  Copra
                </button>
                <button className={mode === "peat" ? "active" : ""} onClick={() => onMode("peat")}>
                  Coco peat
                </button>
              </div>
            </div>

            <div className="sim-row">
              <div>
                <strong>Rake safety timer</strong>
                <small>A turned pocket that has not dropped 0.5 pp re-alerts after 20 seconds.</small>
              </div>
              <span className="pill green">Armed</span>
            </div>

            <div className="sim-row">
              <div>
                <strong>Backhaul</strong>
                <small>{offline ? "Wi-Fi pulled · local log only" : "Wi-Fi up · log mirroring"}</small>
              </div>
              <button className="btn btn-ghost" onClick={() => setOffline(!offline)}>
                {offline ? "Restore Wi-Fi" : "Pull the Wi-Fi"}
              </button>
            </div>
          </section>

          <section className="panel controls" aria-label="Model inputs">
            <h2>Heap and air</h2>
            <p className="fineprint">The model inputs behind the lattice. Results update as you move a slider.</p>

            <label className="slider-label" htmlFor="sim-initial">
              <span>Starting wet-pocket moisture</span>
              <b>{initial.toFixed(1)}% wb</b>
            </label>
            <input
              id="sim-initial"
              type="range"
              min={14}
              max={24}
              step={0.2}
              value={initial}
              onChange={(event) => setInitial(Number(event.target.value))}
            />
            <div className="range-ends">
              <span>14% · borderline</span>
              <span>24% · fresh heap</span>
            </div>

            <label className="slider-label" htmlFor="sim-temp">
              <span>Ambient temperature</span>
              <b>{temp} °C</b>
            </label>
            <input
              id="sim-temp"
              type="range"
              min={22}
              max={38}
              step={1}
              value={temp}
              onChange={(event) => setTemp(Number(event.target.value))}
            />
            <div className="range-ends">
              <span>22 °C · bump off</span>
              <span>38 °C · bump off</span>
            </div>

            <label className="slider-label" htmlFor="sim-rh">
              <span>Ambient relative humidity</span>
              <b>{rh}% RH</b>
            </label>
            <input
              id="sim-rh"
              type="range"
              min={45}
              max={90}
              step={1}
              value={rh}
              onChange={(event) => setRh(Number(event.target.value))}
            />
            <div className="range-ends">
              <span>45% · dry shed</span>
              <span>90% · humid shed</span>
            </div>

            <label className="slider-label" htmlFor="sim-day">
              <span>Simulated day</span>
              <b>{day.toFixed(2)} days</b>
            </label>
            <input
              id="sim-day"
              type="range"
              min={0}
              max={DAYS_MAX}
              step={0.05}
              value={day}
              onChange={(event) => setDay(Number(event.target.value))}
            />
            <div className="range-ends">
              <span>Loaded</span>
              <span>Day {DAYS_MAX}</span>
            </div>

            <button
              className="btn btn-ghost full sim-reset"
              onClick={() => {
                setInitial(DEFAULTS.initial);
                setTemp(DEFAULTS.temp);
                setRh(DEFAULTS.rh);
                setDay(DEFAULTS.day);
                setTurned([]);
                setSelected("");
              }}
            >
              Reset model inputs
            </button>
          </section>

          <section className="panel" aria-label="Simulated totem">
            <div className="panel-head compact">
              <h2>Yard totem</h2>
              <span className={`pill ${totem.color === "RED" ? "red" : totem.color === "ORANGE" ? "amber" : "green"}`}>
                {totem.color}
              </span>
            </div>
            <div className="sim-totem">
              <i
                className="sim-totem-lamp"
                style={{ background: totem.color === "RED" ? "#96291f" : totem.color === "ORANGE" ? "#8e5b0b" : "#2b6a4f" }}
              />
              <span>
                <b>
                  {alerts.length} of {simNodes.length} spheres alerting · {counts.RED} over · {counts.WATCH} watch
                </b>
                <small>
                  What this yard&apos;s speaker and lamp would do. Turned pockets drop out of the alert list, like the
                  live demo.
                </small>
              </span>
            </div>
          </section>

          <section className="panel" aria-label="Model limits">
            <h2>What the model does</h2>
            <ul className="ticks sim-list">
              <li>Four depth bands, each with its own drying time constant</li>
              <li>Water activity from the two corroborated copra anchors</li>
              <li>
                Risk gate needs aw &gt; {AW_GATE} <i>and</i> a temperature inside the 22–38 °C window
              </li>
            </ul>
            <h2 className="sim-subhead">What it does not do</h2>
            <ul className="crosses sim-list">
              <li>No sensor reading, calibration or field data involved</li>
              <li>Not an aflatoxin prediction or a “time to danger” countdown</li>
              <li>Ignores airflow, compaction, bulk density and heap shape</li>
              <li>Holds temperature constant for the whole run</li>
            </ul>
            <p className="fineprint">Simulation only. The lab is the legal instrument; this panel is for exploring the model.</p>
          </section>
        </aside>
      </div>
    </div>
  );
}
