import { useEffect, useState } from "react";
import {
  thresholds,
  type BatchCounts,
  type BatchMeta,
  type CollectionSource,
  type CollectionSummary,
  type GatewayState,
  type MeshGeometry,
  type Mode,
  type SphereNode,
  type TotemCommand,
  type Zone,
} from "../data";
import type { BatchSummary, DemoAction } from "../api";
import CrystalLattice, { nodeLayer, nodeState, nodeWord, type Layer, type NodeState } from "./CrystalLattice";
import DemoPanel from "./DemoPanel";
import RecoveryPanel from "./RecoveryPanel";

interface Props {
  batch: BatchMeta;
  batches: BatchSummary[];
  selectedBatchId: string;
  onSelectBatch: (id: string) => void;
  zones: Zone[];
  nodes: SphereNode[];
  totem: TotemCommand;
  collection: CollectionSummary;
  counts: BatchCounts;
  gateway: GatewayState;
  mesh: MeshGeometry;
  updatedAt: number | null;
  mode: Mode;
  frame: number;
  risk: number | null;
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

function layerOptions(nodes: SphereNode[]): Array<{ id: Layer; label: string; hint: string }> {
  const count = (id: Layer) => nodes.filter((n) => id === "all" || nodeLayer(n) === id).length;
  return [
    { id: "all", label: "All layers", hint: `${count("all")} spheres` },
    { id: "surface", label: "Surface", hint: `${count("surface")} · ~12 cm` },
    { id: "mid", label: "Mid-core", hint: `${count("mid")} · ~35 cm` },
    { id: "bottom", label: "Bottom", hint: `${count("bottom")} · ~75 cm` },
  ];
}

const LEGEND: Array<{ state: NodeState; label: string; color: string }> = [
  { state: "unknown", label: "Awaiting data", color: "#98A2A0" },
  { state: "stable", label: "Within prototype band", color: "#22C55E" },
  { state: "risk", label: "Prototype watch", color: "#F97316" },
  { state: "critical", label: "Prototype critical", color: "#EF4444" },
  { state: "drying", label: "Raked · drying", color: "#EAB308" },
];

const STATE_TONE: Record<NodeState, string> = {
  unknown: "unknown",
  stable: "green",
  risk: "amber",
  critical: "red",
  drying: "yellow",
};

function nodeAction(node: SphereNode, mode: Mode): string {
  const state = nodeState(node);
  if (node.simulated) return "Demo-only moisture value. This is not a sensor reading and does not represent the physical heap.";
  if (state === "unknown") return "No calibrated moisture reading has reached the API for this position yet.";
  if (state === "stable") return "The latest reported moisture is inside the prototype target band. The next report depends on hub firmware.";
  if (state === "drying") {
    return "A rake action was recorded in the dashboard. Check the physical heap and later readings; the alert hardware is not connected.";
  }
  if (state === "critical") {
    return mode === "copra"
      ? "The reported value crosses the prototype 12% line. Verify with a calibrated reference and follow your field procedure."
      : "The reported value crosses the prototype 18% line. Verify with a calibrated reference and follow your field procedure.";
  }
  return "The reported value crosses the prototype watch line. Verify the reading and follow your field procedure.";
}

function RiskGauge({ value }: { value: number | null }) {
  const r = 54;
  const c = 2 * Math.PI * r;
  const offset = c - ((value ?? 0) / 100) * c;
  const tone = value == null ? "unknown" : value >= 65 ? "red" : value >= 35 ? "amber" : "green";
  return (
    <div className={`gauge ${tone}`}>
      <svg viewBox="0 0 140 140" aria-hidden="true">
        <circle cx="70" cy="70" r={r} className="gauge-track" />
        <circle cx="70" cy="70" r={r} className="gauge-fill" strokeDasharray={c} strokeDashoffset={offset} />
      </svg>
      <div className="gauge-text">
        <strong>{value ?? "—"}</strong>
        <span>{value == null ? "not reported" : "/ 100"}</span>
      </div>
    </div>
  );
}

function timeSince(ms: number | null): string {
  if (!ms) return "No sensor packets yet";
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

export default function YardView({
  batch,
  batches,
  selectedBatchId,
  onSelectBatch,
  zones,
  nodes,
  totem,
  collection,
  counts,
  gateway,
  mesh,
  updatedAt,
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
  const reported = nodes.filter((n) => n.detected).length;
  const moistureReported = nodes.filter((n) => n.detected && n.telemetry?.moistureWetBasisPct != null).length;
  const simulatedCount = nodes.filter((n) => n.simulated).length;
  const waitingForHardware = reported === 0 && simulatedCount === 0;
  const waitingForMoisture = moistureReported === 0 && simulatedCount === 0;
  const critical = nodes.filter((n) => (n.detected || n.simulated) && n.riskLevel === "CRITICAL" && !n.raked);
  const risky = nodes.filter((n) => (n.detected || n.simulated) && n.riskLevel === "RISK" && !n.raked);
  const drying = nodes.filter((n) => n.raked);
  const alertZones = [...new Set([...critical, ...risky].map((n) => n.zone))];
  const tone = waitingForMoisture ? "watch" : totem.color === "RED" ? "red" : totem.color === "ORANGE" ? "watch" : "ok";

  const activeNode = selected ? nodes.find((n) => n.id === selected) ?? null : null;
  const activeZone = (activeNode ? zones.find((z) => z.id === activeNode.zone) : null) ?? zones[0];
  const telemetry = activeNode?.telemetry ?? null;
  const activeState = activeNode ? nodeState(activeNode) : "unknown";
  const { targetLow, targetHigh } = thresholds(mode);
  const layers = layerOptions(nodes);
  // The lattice dimensions come from the nodes, so the caption follows the API.
  const gridDims = [0, 1, 2]
    .map((axis) => Math.max(0, ...nodes.map((n) => n.grid[axis] ?? 0)) + 1)
    .join(" × ");

  const visible = layer === "all" ? nodes : nodes.filter((n) => nodeLayer(n) === layer);
  const visibleZones = new Set(visible.map((n) => n.zone)).size;

  // Escape always returns to the full yard, whatever is inspected.
  useEffect(() => {
    if (!selected) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onSelect("");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, onSelect]);

  function changeLayer(next: Layer) {
    setLayer(next);
    const stillVisible = nodes.some((n) => n.id === selected && (next === "all" || nodeLayer(n) === next));
    // Never swap the inspected sphere for a different one behind the user's
    // back; if it leaves the chosen layer, go back to the full-yard view.
    if (selected && !stillVisible) onSelect("");
  }

  const bannerTitle = waitingForHardware
    ? "Waiting for the first hardware reading"
    : waitingForMoisture
      ? `${reported} device${reported === 1 ? "" : "s"} heard · waiting for moisture values`
    : critical.length
      ? `Prototype critical reading in ${alertZones.join(", ")}`
      : risky.length
        ? `${risky.length} readings in ${alertZones.join(", ")} cross the prototype watch line`
        : drying.length
          ? `${drying.length} spheres raked and drying — alerts paused`
          : `${reported} positions have reported · no reading crosses the prototype moisture lines`;

  const bannerBody = waitingForHardware
    ? "Atlas is connected, but the API has received no sphere telemetry. Environmental values shown in this prototype are sample data."
    : waitingForMoisture
      ? "Packets have reached the API, but no moisture values are available. No moisture status can be calculated yet."
    : critical.length
      ? critical[0].simulated
        ? `Demo-only moisture value in ${critical[0].zone}. The physical totem and siren are not connected.`
        : `${critical[0].moisture?.toFixed(1) ?? "A reading"}% wb reported in ${critical[0].zone}. This is a dashboard alert; the physical totem and siren are not connected.`
      : risky.length
        ? risky[0].simulated
          ? "Demo-only moisture simulation. No sensor value or physical yard alert is present."
          : "A reported reading crosses the prototype watch line. Physical yard alerts are not connected; verify the reading locally."
        : drying.length
          ? "Rake actions are recorded in the dashboard. Verify heap turning and follow-up readings in the field."
          : `${reported} sensor positions have sent data. Review readings and calibration before acting on the prototype indicators.`;

  return (
    <div className="view">
      <div className="section-head">
        <div>
          <p className="eyebrow">
            {batch.yard} · {mode === "copra" ? "Copra mode" : "Coco peat mode"}
          </p>
          <h1>See which part of the heap is drying too slowly.</h1>
          <p className="lede">
            {nodes.length} planned slots in a {gridDims} grid, at three depths (12, 35 and 75 cm). Each slot shows its
            last reported reading. No physical sphere is connected yet, so the values here are sample data.
          </p>
        </div>
        <div className="head-meta">
          {batches.length ? (
            <label className="batch-picker">
              <span>Batch</span>
              <select
                value={selectedBatchId || batch.id}
                onChange={(event) => onSelectBatch(event.target.value)}
              >
                {batches.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.demo ? "Demo fixture · Pollachi" : `${item.heap} · ${item.id}`}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="batch-chip">{batch.id}</span>
          )}
          <span className="muted">{collection.detected} reported · {collection.collected} collected · {collection.left} uncollected</span>
        </div>
      </div>

      <div className={`banner ${tone}`} role="status">
        <span className="banner-mark" aria-hidden="true" />
        <div className="banner-text">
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
              <h2>Yard lattice</h2>
              <p>
                Planned host {mesh.hostId} · {(mesh.pitchM * 100).toFixed(0)} cm pitch · {gridDims} grid · tap a
                sphere to inspect
              </p>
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
            {layers.map((item) => (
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
            <span className="canvas-hint">
              {activeNode ? "Drag to look around · tap the sphere again or press Esc to go back" : "Drag to orbit · tap a sphere to zoom in"}
            </span>
            {activeNode && (
              <div className={`inspect-hud ${STATE_TONE[activeState]}`} role="dialog" aria-label={`Inspecting sphere ${activeNode.id}`}>
                <div className="inspect-head">
                  <span className="inspect-id">{activeNode.id}</span>
                </div>
                <span className={`node-state-chip ${activeState}`}>{nodeWord(activeNode)}</span>
                <dl>
                  <div>
                    <dt>Moisture</dt>
                    <dd>{telemetry?.moistureWetBasisPct != null ? `${telemetry.moistureWetBasisPct.toFixed(1)}% wb` : "Not reported"}</dd>
                  </div>
                  <div>
                    <dt>From host</dt>
                    <dd>
                      {activeNode.distanceM === 0 ? "origin" : `${(activeNode.distanceM * 100).toFixed(0)} cm`}
                    </dd>
                  </div>
                  <div>
                    <dt>Layer</dt>
                    <dd>{activeNode.layer === "MID" ? "Mid-core" : activeNode.layer === "SURFACE" ? "Surface" : "Bottom"}</dd>
                  </div>
                  <div>
                    <dt>Zone</dt>
                    <dd>{activeZone.id} · {activeZone.name}</dd>
                  </div>
                </dl>
                <button className="inspect-back" onClick={() => onSelect("")}>
                  ← Back to yard
                </button>
              </div>
            )}
          </div>

          <div className="scene-caption">
            <span>
              {visible.length} spheres · {visibleZones} zones · {layers.find((l) => l.id === layer)?.label}
            </span>
            <span>Green within prototype band · orange watch · yellow rake recorded · red prototype critical</span>
            <span className="live-note">
              <i className={`status-dot ${waitingForMoisture ? "WATCH" : "GREEN"}`} />
              {waitingForHardware ? "No sensor packets" : `${moistureReported}/${collection.expected} moisture readings`}
              {updatedAt ? ` · API synced ${Math.max(0, Math.round((Date.now() - updatedAt) / 1000))}s ago` : ""}
            </span>
          </div>

          {activeNode && (
          <div className={`zone-detail ${STATE_TONE[activeState]}`}>
            <div>
              <p className="eyebrow">
                Selected sphere{activeNode.host ? " · planned host anchor" : ""} · {activeNode.distanceM === 0 ? "origin" : `planned ${(activeNode.distanceM * 100).toFixed(0)} cm from host`}
              </p>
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
                <dt>Hardware ID</dt>
                <dd>{activeNode.deviceId ?? telemetry?.hardwareId ?? "Not reported"}</dd>
              </div>
              <div>
                <dt>Boot · sequence</dt>
                <dd>{activeNode.bootId ?? "—"} · {activeNode.seq ?? "—"}</dd>
              </div>
              <div>
                <dt>Captured</dt>
                <dd>{timeSince(activeNode.capturedAtMs)}</dd>
              </div>
              <div>
                <dt>Received by hub</dt>
                <dd>{timeSince(activeNode.receivedAtMs)}</dd>
              </div>
              <div>
                <dt>Timestamp quality</dt>
                <dd>{activeNode.timestampQuality ?? "Not reported"}</dd>
              </div>
              <div>
                <dt>Risk source</dt>
                <dd>{activeNode.riskSource === "hub" ? "Hub decision" : activeNode.riskSource === "legacy" ? "Server derived" : "Unknown"}</dd>
              </div>
              <div>
                <dt>Quality flags</dt>
                <dd>{activeNode.qualityFlags.length ? activeNode.qualityFlags.join(", ") : "None"}</dd>
              </div>
              <div>
                <dt>Calculation version</dt>
                <dd>{activeNode.calculationVersion ?? "Not reported"}</dd>
              </div>
              <div>
                <dt>Water activity</dt>
                <dd>{telemetry?.waterActivity != null ? telemetry.waterActivity.toFixed(2) : "Not reported"}</dd>
              </div>
              <div>
                <dt>Moisture</dt>
                <dd>{telemetry?.moistureWetBasisPct != null ? `${telemetry.moistureWetBasisPct.toFixed(1)}% wb` : "Awaiting telemetry"}</dd>
              </div>
              <div>
                <dt>Temperature</dt>
                <dd>{telemetry?.temperatureC != null ? `${telemetry.temperatureC.toFixed(1)} °C` : "Not reported"}</dd>
              </div>
              <div>
                <dt>Air RH</dt>
                <dd>{telemetry?.humidityPct != null ? `${telemetry.humidityPct.toFixed(1)}%` : "Not reported"}</dd>
              </div>
              <div>
                <dt>Battery</dt>
                <dd>{telemetry?.batteryV != null ? `${telemetry.batteryV.toFixed(2)} V` : "Not reported"}</dd>
              </div>
              <div>
                <dt>Signal</dt>
                <dd>{telemetry?.rssiDbm != null ? `${telemetry.rssiDbm} dBm` : "Not reported"}</dd>
              </div>
              <div>
                <dt>Pad contact</dt>
                <dd>{telemetry?.padsContact ? `${telemetry.padsContact.filter(Boolean).length} / 4 faces` : "Not reported"}</dd>
              </div>
              <div>
                <dt>Calibration</dt>
                <dd>{telemetry?.calibrationId ?? "Not reported"}</dd>
              </div>
              <div>
                <dt>Firmware</dt>
                <dd>{telemetry?.firmwareVersion ?? "Not reported"}</dd>
              </div>
              <div>
                <dt>Offset x · y · z</dt>
                <dd>
                  {activeNode.offsetM
                    .map((axis) => `${axis >= 0 ? "+" : "−"}${Math.abs(Math.round(axis * 100))}`)
                    .join(" · ")}{" "}
                  cm
                </dd>
              </div>
              <div>
                <dt>Planned from host</dt>
                <dd>{(activeNode.distanceM * 100).toFixed(0)} cm</dd>
              </div>
              <div>
                <dt>Mesh pitch</dt>
                <dd>
                  {(mesh.pitchM * 100).toFixed(0)} cm · max {(mesh.maxPairM * 100).toFixed(0)} cm
                </dd>
              </div>
              <div>
                <dt>Planned spacing target</dt>
                <dd>
                  {mesh.withinBudget ? `Within ${mesh.rangeM.toFixed(1)} m design target` : "Outside design target"}
                </dd>
              </div>
            </dl>
          </div>
          )}

          {!activeNode && (
            <div className="zone-detail empty">
              <div>
                <p className="eyebrow">Nothing selected</p>
                <h3>Tap a sphere to zoom in on it</h3>
                <p>
                  The camera flies to the sphere you tap and its reported values open beside it. Tap the same sphere
                  again, press Esc, or use “Back to yard” to pull out — nothing else clears the selection.
                </p>
              </div>
            </div>
          )}
        </section>

        <aside className="side">
          <section className="panel risk-panel" aria-label="Batch risk">
            <div className="panel-head compact">
              <div>
                <h2>Reported edge risk index</h2>
                <p>From sphere telemetry · not validated</p>
              </div>
            </div>
            <RiskGauge value={risk} />
            <p className="risk-copy">
              {risk == null
                ? "No sphere has reported an edge risk index yet."
                : `The connected spheres report a mean edge risk index of ${risk}. Review the underlying readings and calibration before acting.`}
            </p>
            <div className="risk-scale">
              <span>0</span>
              <div>
                <i style={{ width: `${risk ?? 0}%` }} />
              </div>
              <span>100</span>
            </div>
            <p className="fineprint">Prototype indicator only. It is not a validated prediction of microbial growth or time to danger.</p>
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
              Dashboard totem preview: <b>{totem.color}</b> · re-alert setting {totem.realertSecs}s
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
              <span className={gateway.receivedAtMs ? "online" : "muted"}>
                <i className={`status-dot ${gateway.receivedAtMs ? "GREEN" : "WATCH"}`} />{" "}
                {gateway.receivedAtMs ? "Upload received" : "Awaiting hub"}
              </span>
            </div>
            <dl className="gateway-grid">
              <div>
                <dt>Reporting</dt>
                <dd>{counts.reporting} / {counts.planned}</dd>
              </div>
              <div>
                <dt>Last upload</dt>
                <dd>{timeSince(gateway.receivedAtMs)}</dd>
              </div>
              <div>
                <dt>Hub</dt>
                <dd>{gateway.hubId ?? "Not reported"}</dd>
              </div>
              <div>
                <dt>Queue</dt>
                <dd>{gateway.queueDepth ?? "Not reported"}</dd>
              </div>
              <div>
                <dt>Wi-Fi · storage</dt>
                <dd>{gateway.wifiOnline == null ? "Not reported" : gateway.wifiOnline ? "online" : "offline"} ·{" "}
                  {gateway.storageHealthy == null ? "Not reported" : gateway.storageHealthy ? "healthy" : "unhealthy"}</dd>
              </div>
              <div>
                <dt>Assigned · deployed</dt>
                <dd>{counts.assigned ?? "—"} · {counts.deployed ?? "—"}</dd>
              </div>
              <div>
                <dt>Still to recover</dt>
                <dd>{counts.stillToRecover ?? "Not recorded"}</dd>
              </div>
              <div>
                <dt>Radio</dt>
                <dd>ESP-NOW · planned</dd>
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
