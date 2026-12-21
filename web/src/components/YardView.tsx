import { Suspense, lazy, useEffect, useState } from "react";
import {
  thresholds,
  type BatchCounts,
  type BatchMeta,
  type CollectionSource,
  type CollectionSummary,
  type GatewayState,
  type LiveNode,
  type LiveYard,
  type MeshGeometry,
  type Mode,
  type ReadingHistory,
  type SphereNode,
  type TotemCommand,
  type Zone,
} from "../data";
import type { BatchSummary, DemoAction } from "../api";
import { meshBonds, nodeLayer, nodeState, nodeWord, type Layer, type NodeState } from "../lattice";
import DemoPanel from "./DemoPanel";
import LiveHardwarePanel from "./LiveHardwarePanel";
import RecoveryPanel from "./RecoveryPanel";
import Sparkline from "./Sparkline";
import AnimatedNumber from "./AnimatedNumber";
import FieldConsole, { type ConsoleEvent, type ConsoleTone } from "./FieldConsole";

// Three.js is the heaviest dependency. It loads only when the yard needs it,
// after the paper UI, headings and verdict have painted.
const CrystalLattice = lazy(() => import("./CrystalLattice"));
type ViewMode = "whole" | "exploded" | "cutaway";
type Drawer = "live" | "recovery" | null;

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
  history: ReadingHistory | null;
  updatedAt: number | null;
  live: LiveYard | null;
  onLivePing: (nodeId: string) => void;
  livePingBusy: boolean;
  onLiveRecalibrate: () => void;
  liveRecalBusy: boolean;
  recalNotice: string;
  demoEnabled: boolean;
  mode: Mode;
  risk: number | null;
  selected: string;
  onSelect: (id: string) => void;
  onOpenExporter: () => void;
  onOpenWorker: (id: string) => void;
  onDemo: (action: DemoAction) => void;
  demoBusy: boolean;
  onRake: (id: string) => void;
  collectBusy: boolean;
  onCollect: (id: string, source: CollectionSource) => void;
  onDemoCollect: () => void;
  onResetCollection: () => void;
  events: ConsoleEvent[];
  onEvent: (text: string, tone?: ConsoleTone) => void;
}

function layerOptions(nodes: SphereNode[]): Array<{ id: Layer; label: string; hint: string }> {
  const count = (id: Layer) => nodes.filter((n) => id === "all" || nodeLayer(n) === id).length;
  return [
    { id: "all", label: "All", hint: `${count("all")}` },
    { id: "surface", label: "Top", hint: `${count("surface")}` },
    { id: "mid", label: "Middle", hint: `${count("mid")}` },
    { id: "bottom", label: "Bottom", hint: `${count("bottom")}` },
  ];
}

const STATE_TONE: Record<NodeState, string> = {
  unknown: "unknown",
  stable: "green",
  risk: "amber",
  critical: "red",
  drying: "yellow",
};

