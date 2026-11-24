import { useState } from "react";
import {
  thresholds,
  type BatchMeta,
  type CollectionSource,
  type CollectionSummary,
  type Mode,
  type SphereNode,
  type TotemCommand,
  type Zone,
} from "../data";
import type { DemoAction } from "../api";
import CrystalLattice, { nodeLayer, nodeState, nodeWord, type Layer, type NodeState } from "./CrystalLattice";
import DemoPanel from "./DemoPanel";
import RecoveryPanel from "./RecoveryPanel";

interface Props {
  batch: BatchMeta;
  zones: Zone[];
  nodes: SphereNode[];
  totem: TotemCommand;
  collection: CollectionSummary;
  mode: Mode;
  frame: number;
  risk: number;
  selected: string;
  onSelect: (id: string) => void;
  onFrame: (n: number) => void;
  onOpenExporter: () => void;
  onDemo: (action: DemoAction) => void;
  demoBusy: boolean;
  collectBusy: boolean;
  onCollect: (id: string, source: CollectionSource) => void;
  onDemoCollect: () => void;
  onResetCollection: () => void;
}

const LAYERS: Array<{ id: Layer; label: string; hint: string }> = [
  { id: "all", label: "All layers", hint: "30 spheres" },
  { id: "surface", label: "Surface", hint: "~12 cm" },
  { id: "mid", label: "Mid-core", hint: "~35 cm" },
  { id: "bottom", label: "Bottom", hint: "~75 cm" },
];

const LEGEND: Array<{ state: NodeState; label: string; color: string }> = [
  { state: "stable", label: "Stable", color: "#22C55E" },
  { state: "risk", label: "Needs raking", color: "#F97316" },
  { state: "critical", label: "Critical", color: "#EF4444" },
  { state: "drying", label: "Raked · drying", color: "#EAB308" },
];

const STATE_TONE: Record<NodeState, string> = {
  stable: "green",
  risk: "amber",
  critical: "red",
  drying: "yellow",
};

function nodeAction(node: SphereNode, mode: Mode): string {
  const state = nodeState(node);
  if (state === "stable") return "Inside the safe band. No action needed; the gateway checks again in 15 minutes.";
  if (state === "drying") {
    return "Raked. The alert is paused and the totem is clear; this sphere turns green once it dries into the safe band.";
  }
  if (state === "critical") {
    return mode === "copra"
      ? "Rake this pocket now. It is past the 12% action line and the totem is red."
      : "Rake this pocket now. It is past the 18% export line and the totem is red.";
  }
  return "Turn this heap to break the pocket. If it is not raked, the totem stays orange.";
}

function RiskGauge({ value }: { value: number }) {
  const r = 54;
  const c = 2 * Math.PI * r;
  const offset = c - (value / 100) * c;
  const tone = value >= 65 ? "red" : value >= 35 ? "amber" : "green";
  return (
    <div className={`gauge ${tone}`}>
      <svg viewBox="0 0 140 140" aria-hidden="true">
        <circle cx="70" cy="70" r={r} className="gauge-track" />
        <circle cx="70" cy="70" r={r} className="gauge-fill" strokeDasharray={c} strokeDashoffset={offset} />
      </svg>
      <div className="gauge-text">
        <strong>{value}</strong>
        <span>/ 100</span>
      </div>
    </div>
  );
}

