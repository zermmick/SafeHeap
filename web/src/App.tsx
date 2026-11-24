import { useEffect, useState } from "react";
import {
  collectNode,
  fetchBatch,
  health,
  pingNode,
  rakeNode,
  runDemo,
  type BatchResponse,
  type DemoAction,
} from "./api";
import type { CollectionSource, Mode } from "./data";
import YardView from "./components/YardView";
import WorkerView, { type PingFlash } from "./components/WorkerView";
import ExporterView from "./components/ExporterView";
import MethodView from "./components/MethodView";
import Certificate from "./components/Certificate";

type Tab = "yard" | "worker" | "exporter" | "method";
type LoadState = "loading" | "ready" | "error";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "yard", label: "Yard monitor" },
  { id: "worker", label: "Worker tab" },
  { id: "exporter", label: "Exporter portal" },
  { id: "method", label: "How it works" },
];

const POLL_MS = 4000;

export default function App() {
  const [tab, setTab] = useState<Tab>("yard");
  const [mode, setMode] = useState<Mode>("copra");
  const [frame, setFrame] = useState(72);
  const [selected, setSelected] = useState("C2-1");
  const [certOpen, setCertOpen] = useState(false);
  const [data, setData] = useState<BatchResponse | null>(null);
  const [storage, setStorage] = useState<"mongodb" | "local-json" | "unavailable" | "unknown">("unknown");
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [demoBusy, setDemoBusy] = useState(false);
  const [collectBusy, setCollectBusy] = useState(false);
  const [ping, setPing] = useState<PingFlash | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoadState("loading");
    setError("");

    Promise.all([fetchBatch(mode, controller.signal), health(controller.signal)])
      .then(([next, status]) => {
        setData(next);
        setStorage(status.storage);
        setLoadState("ready");
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Could not reach the API");
        setLoadState("error");
      });

    return () => controller.abort();
  }, [mode, attempt]);

  // The Rust watchdog can clear a stale raked flag on its own, so poll the heap.
  useEffect(() => {
    const timer = window.setInterval(() => {
      fetchBatch(mode)
        .then(setData)
        .catch(() => {
          // The next attempt or the polling tick retries.
        });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [mode]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      health()
        .then((status) => setStorage(status.storage))
        .catch(() => setStorage("unavailable"));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  async function handleRake(id: string) {
    setDemoBusy(true);
    try {
      const result = await rakeNode(id, mode);
      setData((prev) =>
        prev
          ? {
              ...prev,
              nodes: prev.nodes.map((node) => (node.id === result.node.id ? result.node : node)),
              totem: result.totem,
            }
          : prev,
      );
      setSelected(id);
    } catch {
      setAttempt((n) => n + 1);
    } finally {
      setDemoBusy(false);
    }
  }

  async function handlePing(id: string) {
    try {
      const result = await pingNode(id);
      setPing({ id, simulated: result.simulated, at: Date.now() });
    } catch {
      setPing({ id, simulated: true, at: Date.now() });
    }
  }

  async function handleCollect(id: string, source: CollectionSource) {
    setCollectBusy(true);
    try {
      const result = await collectNode(id, mode, source);
      setData((prev) =>
        prev
          ? {
              ...prev,
              nodes: prev.nodes.map((node) => (node.id === result.node.id ? result.node : node)),
              collection: result.collection,
              totem: result.totem,
            }
          : prev,
      );
      setSelected(id);
    } catch {
      setAttempt((n) => n + 1);
    } finally {
      setCollectBusy(false);
    }
  }

  async function handleCollectionDemo(action: "collect" | "reset-collection") {
    setCollectBusy(true);
    try {
      await runDemo(action, mode);
      setAttempt((n) => n + 1);
    } catch {
      setError("The collection demo could not reach the API");
    } finally {
      setCollectBusy(false);
    }
  }

  async function handleDemo(action: DemoAction) {
    setDemoBusy(true);
    try {
      await runDemo(action, mode);
      setAttempt((n) => n + 1);
    } catch {
      setError("The demo action could not reach the API");
    } finally {
      setDemoBusy(false);
    }
  }

  const statusLabel =
    loadState === "ready"
      ? storage === "mongodb"
        ? "API + Atlas live"
        : storage === "local-json"
          ? "API + local storage"
          : storage === "unavailable"
            ? "Storage offline"
            : "API live"
      : loadState === "loading"
        ? "Syncing"
        : "API offline";
  const statusTone =
    loadState === "loading"
      ? "WATCH"
      : loadState === "error" || storage === "unavailable"
        ? "RED"
        : storage === "local-json"
          ? "WATCH"
          : "GREEN";

  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to content
      </a>

      <header className="topbar">
        <div className="topbar-inner">
          <button className="brand" onClick={() => setTab("yard")} aria-label="SafeHeap home">
            <svg viewBox="0 0 40 40" className="brand-mark" aria-hidden="true">
              <path d="M20 2.5 35.2 11.2v17.6L20 37.5 4.8 28.8V11.2Z" fill="none" stroke="currentColor" strokeWidth="2" />
              <circle cx="14" cy="17" r="2.1" fill="currentColor" />
              <circle cx="26" cy="17" r="2.1" fill="currentColor" />
              <circle cx="20" cy="26" r="2.1" fill="currentColor" />
            </svg>
            <span>
              <strong>SafeHeap</strong>
              <small>biomass intelligence</small>
            </span>
          </button>

          <nav className="tabs" aria-label="Prototype views">
            {TABS.map((t) => (
              <button
                key={t.id}
                className={tab === t.id ? "tab active" : "tab"}
                onClick={() => setTab(t.id)}
                aria-current={tab === t.id ? "page" : undefined}
              >
                {t.label}
              </button>
            ))}
          </nav>

          <div className="top-actions">
            <span className={`demo-pill ${loadState}`} title="API and database health">
              <span
                className={`status-dot ${statusTone}`}
              />
              {statusLabel}
            </span>
            <div className="mode-switch" role="group" aria-label="Crop mode">
              <button className={mode === "copra" ? "active" : ""} onClick={() => setMode("copra")}>
                Copra
              </button>
              <button className={mode === "peat" ? "active" : ""} onClick={() => setMode("peat")}>
                Coco peat
              </button>
            </div>
          </div>
        </div>
      </header>

      <main id="main">
        {loadState === "error" && (
          <div className="view">
            <section className="panel state-panel" role="alert">
              <p className="eyebrow">API unavailable</p>
              <h1>The yard board cannot reach the Rust service.</h1>
              <p className="lede">
                Start the API with <code>cargo run --manifest-path server/Cargo.toml</code>, then retry. The UI reads
                batches from <code>/api/batches/:id</code> and never ships hard-coded readings.
              </p>
              <p className="state-error">{error}</p>
              <div className="state-actions">
                <button className="btn btn-primary" onClick={() => setAttempt((n) => n + 1)}>
                  Retry connection
                </button>
                <button className="btn btn-ghost" onClick={() => setTab("method")}>
                  Read how it works
                </button>
              </div>
            </section>
          </div>
        )}

        {loadState !== "error" && !data && (
          <div className="view">
            <section className="panel state-panel" aria-live="polite">
              <p className="eyebrow">Connecting</p>
              <h1>Loading the batch from the edge API.</h1>
              <p className="lede">Fetching the crystal lattice, drying curve and chain head from the Rust service.</p>
              <div className="loading-bar">
                <i />
              </div>
            </section>
          </div>
        )}

        {data && loadState !== "error" && (
          <>
            {tab === "yard" && (
              <YardView
                batch={data.batch}
                zones={data.zones}
                nodes={data.nodes}
                totem={data.totem}
                collection={data.collection}
                mode={mode}
                frame={frame}
                risk={data.risk}
                selected={selected}
                onSelect={setSelected}
                onFrame={setFrame}
                onOpenExporter={() => setTab("exporter")}
                onDemo={handleDemo}
                demoBusy={demoBusy}
                collectBusy={collectBusy}
                onCollect={handleCollect}
                onDemoCollect={() => handleCollectionDemo("collect")}
                onResetCollection={() => handleCollectionDemo("reset-collection")}
              />
            )}
            {tab === "worker" && (
              <WorkerView
                nodes={data.nodes}
                zones={data.zones}
                totem={data.totem}
                selected={selected}
                onSelect={setSelected}
                onRake={handleRake}
                onPing={handlePing}
                onDemo={handleDemo}
                demoBusy={demoBusy}
                ping={ping}
              />
            )}
            {tab === "exporter" && (
              <ExporterView
                batch={data.batch}
                zones={data.zones}
                curve={data.curve}
                mode={mode}
                frame={frame}
                risk={data.risk}
                onOpenCertificate={() => setCertOpen(true)}
              />
            )}
            {tab === "method" && <MethodView mode={mode} />}
          </>
        )}
      </main>

      <footer className="footer">
        <span>SafeHeap prototype · Pollachi pilot</span>
        <span>Rust API + TypeScript UI · process record, not a laboratory aflatoxin test</span>
      </footer>

      {certOpen && data && (
        <Certificate
          batch={data.batch}
          zones={data.zones}
          mode={mode}
          risk={data.risk}
          onClose={() => setCertOpen(false)}
        />
      )}
    </div>
  );
}