function timeSince(ms: number | null): string {
  if (!ms) return "no packet yet";
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

function nodeAction(node: SphereNode, mode: Mode): string {
  const state = nodeState(node);
  if (node.simulated) return "Simulated value. Not a sensor reading.";
  if (state === "unknown") return "No calibrated reading yet.";
  if (state === "stable") return "Inside the prototype target band.";
  if (state === "drying") return "Rake logged. This web app does not drive the alarm.";
  if (state === "critical") {
    return mode === "copra" ? "Above the prototype 12% line. Verify the reading." : "Outside the prototype 14–18% band. Verify the reading.";
  }
  return "Past the prototype watch line. Verify the reading.";
}

function fallbackTone(node: SphereNode): string {
  const state = nodeState(node);
  if (state === "stable") return "is-green";
  if (state === "critical") return "is-red";
  if (state === "risk") return "is-amber";
  if (state === "drying") return "is-yellow";
  return "is-unknown";
}

/** Static, readable yard plan used when the visitor prefers reduced motion. */
function StaticYardPlan({
  nodes,
  selected,
  onSelect,
}: {
  nodes: SphereNode[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  const xs = nodes.map((node) => node.position[0]);
  const zs = nodes.map((node) => node.position[2]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const spanX = Math.max(1, maxX - minX);
  const spanZ = Math.max(1, maxZ - minZ);
  return (
    <div className="static-yard" role="group" aria-label="Static heap plan. Select a sphere to inspect it.">
      <div className="static-yard-grid" aria-hidden="true" />
      {[...nodes]
        .sort((a, b) => a.position[1] - b.position[1])
        .map((node) => {
          const left = 12 + ((node.position[0] - minX) / spanX) * 76;
          const top = 70 - ((node.position[2] - minZ) / spanZ) * 48 + (node.position[1] - 1.2) * 4;
          const wet = !node.raked && (node.riskLevel === "CRITICAL" || node.riskLevel === "RISK");
          return (
            <button
              key={node.id}
              type="button"
              className={`static-pearl ${fallbackTone(node)} ${selected === node.id ? "selected" : ""} ${wet ? "wet" : ""}`}
              style={{ left: `${left}%`, top: `${top}%` }}
              onClick={() => onSelect(selected === node.id ? "" : node.id)}
              aria-pressed={selected === node.id}
              aria-label={`${node.id}, ${nodeWord(node)}${
                node.telemetry?.moistureWetBasisPct != null
                  ? `, ${node.telemetry.moistureWetBasisPct.toFixed(1)} percent wet basis`
                  : ""
              }`}
            >
              <i aria-hidden="true" />
              <span>{node.id}</span>
            </button>
          );
        })}
      <span className="static-yard-caption">Static plan · motion reduced</span>
    </div>
  );
}

export default function YardView({
  batch,
  zones,
  nodes,
  totem,
  collection,
  counts,
  gateway,
  mesh,
  history,
  updatedAt,
  live,
  onLivePing,
  livePingBusy,
  onLiveRecalibrate,
  liveRecalBusy,
  recalNotice,
  demoEnabled,
  mode,
  risk,
  selected,
  onSelect,
  onOpenExporter,
  onOpenWorker,
  onDemo,
  demoBusy,
  onRake,
  collectBusy,
  onCollect,
  onDemoCollect,
  onResetCollection,
  events,
  onEvent,
}: Props) {
  const [layer, setLayer] = useState<Layer>("all");
  const [yardSource, setYardSource] = useState<"plan" | "live">("plan");
  const [viewMode, setViewMode] = useState<ViewMode>("whole");
  const [hovering, setHovering] = useState(false);
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [resetView, setResetView] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [focusPoint, setFocusPoint] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  const liveNodes = live?.nodes ?? [];
  const liveActive = liveNodes.length > 0;
  const showLive = liveActive && yardSource === "live";
  const showPlan = !showLive;
  const liveStale = liveNodes.filter((node) => node.stale).length;
  const liveCritical = liveNodes.filter((node) => !node.stale && node.latest.riskLevel === "CRITICAL");
  const liveRisky = liveNodes.filter((node) => !node.stale && node.latest.riskLevel === "RISK");
  const liveWettest = liveNodes.reduce<LiveNode | null>((best, node) => {
    const value = node.latest.moistureWetBasisPct;
    if (value == null) return best;
    const bestValue = best?.latest.moistureWetBasisPct;
    return bestValue == null || value > bestValue ? node : best;
  }, null);
  const meshFixed = liveNodes.filter((node) => node.posSource === "mesh").length;
  const meshLinks = live && meshFixed > 0 ? meshBonds(live.nodes).length : 0;

  const reported = nodes.filter((n) => n.detected).length;
  const moistureReported = nodes.filter((n) => n.detected && n.telemetry?.moistureWetBasisPct != null).length;
  const wettest = nodes.reduce<SphereNode | null>((best, node) => {
    const value = node.telemetry?.moistureWetBasisPct;
    if (!node.detected || value == null) return best;
    const bestValue = best?.telemetry?.moistureWetBasisPct;
    return bestValue == null || value > bestValue ? node : best;
  }, null);
  const wettestValue = wettest?.telemetry?.moistureWetBasisPct ?? null;
  const waitingForHardware = reported === 0;
  const critical = nodes.filter((n) => (n.detected || n.simulated) && n.riskLevel === "CRITICAL" && !n.raked);
  const risky = nodes.filter((n) => (n.detected || n.simulated) && n.riskLevel === "RISK" && !n.raked);
  const drying = nodes.filter((n) => n.raked);
  const wetPocket = [...critical, ...risky];
  const wetTone = critical.length ? "red" : risky.length ? "amber" : "green";

  const activeNode = showPlan && selected ? (nodes.find((n) => n.id === selected) ?? null) : null;
  const activeLive = showLive && selected ? (liveNodes.find((n) => n.nodeId === selected) ?? null) : null;
  const activeSeries = activeNode
    ? history?.series.find((series) => series.nodeId === activeNode.id || series.nodeId === activeNode.deviceId) ?? null
    : activeLive
      ? history?.series.find((series) => series.nodeId === activeLive.nodeId) ?? null
      : null;
  const activeZone = (activeNode ? zones.find((z) => z.id === activeNode.zone) : null) ?? zones[0];
  const telemetry = activeNode?.telemetry ?? null;
  const activeState = activeNode ? nodeState(activeNode) : "unknown";
  const { targetLow, targetHigh } = thresholds(mode);
  const layers = layerOptions(nodes);
  const visible = layer === "all" ? nodes : nodes.filter((n) => nodeLayer(n) === layer);
  const visibleZones = new Set(visible.map((n) => n.zone)).size;
  const gridDims = [0, 1, 2]
    .map((axis) => Math.max(0, ...nodes.map((n) => n.grid[axis] ?? 0)) + 1)
    .join(" × ");

  const riskTone = risk == null ? "unknown" : risk >= 65 ? "red" : risk >= 35 ? "amber" : "green";
  const riskWord = risk == null ? "Unknown" : risk >= 65 ? "Critical" : risk >= 35 ? "Watch" : "Within band";
  const verdictSentence =
    risk == null
      ? "No risk reading yet."
      : critical.length
        ? `${critical.length} position${critical.length === 1 ? "" : "s"} past the critical line. Verify readings.`
        : risky.length
          ? `${risky.length} position${risky.length === 1 ? "" : "s"} past the watch line. Check the wet pocket.`
          : drying.length
            ? `${drying.length} sphere${drying.length === 1 ? " is" : "s are"} drying after raking.`
            : waitingForHardware
              ? "No sphere reporting yet."
              : "All reported positions within the prototype band.";

  const countsItems: Array<{ label: string; value: number | null }> = [
    { label: "Planned", value: counts.planned },
    { label: "Assigned", value: counts.assigned },
    { label: "Deployed", value: counts.deployed },
    { label: "Reporting", value: counts.reporting },
    { label: "Collected", value: counts.collected },
  ];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (drawer) setDrawer(null);
        else if (selected) {
          onSelect("");
          setFocusPoint(null);
          onEvent("selection cleared", "info");
        }
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "e" && yardSource === "plan") {
        setViewMode((current) => {
          const next = current === "exploded" ? "whole" : "exploded";
          onEvent(`view → ${next}`, "info");
          return next;
        });
      }
      if (key === "c" && yardSource === "plan") {
        setViewMode((current) => {
          const next = current === "cutaway" ? "whole" : "cutaway";
          onEvent(`view → ${next}`, "info");
          return next;
        });
      }
      if (key === "w" && yardSource === "plan") setViewMode("whole");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer, selected, onSelect, onEvent, yardSource]);

  useEffect(() => {
    if (drawer) {
      const previous = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = previous;
      };
    }
    return undefined;
  }, [drawer]);

  function selectSphere(id: string) {
    onSelect(id);
    if (!id) setFocusPoint(null);
    onEvent(id ? `selected ${id}` : "selection cleared", "info");
  }

  function changeLayer(next: Layer) {
    if (next === layer) return;
    setLayer(next);
    onEvent(`layer → ${next}`, "info");
    const stillVisible = nodes.some((n) => n.id === selected && (next === "all" || nodeLayer(n) === next));
    if (selected && !stillVisible) selectSphere("");
  }

  function changeView(next: ViewMode) {
    if (next === viewMode) return;
    setViewMode(next);
    onEvent(`view → ${next}`, "info");
  }

  function changeSource(next: "plan" | "live") {
    if (next === yardSource) return;
    setYardSource(next);
    setFocusPoint(null);
    selectSphere("");
    onEvent(next === "live" ? "source → live hub" : "source → heap plan", "info");
  }

  function openDrawer(next: Drawer) {
    if (!next) return;
    setDrawer(next);
    onEvent(next === "live" ? "live hardware opened" : "recovery opened", "info");
  }

  function resetCamera() {
    setResetView((value) => value + 1);
    onEvent("camera reset", "info");
  }

  function goToVerdict() {
    const element = document.getElementById("verdict-rail");
    if (!element) return;
    const top = element.getBoundingClientRect().top + window.scrollY - 72;
    window.scrollTo({ top, behavior: reducedMotion ? "auto" : "smooth" });
  }

  const stageTitle = showLive ? "Live hub" : "Heap plan";
  const stageCaption = showLive
    ? `${liveNodes.length} sphere${liveNodes.length === 1 ? "" : "s"} · ${meshFixed > 0 ? `${meshFixed} mesh fixes` : "signal estimates"}`
    : `${nodes.length} grid positions · ${gridDims} · ${(mesh.pitchM * 100).toFixed(0)} cm pitch`;

  const liveFooter = showLive
    ? liveStale === liveNodes.length
      ? `All ${liveNodes.length} live spheres are stale. No packet for more than ${Math.round((live?.staleAfterMs ?? 10_000) / 1000)} s.`
      : liveCritical.length
        ? `Live critical reading at ${liveCritical.map((node) => node.nodeId).join(", ")}. Positions come from radio estimates, not a survey.`
        : liveRisky.length
          ? `${liveRisky.length} live reading${liveRisky.length === 1 ? "" : "s"} cross the prototype watch line.`
          : `${liveNodes.length} live sphere${liveNodes.length === 1 ? "" : "s"} inside the prototype band.`
    : verdictSentence;

  return (
    <div className="view yard-view">
      <header className="page-head yard-title">
        <div>
          <span className="eyebrow">01 / FIELD WORKSPACE</span>
          <h1>Live yard<em>.</em></h1>
        </div>
        <div className="page-head-meta">
          <span>{batch.yard}</span>
          <span>{batch.id}</span>
          <span>{mode === "copra" ? "COPRA" : "COCO PEAT"} / {counts.planned} PLANNED</span>
        </div>
      </header>

      <div className="yard-grid">
        <section className="stage" aria-label="3D heap stage">
          <header className="stage-head">
            <div>
              <span className="index-mark">{showLive ? "LIVE HUB" : "HEAP"}</span>
              <h2>{stageTitle}</h2>
              <p>{stageCaption}</p>
            </div>
            <div className="stage-head-actions">
              {liveActive && (
                <div className="seg-control" role="group" aria-label="Yard source">
                  <button
                    className={yardSource === "plan" ? "active" : ""}
                    onClick={() => changeSource("plan")}
                    aria-pressed={yardSource === "plan"}
                  >
                    Plan · {nodes.length}
                  </button>
                  <button
                    className={yardSource === "live" ? "active" : ""}
                    onClick={() => changeSource("live")}
                    aria-pressed={yardSource === "live"}
                  >
                    Live hub · {liveNodes.length}
                  </button>
                </div>
              )}
              <button className="icon-btn" onClick={resetCamera} title="Reset camera view">
                Reset
              </button>
            </div>
          </header>

          {showPlan && (
            <div className="stage-toolbar">
              <div className="pill-group" role="group" aria-label="Depth layer">
                {layers.map((item) => (
                  <button
                    key={item.id}
                    className={layer === item.id ? "active" : ""}
                    onClick={() => changeLayer(item.id)}
                    aria-pressed={layer === item.id}
                  >
                    {item.label} <span>{item.hint}</span>
                  </button>
                ))}
              </div>
              <div className="pill-group" role="group" aria-label="Heap view">
                {(["whole", "exploded", "cutaway"] as ViewMode[]).map((item) => (
                  <button
                    key={item}
                    className={viewMode === item ? "active" : ""}
                    onClick={() => changeView(item)}
                    aria-pressed={viewMode === item}
                  >
                    {item === "whole" ? "Whole" : item === "exploded" ? "Exploded" : "Cutaway"}
                  </button>
                ))}
              </div>
            </div>
          )}

          {showLive && meshFixed > 0 && (
            <p className="stage-live-note">{meshLinks} radio link{meshLinks === 1 ? "" : "s"} · dashed bonds</p>
          )}

          <div
            className={`yard-canvas stage-canvas ${showPlan ? "" : "is-live"}`}
            onPointerEnter={() => setHovering(true)}
            onPointerLeave={() => setHovering(false)}
            aria-label={
              showLive
                ? `Live heap with ${liveNodes.length} spheres around the hub`
                : `3D heap with ${visibleZones} zones and ${visible.length} sensor pearls`
            }
          >
            {reducedMotion && showPlan ? (
              <StaticYardPlan nodes={visible} selected={selected} onSelect={selectSphere} />
            ) : (
              <Suspense fallback={<div className="lattice-fallback">Loading heap…</div>}>
                <CrystalLattice
                  nodes={nodes}
                  zones={zones}
                  totem={totem}
                  selected={selected}
                  onSelect={selectSphere}
                  layer={layer}
                  pingedId={null}
                  pingAt={null}
                  resetView={resetView}
                  live={showLive ? live : null}
                  showPlan={showPlan}
                  bondMode={meshFixed > 0 ? "discovered" : "assigned"}
                  viewMode={viewMode}
                  autoRotate={!hovering && !reducedMotion && !selected}
                  pointerTilt
                  showMoistureLine
                  sceneVariant="yard"
                  onFocusPoint={setFocusPoint}
                />
              </Suspense>
            )}

            {selected && focusPoint && (
              <svg className="focus-connector" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <path
                  d={`M ${focusPoint.x} ${focusPoint.y} C ${Math.min(92, focusPoint.x + 9)} ${focusPoint.y}, 91 ${
                    Math.min(72, Math.max(18, focusPoint.y * 0.55 + 20))
                  }, 100 ${Math.min(72, Math.max(18, focusPoint.y * 0.55 + 20))}`}
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            )}

            {showPlan && wetPocket.length > 0 && (
              <div className={`stage-chip wet ${wetTone}`}>
                <i aria-hidden="true" />
                Wet pocket · {wetPocket.length}
              </div>
            )}
            {showPlan && viewMode !== "whole" && (
              <div className="stage-chip mode">{viewMode === "exploded" ? "Exploded" : "Cutaway"}</div>
            )}

            <div className="stage-hint">
              <span>Drag to orbit</span>
              {showPlan && (
                <span className="stage-keys">
                  <kbd>E</kbd> exploded <kbd>C</kbd> cutaway <kbd>Esc</kbd> back
                </span>
              )}
            </div>

            <div className="stage-legend" aria-label="Colour legend">
              {showLive ? (
                <>
                  <span><i className="legend-dot green" /> Within band</span>
                  <span><i className="legend-dot amber" /> Watch</span>
                  <span><i className="legend-dot red" /> Critical</span>
                  <span><i className="legend-dot grey" /> Stale</span>
                </>
              ) : (
                <>
                  <span><i className="legend-dot green" /> Within band</span>
                  <span><i className="legend-dot amber" /> Watch</span>
                  <span><i className="legend-dot red" /> Critical</span>
                  <span><i className="legend-dot grey" /> No data</span>
                  <span><i className="legend-dot yellow" /> Raked</span>
                </>
              )}
            </div>
          </div>

          <p className="sr-only" id="yard-text-alt">
            {showPlan
              ? `Heap plan with ${nodes.length} grid positions in ${gridDims}, ${counts.planned} planned. ${reported} reporting, ${critical.length} past the critical line, ${risky.length} past the watch line, ${drying.length} raked.`
              : `Live hub view with ${liveNodes.length} spheres. ${liveStale} stale, ${liveCritical.length} critical, ${liveRisky.length} on watch.`}
            {activeNode
              ? ` Selected ${activeNode.id}, ${nodeWord(activeNode)}, moisture ${
                  telemetry?.moistureWetBasisPct == null ? "not reported" : `${telemetry.moistureWetBasisPct.toFixed(1)} percent wet basis`
                }.`
              : ""}
          </p>

          <footer className="stage-foot">
            <div>
              <span className="stage-foot-label">Packet</span>
              <strong>
                {showLive
                  ? timeSince(live?.lastPacketMs ?? null)
                  : gateway.receivedAtMs
                    ? timeSince(gateway.receivedAtMs)
                    : "None yet"}
              </strong>
            </div>
            <div>
              <span className="stage-foot-label">Moisture</span>
              <strong>{showLive ? `${liveNodes.length - liveStale}/${liveNodes.length} fresh` : `${moistureReported}/${collection.expected}`}</strong>
            </div>
            <div>
              <span className="stage-foot-label">Synced</span>
              <strong>{updatedAt ? timeSince(updatedAt) : "Waiting"}</strong>
            </div>
            <p>Plan slots, not surveyed positions.</p>
          </footer>
          <FieldConsole events={events} context={batch.id} />
        </section>

        <aside className="verdict-rail" id="verdict-rail" aria-label="Batch verdict and selected sphere">
          <section className={`verdict ${riskTone}`} aria-live="polite">
            <div className="rail-head">
              <span className="index-mark">VERDICT</span>
              <span className={`state-word ${riskTone}`}><i aria-hidden="true" />{riskWord}</span>
            </div>
            <div className="verdict-number">
              {risk == null ? (
                <strong className="is-empty">—</strong>
              ) : (
                <strong><AnimatedNumber value={risk} /></strong>
              )}
              <span>
                <b>/ 100</b>
                Risk index
              </span>
            </div>
            <div
              className="verdict-meter"
              role="img"
              aria-label={risk == null ? "No reported risk index" : `Reported risk index ${risk} of 100`}
            >
              <i className="zone safe" />
              <i className="zone watch" />
              <i className="zone critical" />
              {risk != null && <span style={{ left: `${Math.min(100, Math.max(0, risk))}%` }} />}
            </div>
            <div className="verdict-scale">
              <span>0</span>
              <span>35 watch</span>
              <span>65 critical</span>
              <span>100</span>
            </div>
            <p className="verdict-sentence">{showLive ? liveFooter : verdictSentence}</p>
            <p className="fineprint">Prototype bands, not a forecast. Target {targetLow}–{targetHigh}% wb.</p>
          </section>

          <section className="rail-section" aria-label="Lifecycle counts">
            <div className="rail-section-head">
              <h3>Counts</h3>
            </div>
            <dl className="count-strip">
              {countsItems.map((item) => (
                <div key={item.label}>
                  <dt>{item.label}</dt>
                  <dd className={item.value == null ? "is-empty" : ""}>{item.value == null ? "—" : item.value}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="rail-section" aria-label="Gateway and totem state">
            <div className="rail-section-head">
              <h3>Hardware</h3>
              <button className="text-btn" onClick={() => openDrawer("live")}>
                Live ↵
              </button>
            </div>
            <div className="edge-grid">
              <div>
                <span className="edge-label">Gateway</span>
                <strong>
                  <i className={`status-dot ${gateway.receivedAtMs ? "GREEN" : "WATCH"}`} />
                  {gateway.receivedAtMs ? "Upload received" : "Awaiting hub"}
                </strong>
                <small>{gateway.hubId ?? "No hub"} · {timeSince(gateway.receivedAtMs)}</small>
              </div>
              <div>
                <span className="edge-label">Totem preview</span>
                <strong>
                  <i className={`status-dot ${totem.color === "RED" ? "RED" : totem.color === "ORANGE" ? "WATCH" : "GREEN"}`} />
                  {totem.color === "RED" ? "Red" : totem.color === "ORANGE" ? "Amber" : "Green"} · {totem.alertActive ? "Alert" : "Clear"}
                </strong>
                <small>Preview · re-alert {totem.realertSecs}s</small>
              </div>
            </div>
            <p className="fineprint edge-note">Web app does not drive the siren.</p>
          </section>

          <section className={`rail-section inspect ${activeNode || activeLive ? "has-node" : ""}`} aria-label="Selected sphere">
            <div className="rail-section-head">
              <h3>{activeNode || activeLive ? "Sphere" : "Select a sphere"}</h3>
              {selected && (
                <button className="text-btn" onClick={() => selectSphere("")}>
                  Clear ✕
                </button>
              )}
            </div>

            {activeNode ? (
              <div className={`inspect-body tone-${STATE_TONE[activeState]}`}>
                <div className="inspect-title">
                  <div>
                    <span className="inspect-id">{activeNode.id}</span>
                    <small>{activeZone.id} · {activeZone.name} · {activeNode.layer === "MID" ? "Mid-core" : activeNode.layer === "SURFACE" ? "Top" : "Bottom"}</small>
                  </div>
                  <span className={`state-chip ${activeState}`}>{nodeWord(activeNode)}</span>
                </div>
                <div className="inspect-moisture">
                  {telemetry?.moistureWetBasisPct != null ? (
                    <>
                      <strong>{telemetry.moistureWetBasisPct.toFixed(1)}</strong>
                      <span>% wb</span>
                    </>
                  ) : (
                    <>
                      <strong className="is-empty">—</strong>
                      <span>% wb</span>
                    </>
                  )}
                </div>
                <dl className="inspect-facts">
                  <div><dt>Battery</dt><dd>{telemetry?.batteryV != null ? `${telemetry.batteryV.toFixed(2)} V` : "—"}</dd></div>
                  <div><dt>Signal</dt><dd>{telemetry?.rssiDbm != null ? `${telemetry.rssiDbm} dBm` : "—"}</dd></div>
                  <div><dt>Temp</dt><dd>{telemetry?.temperatureC != null ? `${telemetry.temperatureC.toFixed(1)} °C` : "—"}</dd></div>
                </dl>
                <div className="inspect-spark">
                  <span className="spark-label">History · {activeSeries?.points.length ?? 0} reports</span>
                  <Sparkline points={activeSeries?.points ?? []} mode={mode} />
                </div>
                <p className="inspect-copy">{nodeAction(activeNode, mode)}</p>
                <div className="inspect-actions">
                  {activeNode.raked ? (
                    <button className="btn btn-primary" disabled>Raked · drying</button>
                  ) : activeNode.riskLevel === "RISK" || activeNode.riskLevel === "CRITICAL" ? (
                    <button
                      className="btn btn-primary"
                      onClick={() => onRake(activeNode.id)}
                      disabled={demoBusy || !demoEnabled}
                      title={!demoEnabled ? "Demo mutations are switched off on this deployment" : undefined}
                    >
                      {demoBusy ? "Saving…" : "Record raking"}
                    </button>
                  ) : (
                    <button className="btn btn-primary" onClick={() => onOpenWorker(activeNode.id)}>
                      Worker kiosk
                    </button>
                  )}
                  <button className="btn btn-ghost" onClick={() => openDrawer("recovery")}>
                    Recovery · {collection.collected}/{collection.expected}
                  </button>
                </div>
                <details className="inspect-more">
                  <summary>Sensor detail</summary>
                  <dl className="detail-grid">
                    <div><dt>Hardware ID</dt><dd>{activeNode.deviceId ?? telemetry?.hardwareId ?? "Not reported"}</dd></div>
                    <div><dt>Boot · sequence</dt><dd>{activeNode.bootId ?? "—"} · {activeNode.seq ?? "—"}</dd></div>
                    <div><dt>Captured</dt><dd>{activeNode.capturedAtMs ? timeSince(activeNode.capturedAtMs) : "Not reported"}</dd></div>
                    <div><dt>Received</dt><dd>{activeNode.receivedAtMs ? timeSince(activeNode.receivedAtMs) : "Not reported"}</dd></div>
                    <div><dt>Timestamp quality</dt><dd>{activeNode.timestampQuality ?? "Not reported"}</dd></div>
                    <div><dt>Risk source</dt><dd>{activeNode.riskSource === "hub" ? "Hub decision" : activeNode.riskSource === "legacy" ? "Server derived" : "Unknown"}</dd></div>
                    <div><dt>Quality flags</dt><dd>{activeNode.qualityFlags.length ? activeNode.qualityFlags.join(", ") : "None"}</dd></div>
                    <div><dt>Calculation version</dt><dd>{activeNode.calculationVersion ?? "Not reported"}</dd></div>
                    <div><dt>Air RH</dt><dd>{telemetry?.humidityPct != null ? `${telemetry.humidityPct.toFixed(1)}%` : "Not reported"}</dd></div>
                    <div><dt>Water activity</dt><dd>{telemetry?.waterActivity != null ? telemetry.waterActivity.toFixed(2) : "Not reported"}</dd></div>
                    <div><dt>Pad contact</dt><dd>{telemetry?.padsContact ? `${telemetry.padsContact.filter(Boolean).length} / 4 faces` : "Not reported"}</dd></div>
                    <div><dt>Calibration</dt><dd>{telemetry?.calibrationId ?? "Not reported"}</dd></div>
                    <div><dt>Firmware</dt><dd>{telemetry?.firmwareVersion ?? "Not reported"}</dd></div>
                    <div><dt>Offset x · y · z</dt><dd>{activeNode.offsetM.map((axis) => `${axis >= 0 ? "+" : "−"}${Math.abs(Math.round(axis * 100))}`).join(" · ")} cm</dd></div>
                    <div><dt>Planned from host</dt><dd>{activeNode.distanceM === 0 ? "origin" : `${(activeNode.distanceM * 100).toFixed(0)} cm`}</dd></div>
                    <div><dt>Mesh pitch</dt><dd>{(mesh.pitchM * 100).toFixed(0)} cm · max pair {(mesh.maxPairM * 100).toFixed(0)} cm</dd></div>
                    <div><dt>Design target</dt><dd>{mesh.withinBudget ? `Within ${mesh.rangeM.toFixed(1)} m` : "Outside target"}</dd></div>
                  </dl>
                </details>
              </div>
            ) : activeLive ? (
              <div className={`inspect-body tone-${activeLive.stale ? "unknown" : activeLive.latest.riskLevel === "CRITICAL" ? "red" : activeLive.latest.riskLevel === "RISK" ? "amber" : activeLive.latest.riskLevel === "NORMAL" ? "green" : "unknown"}`}>
                <div className="inspect-title">
                  <div>
                    <span className="inspect-id">{activeLive.nodeId}</span>
                    <small>Live hub · {activeLive.distanceM == null ? "no distance" : `${(activeLive.distanceM * 100).toFixed(0)} cm from hub`}</small>
                  </div>
                  <span className={`state-chip ${activeLive.stale ? "unknown" : activeLive.latest.riskLevel === "CRITICAL" ? "critical" : activeLive.latest.riskLevel === "RISK" ? "risk" : activeLive.latest.riskLevel === "NORMAL" ? "stable" : "unknown"}`}>
                    {activeLive.stale ? "Stale packet" : activeLive.latest.riskLevel === "CRITICAL" ? "Critical" : activeLive.latest.riskLevel === "RISK" ? "Watch" : activeLive.latest.riskLevel === "NORMAL" ? "Within band" : "No decision"}
                  </span>
                </div>
                <div className="inspect-moisture">
                  {activeLive.latest.moistureWetBasisPct != null ? (
                    <>
                      <strong>{activeLive.latest.moistureWetBasisPct.toFixed(1)}</strong>
                      <span>% wb</span>
                    </>
                  ) : (
                    <>
                      <strong className="is-empty">—</strong>
                      <span>% wb</span>
                    </>
                  )}
                </div>
                <dl className="inspect-facts">
                  <div><dt>Battery</dt><dd>{activeLive.latest.batteryV != null ? `${activeLive.latest.batteryV.toFixed(2)} V` : "—"}</dd></div>
                  <div><dt>Hub signal</dt><dd>{activeLive.smoothedRssiDbm != null ? `${Math.round(activeLive.smoothedRssiDbm)} dBm` : "—"}</dd></div>
                  <div><dt>Pads</dt><dd>{activeLive.latest.activePads} / 4</dd></div>
                </dl>
                <div className="inspect-spark">
                  <span className="spark-label">History · {activeSeries?.points.length ?? 0} reports</span>
                  <Sparkline points={activeSeries?.points ?? []} mode={mode} />
                </div>
                <div className="inspect-actions">
                  <button className="btn btn-primary" onClick={() => onLivePing(activeLive.nodeId)} disabled={livePingBusy}>
                    {livePingBusy ? "Sending…" : "Find sphere"}
                  </button>
                  <button className="btn btn-ghost" onClick={() => openDrawer("live")}>Live hardware</button>
                </div>
              </div>
            ) : (
              <div className="rail-empty">
                {showPlan && wettest ? (
                  <button className="text-btn" onClick={() => selectSphere(wettest.id)}>
                    Wettest sphere · {wettest.id} ({wettestValue?.toFixed(1)}% wb) →
                  </button>
                ) : showLive && liveWettest ? (
                  <button className="text-btn" onClick={() => selectSphere(liveWettest.nodeId)}>
                    Wettest live · {liveWettest.nodeId} →
                  </button>
                ) : (
                  <p className="fineprint">No moisture reported yet.</p>
                )}
              </div>
            )}
          </section>

          <div className="rail-links">
            <button className="btn btn-ghost" onClick={() => openDrawer("live")}>Live</button>
            <button className="btn btn-ghost" onClick={() => openDrawer("recovery")}>Recovery</button>
            <button className="btn btn-solid" onClick={onOpenExporter}>Open record →</button>
          </div>
        </aside>
      </div>

      <div className={`mobile-verdict ${riskTone}`} role="status" aria-live="polite">
        <span className="mv-risk"><b>{risk ?? "—"}</b><small>risk / 100</small></span>
        <span className="mv-word"><i aria-hidden="true" />{riskWord}</span>
        <button type="button" onClick={goToVerdict}>{selected ? "Sphere details ↑" : "Verdict ↑"}</button>
      </div>

      <section className="demo-area" aria-label="Test the yard">
        <div className="demo-area-head">
          <div>
            <span className="eyebrow">TEST THE YARD</span>
            <h2>Change a state. <em>Watch the heap answer.</em></h2>
            <p>Simulated states only. These actions write to the fixture batch.</p>
          </div>
          <span className={`state-word ${totem.color === "RED" ? "red" : totem.color === "ORANGE" ? "amber" : "green"}`}>
            <i aria-hidden="true" />Totem {totem.color}
          </span>
        </div>
        {demoEnabled ? (
          <>
            <DemoPanel autoRealert={totem.autoRealert} busy={demoBusy} onDemo={onDemo} />
            <div className="demo-collection">
              <span>Recovery</span>
              <button className="btn btn-ghost" onClick={onDemoCollect} disabled={collectBusy}>Collect 3</button>
              <button className="btn btn-ghost" onClick={onResetCollection} disabled={collectBusy}>Reset collection</button>
            </div>
          </>
        ) : (
          <p className="fineprint">Demo actions are off on this deployment.</p>
        )}
      </section>

      {drawer && (
        <div className="drawer-backdrop" onClick={() => setDrawer(null)}>
          <aside
            className="drawer"
            role="dialog"
            aria-modal="true"
            aria-label={drawer === "live" ? "Live hardware" : "Sphere recovery"}
            onClick={(event) => event.stopPropagation()}
          >
            <header className="drawer-head">
              <div>
                <span className="eyebrow">{drawer === "live" ? "LIVE" : "RECOVERY"}</span>
                <h2>{drawer === "live" ? "Live hardware" : "Sphere recovery"}</h2>
              </div>
              <button className="icon-btn" onClick={() => setDrawer(null)} autoFocus>Close ✕</button>
            </header>
            <div className="drawer-body">
              {drawer === "live" ? (
                <LiveHardwarePanel
                  live={live}
                  history={history}
                  mode={mode}
                  onPing={onLivePing}
                  busy={livePingBusy}
                  onRecalibrate={onLiveRecalibrate}
                  recalBusy={liveRecalBusy}
                  recalNotice={recalNotice}
                />
              ) : (
                <RecoveryPanel
                  collection={collection}
                  nodes={nodes}
                  busy={collectBusy}
                  demoEnabled={demoEnabled}
                  onCollect={onCollect}
                />
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
