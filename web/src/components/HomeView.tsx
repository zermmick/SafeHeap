import { Suspense, lazy, useEffect, useRef, useState } from "react";
import type { BatchResponse } from "../api";
import type { Layer } from "../lattice";
import type { SphereNode, TotemCommand, Zone } from "../data";
import ContourField from "./ContourField";

// One 3D module serves the hero, the story and the yard. It loads on demand.
const CrystalLattice = lazy(() => import("./CrystalLattice"));

export type HomeLoadState = "loading" | "ready" | "waking" | "error" | "empty";

interface Props {
  data: BatchResponse | null;
  loadState: HomeLoadState;
  wakeSeconds: number;
  freshSeconds: number | null;
  error: string;
  onOpenYard: () => void;
  onOpenMethod: () => void;
  onOpenRecord: () => void;
  onOpenHardware: () => void;
  onOpenWorker: () => void;
  onRetry: () => void;
}

interface StoryStep {
  id: Exclude<Layer, "all">;
  index: string;
  layer: string;
  depth: string;
  title: string;
  italic: string;
  body: string;
  facts: string[];
}

const STORY: StoryStep[] = [
  {
    id: "surface",
    index: "01",
    layer: "Surface",
    depth: "~12 cm",
    title: "The top gives up water",
    italic: "first.",
    body: "Surface spheres dry fastest. They show whether the bed is still turning moisture out, or already sealing over.",
    facts: ["9 positions", "Air, RH and four copper pads", "Works without internet"],
  },
  {
    id: "mid",
    index: "02",
    layer: "Mid-core",
    depth: "~35 cm",
    title: "The slow middle",
    italic: "holds.",
    body: "Heat and moisture move slowly through the core. A wet pocket here can sit under a dry surface and stay unseen.",
    facts: ["9 positions", "Slowest drying layer", "Carries the local risk decision"],
  },
  {
    id: "bottom",
    index: "03",
    layer: "Bottom",
    depth: "~75 cm",
    title: "The base speaks",
    italic: "last.",
    body: "Cooler and heavier, the bottom layer holds moisture longest. When the lower line lifts, the whole heap has a record.",
    facts: ["9 positions", "Read before recovery", "Stored in the signed record"],
  },
];

const DEPTH_Y: Record<Exclude<Layer, "all">, number> = { surface: 3.35, mid: 2, bottom: 0.7 };

function makeModelNodes(): SphereNode[] {
  const nodes: SphereNode[] = [];
  const layers: Array<{ layer: SphereNode["layer"]; y: number }> = [
    { layer: "SURFACE", y: 3.35 },
    { layer: "MID", y: 2 },
    { layer: "BOTTOM", y: 0.7 },
  ];
  const letters = ["A", "B", "C"];
  layers.forEach((item, layerIndex) => {
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        const zone = `${letters[row]}${col + 1}`;
        nodes.push({
          id: `${zone}-${layerIndex + 1}`,
          zone,
          layer: item.layer,
          grid: [col, row, layerIndex],
          position: [-1.5 + col * 1.5, item.y, -1.5 + row * 1.5],
          offsetM: [0, 0, 0],
          distanceM: 0,
          host: false,
          moisture: null,
          temperature: null,
          telemetry: null,
          riskLevel: "UNKNOWN",
          riskSource: "unknown",
          deviceId: null,
          bootId: null,
          seq: null,
          capturedAtMs: null,
          receivedAtMs: null,
          timestampQuality: null,
          qualityFlags: [],
          calculationVersion: null,
          simulated: false,
          raked: false,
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
  });
  return nodes;
}

function makeModelZones(): Zone[] {
  const names = [
    "North apron",
    "North ridge",
    "North-east corner",
    "West wall",
    "Centre core",
    "East wall",
    "South-west",
    "South core",
    "South-east",
  ];
  const zones: Zone[] = [];
  let index = 0;
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      zones.push({
        id: `${["A", "B", "C"][row]}${col + 1}`,
        name: names[index],
        position: [-1.5 + col * 1.5, 1.35, -1.5 + row * 1.5],
      });
      index += 1;
    }
  }
  return zones;
}

const MODEL_NODES = makeModelNodes();
const MODEL_ZONES = makeModelZones();
const MODEL_TOTEM: TotemCommand = {
  color: "GREEN",
  alertActive: false,
  activeAlertNodes: [],
  realertSecs: 7200,
  autoRealert: false,
  serverNowMs: 0,
};

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  return reduced;
}

