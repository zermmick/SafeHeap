import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { nodeLayer, nodeLayerLabel, nodeState, type Layer } from "../lattice";
import DemoPanel from "./DemoPanel";
import type { DemoAction } from "../api";
import type { SphereNode, TotemCommand, Zone } from "../data";

// The totem view opens after the data arrives, so the 3D scene loads on demand
// without slowing the first paint of the yard.
const CrystalLattice = lazy(() => import("./CrystalLattice"));

export interface PingFlash {
  id: string;
  simulated: boolean;
  at: number;
}

interface Props {
  nodes: SphereNode[];
  zones: Zone[];
  totem: TotemCommand;
  selected: string;
  onSelect: (id: string) => void;
  onRake: (id: string) => void;
  onPing: (id: string) => void;
  onDemo: (action: DemoAction) => void;
  demoBusy: boolean;
  demoEnabled: boolean;
  ping: PingFlash | null;
  onExit: () => void;
}

const LAYERS: Array<{ id: Layer; label: string; hint: string }> = [
  { id: "all", label: "ALL", hint: "Every layer" },
  { id: "surface", label: "TOP", hint: "12 cm" },
  { id: "mid", label: "MIDDLE", hint: "35 cm" },
  { id: "bottom", label: "BOTTOM", hint: "75 cm" },
];

function RakeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M5 3v11" />
      <path d="M2 14h9" />
      <path d="M3 14v5M6.5 14v5M10 14v5" />
      <path d="M16 5l5 5M21 5l-5 5" />
    </svg>
  );
}

function BellIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M12 3a5 5 0 0 0-5 5v4l-2 3h14l-2-3V8a5 5 0 0 0-5-5Z" />
      <path d="M10 18a2 2 0 0 0 4 0" />
      <path d="M4 5 2 3M20 5l2-2" />
    </svg>
  );
}

function SirenIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
      <path d="M6 17a6 6 0 0 1 12 0Z" />
      <path d="M3 17h18M4 21h16M12 4V2M5 7 3.5 5.5M19 7l1.5-1.5" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 2.6v2.4M12 19v2.4M2.6 12H5M19 12h2.4M5.4 5.4l1.7 1.7M16.9 16.9l1.7 1.7M18.6 5.4l-1.7 1.7M7.1 16.9l-1.7 1.7" />
    </svg>
  );
}