export default function YardView({
  batch,
  zones,
  nodes,
  totem,
  collection,
  mode,
  frame,
  risk,
  selected,
  onSelect,
  onFrame,
  onOpenExporter,
  onDemo,
  demoBusy,
  collectBusy,
  onCollect,
  onDemoCollect,
  onResetCollection,
}: Props) {
  const [layer, setLayer] = useState<Layer>("all");
  const critical = nodes.filter((n) => n.riskLevel === "CRITICAL" && !n.raked);
  const risky = nodes.filter((n) => n.riskLevel === "RISK" && !n.raked);
  const drying = nodes.filter((n) => n.raked);
  const alertZones = [...new Set([...critical, ...risky].map((n) => n.zone))];
  const tone = totem.color === "RED" ? "red" : totem.color === "ORANGE" ? "watch" : "ok";

  const activeNode = nodes.find((n) => n.id === selected) ?? nodes[0];
  const activeZone = zones.find((z) => z.id === activeNode.zone) ?? zones[0];
  const activeState = nodeState(activeNode);
  const { targetLow, targetHigh } = thresholds(mode);

  const visible = layer === "all" ? nodes : nodes.filter((n) => nodeLayer(n) === layer);
  const visibleZones = new Set(visible.map((n) => n.zone)).size;

  function changeLayer(next: Layer) {
    setLayer(next);
    const stillVisible = nodes.some((n) => n.id === selected && (next === "all" || nodeLayer(n) === next));
    if (!stillVisible) {
      const first = next === "all" ? nodes[0] : nodes.find((n) => nodeLayer(n) === next);
      if (first) onSelect(first.id);
    }
  }

  const bannerTitle = critical.length
    ? `Critical pocket in ${alertZones.join(", ")} — rake now`
    : risky.length
      ? `${risky.length} spheres in ${alertZones.join(", ")} need raking`
      : drying.length
        ? `${drying.length} spheres raked and drying — alerts paused`
        : "Heap drying on curve — all 30 spheres stable";

  const bannerBody = critical.length
    ? `${critical[0].moisture.toFixed(1)}% wb in ${critical[0].zone}. The yard totem is red and the siren is on.`
    : risky.length
      ? `The yard totem is orange. Each unraked pocket pulses; raked spheres turn yellow while they dry.`
      : drying.length
        ? "Raked pockets stay yellow — or solid red at critical — until moisture falls back into the safe band."
        : `All nine zones are inside the safe band. The totem is green and the gateway checks again in 15 minutes.`;

  return (
    <div className="view">
      <div className="section-head">
        <div>
          <p className="eyebrow">
            {batch.yard} · {mode === "copra" ? "Copra mode" : "Coco peat mode"}
          </p>
          <h1>Thirty spheres in one crystal lattice.</h1>
          <p className="lede">
            Orbit the heap, tap a sphere, and read its depth. Bonds brighten around a pocket that needs raking, and the
            yard totem mirrors the same alert in the yard.
          </p>
        </div>
        <div className="head-meta">
          <span className="batch-chip">{batch.id}</span>
          <span className="muted">Batch day 3 · 72 of 96 snapshots</span>
        </div>
      </div>

      <div className={`banner ${tone}`} role="status">
        <div className="banner-icon" aria-hidden="true">
          {tone === "red" ? "!" : tone === "watch" ? "◐" : "✓"}
        </div>
        <div>
          <strong>{bannerTitle}</strong>
          <span>{bannerBody}</span>
        </div>
        {alertZones.length ? (
          <button className="btn btn-ghost light" onClick={() => onSelect([...critical, ...risky][0].id)}>
            Show {[...critical, ...risky][0].id}
          </button>
        ) : (
          <span className="banner-note">
            Target {targetLow}–{targetHigh}% wb
          </span>
        )}
      </div>

      <div className="yard-layout">
        <section className="panel zone-panel" aria-label="3D crystal lattice">
          <div className="panel-head">
            <div>
              <h2>Crystal lattice</h2>
              <p>5 × 2 × 3 grid · three depth layers · drag to orbit · tap to inspect</p>
            </div>
            <div className="legend">
              {LEGEND.map((item) => (
                <span key={item.state} className="legend-item">
                  <i className="legend-dot" style={{ background: item.color }} /> {item.label}
                </span>
              ))}
            </div>
          </div>

          <div className="layer-switch" role="group" aria-label="Depth layer">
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

          <div
            className="yard-canvas"
            aria-label={`3D lattice with ${visibleZones} zones and ${visible.length} spheres`}
          >
            <CrystalLattice
              nodes={nodes}
              zones={zones}
              totem={totem}
              selected={selected}
              onSelect={onSelect}
              layer={layer}
              pingedId={null}
              pingAt={null}
            />
            <span className="canvas-hint">Drag to orbit · tap a sphere to inspect</span>
            <span className={`canvas-alert totem ${totem.color.toLowerCase()}`}>
              <i className="status-dot" style={{ background: totem.color }} /> Totem {totem.color.toLowerCase()}
              {totem.alertActive ? ` · ${totem.activeAlertNodes.length} alerting` : " · clear"}
            </span>
          </div>

          <div className="scene-caption">
            <span>
              {visible.length} spheres · {visibleZones} zones · {LAYERS.find((l) => l.id === layer)?.label}
            </span>
            <span>
              {mode === "copra"
                ? "Green stable · orange unraked risk · yellow raked · red critical"
                : "Green stable · orange unraked risk · yellow raked · red export critical"}
            </span>
          </div>

          <div className={`zone-detail ${STATE_TONE[activeState]}`}>
            <div>
              <p className="eyebrow">Selected sphere</p>
              <h3>
                {activeNode.id} · {activeZone.name}
              </h3>
              <span className={`node-state-chip ${activeState}`}>{nodeWord(activeNode)}</span>
              <p>{nodeAction(activeNode, mode)}</p>
            </div>
            <dl className="detail-grid">
              <div>
                <dt>Layer</dt>
                <dd>{activeNode.layer === "MID" ? "Mid-core" : activeNode.layer === "SURFACE" ? "Surface" : "Bottom"}</dd>
              </div>
              <div>
                <dt>Moisture</dt>
                <dd>{activeNode.moisture.toFixed(1)}% wb</dd>
              </div>
              <div>
                <dt>Battery</dt>
                <dd>{activeZone.battery.toFixed(2)} V</dd>
              </div>
              <div>
                <dt>Signal</dt>
                <dd>{activeZone.rssi} dBm</dd>
              </div>
            </dl>
          </div>
        </section>

        <aside className="side">
          <section className="panel risk-panel" aria-label="Batch risk">
            <div className="panel-head compact">
              <div>
                <h2>Batch risk</h2>
                <p>Moisture × temperature × contact</p>
              </div>
              <span className={`pill ${risk >= 65 ? "red" : risk >= 35 ? "amber" : "green"}`}>
                {risk >= 65 ? "High" : risk >= 35 ? "Elevated" : "Low"}
              </span>
            </div>
            <RiskGauge value={risk} />
            <p className="risk-copy">
              {risk >= 65
                ? "Act today. A wet pocket is in contact with the heap and the risk is climbing."
                : risk >= 35
                  ? "Plan a turn. One zone is approaching the action line."
                  : "No action. Keep the current drying schedule."}
            </p>
            <div className="risk-scale">
              <span>0</span>
              <div>
                <i style={{ width: `${risk}%` }} />
              </div>
              <span>100</span>
            </div>
            <p className="fineprint">Risk index, not a countdown. Calibrate against oven-dry samples before field use.</p>
          </section>

          <RecoveryPanel
            collection={collection}
            nodes={nodes}
            busy={collectBusy}
            onCollect={onCollect}
            onDemoCollect={onDemoCollect}
            onReset={onResetCollection}
          />

          <section className="panel controls" aria-label="Demo controls">
            <h2>Demo controls</h2>
            <p className="fineprint">
              Totem now: <b>{totem.color}</b> · re-alert window {totem.realertSecs}s
            </p>
            <DemoPanel autoRealert={totem.autoRealert} busy={demoBusy} onDemo={onDemo} />

            <label className="slider-label" htmlFor="replay">
              <span>Replay batch</span>
              <b>Day {(frame / 24).toFixed(1)}</b>
            </label>
            <input
              id="replay"
              type="range"
              min={0}
              max={95}
              value={frame}
              onChange={(e) => onFrame(Number(e.target.value))}
            />
            <div className="range-ends">
              <span>Fresh · 50%</span>
              <span>Dry · 7%</span>
            </div>
          </section>

          <section className="panel gateway" aria-label="Gateway status">
            <div className="panel-head compact">
              <h2>Edge gateway</h2>
              <span className="online">
                <i className="status-dot GREEN" /> Online
              </span>
            </div>
            <dl className="gateway-grid">
              <div>
                <dt>Spheres</dt>
                <dd>30 / 30</dd>
              </div>
              <div>
                <dt>Sync</dt>
                <dd>2 min ago</dd>
              </div>
              <div>
                <dt>Mesh</dt>
                <dd>ESP-NOW LR</dd>
              </div>
              <div>
                <dt>Log</dt>
                <dd>microSD · 1.8 MB</dd>
              </div>
            </dl>
            <button className="btn btn-ghost full" onClick={onOpenExporter}>
              Open exporter portal →
            </button>
          </section>
        </aside>
      </div>
    </div>
  );
}