function SceneFallback({ nodes, label }: { nodes: SphereNode[]; label?: string }) {
  const layers: Array<Exclude<Layer, "all">> = ["surface", "mid", "bottom"];
  return (
    <div className="scene-fallback" role="img" aria-label="Text plan of the 27-sphere heap">
      <span className="scene-fallback-label">{label ?? "Text plan · WebGL unavailable"}</span>
      {layers.map((layer) => {
        const inLayer = nodes.filter((node) =>
          layer === "surface" ? node.layer === "SURFACE" : layer === "mid" ? node.layer === "MID" : node.layer === "BOTTOM",
        );
        return (
          <div className="scene-fallback-row" key={layer}>
            <b>{layer}</b>
            <div>
              {inLayer.map((node) => (
                <span key={node.id} className={`fallback-dot ${node.riskLevel.toLowerCase()}`}>
                  {node.id}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function LayerGlyph({ active }: { active: Exclude<Layer, "all"> }) {
  return (
    <svg className="layer-glyph" viewBox="0 0 220 180" role="img" aria-label={`Three-layer diagram, ${active} layer highlighted`}>
      {(["surface", "mid", "bottom"] as const).map((layer, row) => (
        <g key={layer} opacity={layer === active ? 1 : 0.28}>
          {Array.from({ length: 9 }, (_, index) => {
            const col = index % 3;
            const depth = Math.floor(index / 3);
            const x = 52 + col * 54 + depth * 10;
            const y = 36 + row * 54 - depth * 12;
            return (
              <circle
                key={index}
                cx={x}
                cy={y}
                r={layer === active ? 8 : 5.5}
                fill={layer === active ? "#C4562B" : "#0B1A14"}
              />
            );
          })}
        </g>
      ))}
    </svg>
  );
}

export default function HomeView({
  data,
  loadState,
  wakeSeconds,
  freshSeconds,
  error,
  onOpenYard,
  onOpenMethod,
  onOpenRecord,
  onOpenHardware,
  onOpenWorker,
  onRetry,
}: Props) {
  const reduced = useReducedMotion();
  const storyRef = useRef<HTMLElement>(null);
  const [chapter, setChapter] = useState(0);
  const [progress, setProgress] = useState(0);
  const [exploded, setExploded] = useState(false);

  const nodes = data?.nodes ?? MODEL_NODES;
  const zones = data?.zones ?? MODEL_ZONES;
  const totem = data?.totem ?? MODEL_TOTEM;
  const isModel = !data;
  const risk = data?.risk ?? null;
  const wetNodes = nodes.filter((node) => !node.raked && (node.riskLevel === "CRITICAL" || node.riskLevel === "RISK"));
  const criticalNodes = wetNodes.filter((node) => node.riskLevel === "CRITICAL");
  const wetZones = [...new Set(wetNodes.map((node) => node.zone))];
  const wetLabel = wetZones.length ? wetZones.slice(0, 2).join(" · ") : null;
  const wetCount = wetNodes.length;
  const reporting = nodes.filter((node) => node.detected).length;

  const tone: "green" | "amber" | "red" | "unknown" =
    loadState !== "ready" || risk == null
      ? "unknown"
      : risk >= 65
        ? "red"
        : risk >= 35
          ? "amber"
          : "green";
  const toneWord = tone === "unknown" ? "Awaiting reading" : tone === "red" ? "Critical" : tone === "amber" ? "On watch" : "Within band";

  const statusLine =
    loadState === "ready" && data
      ? `${risk == null ? "Risk unknown" : `Risk ${risk}`} · ${
          wetZones.length === 0 ? "no zone on watch" : `${wetZones.length} zone${wetZones.length === 1 ? "" : "s"} on watch`
        } · updated ${freshSeconds ?? 0}s ago`
      : loadState === "waking"
        ? `Waking the yard · ${wakeSeconds}s elapsed`
        : loadState === "loading"
          ? "Connecting to the yard"
          : loadState === "empty"
            ? "No batches yet"
            : loadState === "error"
              ? "Yard offline · no readings shown"
              : "Waiting for the yard";

  useEffect(() => {
    if (reduced) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const element = storyRef.current;
      if (!element) return;
      const rect = element.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      const travel = Math.max(1, element.offsetHeight - window.innerHeight);
      const next = Math.min(1, Math.max(0, (window.scrollY - top) / travel));
      setProgress(next);
      setChapter(next >= 0.999 ? 2 : Math.min(2, Math.floor(next * 3)));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [reduced]);

  const activeStep = STORY[chapter];
  const batchLabel = data ? `${data.batch.id} · ${data.mode === "copra" ? "Copra" : "Coco peat"}` : "Awaiting batch";
  const topAnnotation = isModel
    ? { label: "27 sensing points", sub: "Method model · no live values" }
    : { label: `${nodes.length} sensing points`, sub: `${reporting} reporting · 3 layers` };
  const wetAnnotation = !data
    ? { label: "Awaiting readings", sub: "No wet pocket shown until data arrives" }
    : wetCount > 0
      ? {
          label: `Wet front · ${wetLabel ?? wetZones[0]}`,
          sub: `${wetCount} sphere${wetCount === 1 ? "" : "s"} past watch line${criticalNodes.length ? ` · ${criticalNodes.length} critical` : ""}`,
        }
      : { label: "No active wet pocket", sub: "All reported positions inside the prototype band" };
  const totemAnnotation = data
    ? { label: `Totem · ${totem.color}`, sub: "Local hub preview · web app does not drive it" }
    : { label: "Local alarm on hub", sub: "Web app does not drive the alarm" };

  return (
    <div className="home">
      <header className="home-nav">
        <a className="home-brand" href="#top" aria-label="SafeHeap, back to top">
          <svg viewBox="0 0 40 40" className="brand-mark" aria-hidden="true">
            <path d="M20 2.5 35.2 11.2v17.6L20 37.5 4.8 28.8V11.2Z" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <circle cx="14" cy="16.5" r="2" fill="currentColor" />
            <circle cx="26" cy="16.5" r="2" fill="currentColor" />
            <circle cx="20" cy="25.5" r="2" fill="currentColor" />
            <path d="M14 16.5h12M14 16.5l6 9M26 16.5l-6 9" fill="none" stroke="currentColor" strokeWidth="1" opacity=".55" />
          </svg>
          <span>SafeHeap</span>
        </a>
        <nav className="home-links" aria-label="Site sections">
          <button onClick={onOpenYard}>Yard</button>
          <a href="#how">How it works</a>
          <button onClick={onOpenRecord}>Record</button>
          <button onClick={onOpenHardware}>Register</button>
        </nav>
        <button className="home-nav-cta" onClick={onOpenYard}>
          Open live yard <span aria-hidden="true">↗</span>
        </button>
      </header>

      <section className="hero" id="top" aria-labelledby="hero-title">
        <ContourField />
        <div className="hero-inner">
          <div className="hero-copy">
            <p className="hero-eyebrow">SAFEHEAP · COPRA MOISTURE &amp; SPOILAGE CONTROL</p>
            <h1 id="hero-title" className="hero-title">
              <span className="hero-title-mask"><span>See inside the heap</span></span>
              <em className="hero-title-mask"><span>before it turns.</span></em>
            </h1>
            <p className="hero-body">
              A living map of moisture and heat inside every layer of the heap, with a risk call made at the yard.
            </p>
            <div className="hero-actions">
              <button className="btn btn-solid" onClick={onOpenYard}>
                Open the live yard <span aria-hidden="true">→</span>
              </button>
              <button className="btn btn-line" onClick={onOpenMethod}>
                Read the method
              </button>
            </div>
            <div className={`hero-status ${tone}`} role="status" aria-live="polite">
              <i aria-hidden="true" />
              <span>{statusLine}</span>
              {loadState === "waking" && (
                <button type="button" className="hero-retry" onClick={onRetry}>Retry</button>
              )}
              {loadState === "error" && (
                <button type="button" className="hero-retry" onClick={onRetry}>Retry</button>
              )}
            </div>
            {loadState === "error" && error ? <p className="hero-error">{error}</p> : null}
          </div>

          <div className="hero-visual" aria-label="Live 3D heap cutaway">
            <span className="hero-ghost" aria-hidden="true">Moisture</span>
            <svg className="hero-moisture-line" viewBox="0 0 1440 900" preserveAspectRatio="none" aria-hidden="true">
              <path d="M0 598 C 250 556, 430 602, 686 548 S 1130 470, 1440 524" />
              <path className="hero-line-run" pathLength={100} d="M0 598 C 250 556, 430 602, 686 548 S 1130 470, 1440 524" />
              <circle cx="1118" cy="489" r="4.5" />
            </svg>

            <div className="hero-stage">
              <div className="hero-stage-head">
                <span className="stage-tag"><i aria-hidden="true" />{isModel ? "Method cutaway" : "Live cutaway"}</span>
                <span className="stage-meta">{batchLabel}</span>
              </div>

              <div className="hero-canvas">
                <Suspense fallback={<SceneFallback nodes={nodes} label={isModel ? "Loading the method cutaway…" : "Loading the heap…"} />}>
                  <CrystalLattice
                    nodes={nodes}
                    zones={zones}
                    totem={totem}
                    selected=""
                    onSelect={() => undefined}
                    layer="all"
                    pingedId={null}
                    pingAt={null}
                    resetView={0}
                    viewMode={exploded ? "exploded" : "whole"}
                    autoRotate={!reduced}
                    pointerTilt
                    showMoistureLine
                    showTotem={!isModel}
                    showLabels={false}
                    sceneVariant="hero"
                  />
                </Suspense>
                <div className="hero-dial" aria-hidden="true">
                  <svg viewBox="0 0 600 600">
                    <circle cx="300" cy="300" r="282" />
                    <circle cx="300" cy="300" r="206" />
                    <g>
                      {Array.from({ length: 72 }, (_, index) => {
                        const angle = (index / 72) * Math.PI * 2;
                        const major = index % 6 === 0;
                        const inner = major ? 252 : 264;
                        return (
                          <line
                            key={index}
                            x1={300 + Math.cos(angle) * inner}
                            y1={300 + Math.sin(angle) * inner}
                            x2={300 + Math.cos(angle) * 274}
                            y2={300 + Math.sin(angle) * 274}
                          />
                        );
                      })}
                    </g>
                    <circle className="dial-accent" cx="300" cy="18" r="4.5" />
                  </svg>
                </div>
              </div>

              <div className="hero-anno anno-top">
                <b>{topAnnotation.label}</b>
                <span>{topAnnotation.sub}</span>
              </div>
              <div className={`hero-anno anno-wet ${wetCount && data ? (criticalNodes.length ? "red" : "amber") : ""}`}>
                <b>{wetAnnotation.label}</b>
                <span>{wetAnnotation.sub}</span>
              </div>
              <div className="hero-anno anno-totem">
                <b>{totemAnnotation.label}</b>
                <span>{totemAnnotation.sub}</span>
              </div>

              <div className="hero-stage-controls">
                <span className={`hero-live-pill ${tone}`}>
                  <i aria-hidden="true" />
                  {risk == null ? "Risk —" : `Risk ${risk}`} <small>{toneWord}</small>
                </span>
                <button
                  type="button"
                  className={`explode-btn ${exploded ? "is-on" : ""}`}
                  onClick={() => setExploded((value) => !value)}
                  aria-pressed={exploded}
                >
                  {exploded ? "Close layers" : "Explode layers"}
                </button>
              </div>

              <div className="hero-stage-foot">
                <span>Drag to orbit</span>
                <span>3 × 3 × 3 lattice</span>
                <span>Prototype bands</span>
              </div>
            </div>
          </div>
        </div>
        <div className="hero-scroll-cue" aria-hidden="true">
          <span>Scroll</span>
          <i />
        </div>
      </section>

      <div className="hero-ticker" aria-hidden="true">
        <div className="hero-ticker-track">
          {[0, 1].map((copy) => (
            <div className="hero-ticker-group" key={copy}>
              {["See inside the heap", "27 sensing points", "Surface · 12 cm", "Mid-core · 35 cm", "Bottom · 75 cm", "Prototype bands", "Signed at the edge", "No reading beats a stale reading"].map((item) => (
                <span key={item}><i />{item}</span>
              ))}
            </div>
          ))}
        </div>
      </div>

      {reduced ? (
        <section className="home-story is-reduced" id="how" ref={storyRef} aria-labelledby="story-title">
          <div className="section-inner">
            <header className="story-head">
              <span className="eyebrow">02 / INSIDE THE HEAP</span>
              <h2 id="story-title">Three layers. <em>One line.</em></h2>
            </header>
            <div className="story-static-grid">
              {STORY.map((step) => (
                <article className="story-static-card" key={step.id}>
                  <span className="story-index">{step.index}</span>
                  <LayerGlyph active={step.id} />
                  <div>
                    <span className="story-depth">{step.layer} · {step.depth}</span>
                    <h3>{step.title} <em>{step.italic}</em></h3>
                    <p>{step.body}</p>
                    <ul>
                      {step.facts.map((fact) => <li key={fact}>{fact}</li>)}
                    </ul>
                  </div>
                </article>
              ))}
            </div>
            <button className="btn btn-solid story-static-cta" onClick={onOpenYard}>
              Open the live yard <span aria-hidden="true">→</span>
            </button>
          </div>
        </section>
      ) : (
        <section className="home-story" id="how" ref={storyRef} aria-label="How the heap dries, layer by layer">
          <div className="story-pin">
            <div className="story-stage">
              <div className="story-stage-head">
                <span className="stage-tag"><i aria-hidden="true" />Layer {activeStep.index} / 03</span>
                <span className="stage-meta">{activeStep.layer} · {activeStep.depth}</span>
              </div>
              <div className="story-canvas">
                <Suspense fallback={<SceneFallback nodes={nodes} label="Loading layer view…" />}>
                  <CrystalLattice
                    nodes={nodes}
                    zones={zones}
                    totem={totem}
                    selected=""
                    onSelect={() => undefined}
                    layer="all"
                    pingedId={null}
                    pingAt={null}
                    resetView={0}
                    viewMode="whole"
                    autoRotate={false}
                    pointerTilt
                    storyLayer={activeStep.id}
                    showMoistureLine
                    showTotem={!isModel}
                    showLabels={false}
                    sceneVariant="story"
                  />
                </Suspense>
              </div>
              <div className="story-line-readout">
                <span className="story-line-label">Moisture line</span>
                <strong>{activeStep.layer} · {DEPTH_Y[activeStep.id].toFixed(1)} scene units</strong>
              </div>
              <div className="story-depth-rail" aria-hidden="true">
                {STORY.map((step) => (
                  <span key={step.id} className={step.id === activeStep.id ? "active" : ""}>{step.depth}</span>
                ))}
              </div>
            </div>

            <div className="story-panel">
              <span className="eyebrow">02 / HOW IT WORKS</span>
              <div className="story-steps">
                {STORY.map((step, index) => (
                  <article
                    key={step.id}
                    className={`story-step ${index === chapter ? "is-active" : ""} ${index < chapter ? "is-past" : ""}`}
                    aria-hidden={index !== chapter}
                  >
                    <span className="story-step-index">{step.index} <i /> 03</span>
                    <span className="story-depth">{step.layer} · {step.depth}</span>
                    <h2>{step.title} <em>{step.italic}</em></h2>
                    <p>{step.body}</p>
                    <ul>
                      {step.facts.map((fact) => <li key={fact}>{fact}</li>)}
                    </ul>
                    {index === STORY.length - 1 && (
                      <button className="btn btn-solid story-cta" onClick={onOpenYard}>
                        Open the live yard <span aria-hidden="true">→</span>
                      </button>
                    )}
                  </article>
                ))}
              </div>
              <div className="story-progress" aria-hidden="true">
                <div className="story-progress-track"><i style={{ width: `${progress * 100}%` }} /></div>
                <div className="story-progress-ticks">
                  {STORY.map((step, index) => (
                    <span key={step.id} className={index <= chapter ? "active" : ""}>{step.index}</span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      <footer className="home-tail">
        <div className="section-inner home-tail-inner">
          <div>
            <span className="eyebrow">SAFEHEAP / FIELD RECORD</span>
            <p>Process record, not an aflatoxin test. Prototype bands need field validation.</p>
          </div>
          <nav aria-label="Product links">
            <button onClick={onOpenRecord}>Record</button>
            <button onClick={onOpenHardware}>Register hardware</button>
            <button onClick={onOpenWorker}>Worker kiosk</button>
            <button onClick={onOpenMethod}>Method</button>
          </nav>
        </div>
      </footer>
    </div>
  );
}