export default function WorkerView({
  nodes,
  zones,
  totem,
  selected,
  onSelect,
  onRake,
  onPing,
  onDemo,
  demoBusy,
  demoEnabled,
  ping,
  onExit,
}: Props) {
  const [layer, setLayer] = useState<Layer>("all");
  const [drawer, setDrawer] = useState(false);

  const active = selected ? nodes.find((item) => item.id === selected) ?? null : null;
  const firstAlert = nodes.find((item) => totem.activeAlertNodes.includes(item.id));
  const node = active ?? firstAlert ?? nodes.find((item) => item.detected) ?? nodes[0];
  const status = nodeState(node);
  const needsAction = status === "risk" || status === "critical";
  const alertCount = totem.activeAlertNodes.length;
  const headline = node.simulated
    ? "SIMULATED ALERT"
    : status === "unknown"
      ? "NO DATA"
      : totem.color === "RED"
        ? `CHECK ${node.id}`
        : totem.color === "ORANGE"
          ? "WATCH"
          : "WITHIN BAND";
  const stateText = node.simulated
    ? "Simulated value"
    : status === "unknown"
      ? "Awaiting data"
      : needsAction
        ? "Past prototype line"
        : status === "drying"
          ? "Rake logged"
          : "Within band";
  // A silent yard is neutral, not green: green means a reading came in clear.
  const totemTone = status === "unknown" && !node.simulated ? "unknown" : totem.color.toLowerCase();
  const moisture = node.telemetry?.moistureWetBasisPct;

  const alertKey = totem.activeAlertNodes.join("|");
  const lastAlert = useRef("");
  useEffect(() => {
    if (alertKey === lastAlert.current) return;
    lastAlert.current = alertKey;
    if (!alertKey) return;
    const next = nodes.find((item) => totem.activeAlertNodes.includes(item.id));
    if (next) onSelect(next.id);
  }, [alertKey, nodes, totem.activeAlertNodes, onSelect]);

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onSelect("");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, onSelect]);

  function changeLayer(next: Layer) {
    setLayer(next);
    if (active && next !== "all" && nodeLayer(active) !== next) onSelect("");
  }

  const primaryAction = !active ? (
    <button className="worker-action primary" onClick={() => onSelect(node.id)}>
      <span>Inspect {node.id}</span>
    </button>
  ) : needsAction && !node.raked ? (
    <button
      className="worker-action primary alert"
      onClick={() => onRake(node.id)}
      disabled={!demoEnabled || demoBusy}
    >
      <RakeIcon />
      <span>{demoBusy ? "Saving…" : "Record raking"}</span>
    </button>
  ) : (
    <button
      className="worker-action primary"
      onClick={() => onPing(node.id)}
      disabled={!demoEnabled}
    >
      <BellIcon />
      <span>Find sphere</span>
    </button>
  );

  return (
    <div className="view worker-view">
      <header className="worker-top">
        <div>
          <span className="eyebrow">WORKER KIOSK</span>
          <h2>Worker <em>kiosk.</em></h2>
        </div>
        <div className="worker-top-actions">
          {demoEnabled && (
            <button className="btn btn-ghost on-dark" onClick={() => setDrawer(true)}>
              <GearIcon /> Demo
            </button>
          )}
          <button className="btn btn-ghost on-dark" onClick={onExit}>← Yard</button>
        </div>
      </header>

      <div className="worker-grid">
        <section className={`worker-hero ${totemTone}`} role="status" aria-live="polite">
          <div className="worker-lamp-row">
            <span className="worker-lamp" aria-hidden="true" />
            <span className="worker-hero-label">{totem.color === "RED" ? "RED" : totem.color === "ORANGE" ? "AMBER" : status === "unknown" ? "NO READING" : "GREEN"} · TOTEM PREVIEW</span>
            {totem.alertActive && <span className="worker-siren"><SirenIcon /></span>}
          </div>
          <h1>{headline}</h1>
          <p className="worker-sub">
            {alertCount
              ? `${alertCount} dashboard alert${alertCount > 1 ? "s" : ""}`
              : status === "unknown"
                ? "No calibrated reading"
                : "No prototype alert"}
          </p>
          <div className="worker-reading">
            <div>
              <span>Moisture</span>
              <strong>{moisture == null ? "—" : moisture.toFixed(1)}<small> % wb</small></strong>
            </div>
            <div>
              <span>State</span>
              <strong className="worker-state-word">{stateText}</strong>
            </div>
          </div>
          <div className="worker-card">
            <div className="worker-card-id">
              <span className="worker-zone">{node.id}</span>
              <span className="worker-layer">{node.zone} · {nodeLayerLabel(node)} · {nodeLayer(node)}</span>
            </div>
            <div className="worker-facts">
              <span>Temp <b>{node.telemetry?.temperatureC == null ? "—" : `${node.telemetry.temperatureC.toFixed(1)} °C`}</b></span>
              <span>Battery <b>{node.telemetry?.batteryV == null ? "—" : `${node.telemetry.batteryV.toFixed(2)} V`}</b></span>
              <span>From host <b>{node.distanceM === 0 ? "origin" : `${(node.distanceM * 100).toFixed(0)} cm`}</b></span>
            </div>
          </div>
          <p className="worker-hint">
            {node.simulated
              ? "Simulated value. Not a physical heap reading."
              : status === "unknown"
                ? "Unknown is not safe. Check the sphere and hub."
                : "Prototype bands. Verify with a calibrated meter."}
          </p>
          <ol className="worker-steps" aria-label="What to do next">
            {(needsAction && !node.raked
              ? [`Check the sphere ID: ${node.id}.`, "Rake this pocket, then log it here.", "Verify with a calibrated meter."]
              : status === "unknown"
                ? [`Find sphere ${node.id} in the heap.`, "Check that the hub has power and a signal.", "Do not treat a silent sphere as safe."]
                : ["No rake needed right now.", "Keep the sphere in place until recovery.", "Log recovery when it leaves the heap."]
            ).map((line, index) => (
              <li key={line}>
                <b>{index + 1}</b>
                <span>{line}</span>
              </li>
            ))}
          </ol>
        </section>

        <section className="worker-stage" aria-label="Worker totem view">
          <div className="worker-canvas">
            <Suspense fallback={<div className="lattice-fallback">Loading the totem view…</div>}>
              <CrystalLattice
                nodes={nodes}
                zones={zones}
                totem={totem}
                selected={active ? selected : ""}
                onSelect={onSelect}
                layer={layer}
                pingedId={ping?.id ?? null}
                pingAt={ping?.at ?? null}
                pointerTilt
                showMoistureLine
                sceneVariant="yard"
              />
            </Suspense>
            <span className="canvas-hint">
              {active ? "Tap again or press Esc" : "Tap a sphere"}
            </span>
            {active && (
              <button className="worker-reset" onClick={() => onSelect("")}>← Heap</button>
            )}
          </div>
          <div className="worker-layers" role="group" aria-label="Depth layer">
            {LAYERS.map((item) => (
              <button
                key={item.id}
                className={layer === item.id ? "active" : ""}
                onClick={() => changeLayer(item.id)}
                aria-pressed={layer === item.id}
              >
                {item.label}
                <small>{item.hint}</small>
              </button>
            ))}
          </div>
        </section>
      </div>

      <div className="worker-dock">
        {primaryAction}
        <button
          className="worker-action secondary"
          onClick={() => onPing(node.id)}
          disabled={!demoEnabled || !active || !needsAction}
          title={!active ? "Inspect the sphere first" : undefined}
        >
          <BellIcon />
          <span>Find sphere</span>
        </button>
        <p className="worker-foot-note" role="status">
          {!demoEnabled
            ? "Hardware commands off."
            : ping && ping.id === node.id
              ? ping.simulated
                ? `Find-me sent for ${node.id} · screen only`
                : `Buzzer and LED active on ${node.id}`
              : needsAction && active
                ? "Raking does not switch off the physical alarm."
                : "Find-me needs hub and sphere firmware."}
        </p>
      </div>

      {drawer && (
        <div className="demo-drawer" role="dialog" aria-modal="true" aria-label="Demo simulator" onClick={() => setDrawer(false)}>
          <div className="demo-sheet" onClick={(event) => event.stopPropagation()}>
            <header>
              <div>
                <span className="eyebrow">DEMO</span>
                <h2>Demo controls</h2>
              </div>
              <button className="btn btn-ghost" onClick={() => setDrawer(false)} autoFocus>Close ✕</button>
            </header>
            <p className="fineprint">Simulated dashboard states only.</p>
            <DemoPanel autoRealert={totem.autoRealert} busy={demoBusy} onDemo={onDemo} />
            <p className="fineprint">Totem {totem.color} · {totem.realertSecs}s re-alert · {zones.length} zones</p>
          </div>
        </div>
      )}
    </div>
  );
}
