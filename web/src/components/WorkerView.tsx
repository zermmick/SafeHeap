import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { nodeLayer, nodeLayerLabel, nodeState, type Layer } from "../lattice";
import DemoPanel from "./DemoPanel";
import type { DemoAction } from "../api";
import type { SphereNode, TotemCommand, Zone } from "../data";

// The totem view opens after the data arrives, so the 3D scene can load on
// demand without slowing the first paint of the yard.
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

  // Keep the cleared selection distinct from "nothing chosen yet". Falling back
  // to the first sphere used to re-select it, so the camera could never pull out.
  const active = selected ? nodes.find((item) => item.id === selected) ?? null : null;
  // Open on a sphere that is actually reporting, not the first lattice slot:
  // an unchecked slot used to make the kiosk screen read "waiting" during a
  // demo even when other spheres had data.
  const firstAlert = nodes.find((item) => totem.activeAlertNodes.includes(item.id));
  const node = active ?? firstAlert ?? nodes.find((item) => item.detected) ?? nodes[0];
  const status = nodeState(node);
  const needsAction = status === "risk" || status === "critical";
  const alertCount = totem.activeAlertNodes.length;
  const headline =
    node.simulated
      ? "Simulated alert preview"
      : status === "unknown"
      ? "Waiting for sensor data"
      : totem.color === "RED"
        ? "Check the reported reading"
        : totem.color === "ORANGE"
          ? "Prototype watch"
          : "No reported alert";
  const stateText =
    node.simulated
      ? "Simulated data only"
      : status === "unknown"
        ? "Awaiting moisture data"
        : needsAction
          ? "Prototype threshold crossed"
          : status === "drying"
            ? "Rake action recorded"
            : "Within prototype band";
  // A silent yard is neutral, not green: green means a reading came in clear.
  const totemTone = status === "unknown" && !node.simulated ? "idle" : totem.color.toLowerCase();

  // Follow a *new* alert once, instead of re-selecting on every poll. Otherwise
  // clearing the selection is immediately undone while the totem is alerting.
  const alertKey = totem.activeAlertNodes.join("|");
  const lastAlert = useRef("");
  useEffect(() => {
    if (alertKey === lastAlert.current) return;
    lastAlert.current = alertKey;
    if (!alertKey) return;
    const next = nodes.find((item) => totem.activeAlertNodes.includes(item.id));
    if (next) onSelect(next.id);
  }, [alertKey, nodes, totem.activeAlertNodes, onSelect]);

  // Escape always returns the camera to the full yard.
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

  return (
    <div className="view worker-view">
      <div className={`worker-totem ${totemTone}`} role="status" aria-live="polite">
        <div className="worker-totem-main">
          <span className="worker-lamp" aria-hidden="true" />
          <h1>{headline}</h1>
          {totem.alertActive && (
            <span className="worker-siren">
              <SirenIcon />
            </span>
          )}
        </div>
        <div className="worker-totem-sub">
          <strong>
            {alertCount
              ? `${alertCount} dashboard alert${alertCount > 1 ? "s" : ""} · review source data`
              : status === "unknown"
                ? "No calibrated moisture reading for this ball"
                : "No reported prototype alert"}
          </strong>
        </div>
      </div>

      <div className="worker-canvas">
        <Suspense fallback={<div className="lattice-fallback">Loading the totem view…</div>}>
          <CrystalLattice
            nodes={nodes}
            zones={zones}
            totem={totem}
            selected={selected}
            onSelect={onSelect}
            layer={layer}
            pingedId={ping?.id ?? null}
            pingAt={ping?.at ?? null}
          />
        </Suspense>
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
        {active && (
          <button className="worker-reset" onClick={() => onSelect("")}>
            ← Reset view
          </button>
        )}
      </div>

      <div className="worker-dock">
        <div className="worker-card">
          <div className="worker-card-id">
            <span className="worker-zone">{node.id}</span>
            <span className="worker-layer">{node.zone} · {nodeLayerLabel(node)}</span>
          </div>
          <span className={`worker-state ${status}`}>{stateText}</span>
        </div>

        <div className="worker-actions">
          <button
            className="worker-action primary"
            onClick={() => onRake(node.id)}
            disabled={!demoEnabled || !active || !needsAction || demoBusy}
          >
            <RakeIcon />
            <span>{node.raked ? "Raked — drying" : "Record raking"}</span>
          </button>
          <button
            className="worker-action secondary"
            onClick={() => onPing(node.id)}
            disabled={!demoEnabled || !active}
          >
            <BellIcon />
            <span>Find ball (buzzer / LED)</span>
          </button>
          <button className="worker-action secondary" onClick={onExit}>
            <span>← Back to yard</span>
          </button>
          <div className="worker-foot">
            <p className="worker-hint">
              {!demoEnabled
                ? "Hardware commands are switched off on this deployment; the totem still shows the stored readings."
                : ping && ping.id === node.id
                  ? ping.simulated
                    ? `Find-me sent for ${node.id} · gateway offline, shown on screen`
                    : `Buzzer and LED on ${node.id} are active`
                  : needsAction
                    ? "This button records that you turned this heap; it does not activate hardware."
                    : "Find-me commands need the ESP32 hub and sphere firmware to reach a physical buzzer or LED."}
            </p>
            {demoEnabled && (
              <button className="worker-demo" onClick={() => setDrawer(true)}>
                <GearIcon />
                Demo controls
              </button>
            )}
          </div>
        </div>
      </div>

      {drawer && (
        <div className="demo-drawer" role="dialog" aria-label="Demo simulator" onClick={() => setDrawer(false)}>
          <div className="demo-sheet" onClick={(event) => event.stopPropagation()}>
            <header>
              <h2>Demo simulator</h2>
              <button className="demo-close" onClick={() => setDrawer(false)}>
                Close
              </button>
            </header>
            <p className="fineprint">Hidden from the worker view. For the hackathon walkthrough only.</p>
            <DemoPanel autoRealert={totem.autoRealert} busy={demoBusy} onDemo={onDemo} />
            <p className="fineprint">
              Totem {totem.color} · re-alert window {totem.realertSecs}s · sphere layer filter {nodeLayer(node)}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
