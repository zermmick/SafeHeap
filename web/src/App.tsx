import { useCallback, useEffect, useRef, useState } from "react";
import {
  collectNode,
  fetchBatch,
  fetchLiveYard,
  fetchReadingHistory,
  health,
  listBatches,
  pingLiveNode,
  pingNode,
  recalibrateLiveSpheres,
  rakeNode,
  runDemo,
  type BatchResponse,
  type BatchSummary,
  type DemoAction,
} from "./api";
import type { CollectionSource, LiveYard, Mode, ReadingHistory } from "./data";
import YardView from "./components/YardView";
import WorkerView, { type PingFlash } from "./components/WorkerView";
import ExporterView from "./components/ExporterView";
import MethodView from "./components/MethodView";
import Certificate from "./components/Certificate";
import SimulationView from "./components/SimulationView";
import CustomerSetupPage from "./components/CustomerSetupPage";
import HomeView, { type HomeLoadState } from "./components/HomeView";
import BootSequence from "./components/BootSequence";
import FieldCursor from "./components/FieldCursor";
import type { ConsoleEvent, ConsoleTone } from "./components/FieldConsole";

type Tab = "home" | "yard" | "worker" | "exporter" | "hardware" | "simulation" | "method";
type LoadState = HomeLoadState;

const PRIMARY_TABS: Array<{ id: Tab; label: string; index: string }> = [
  { id: "yard", label: "Yard", index: "01" },
  { id: "hardware", label: "Register", index: "02" },
  { id: "exporter", label: "Record", index: "03" },
];

const UTILITY_TABS: Array<{ id: Tab; label: string }> = [
  { id: "worker", label: "Worker kiosk" },
  { id: "simulation", label: "Simulation" },
  { id: "method", label: "Method" },
];

const TAB_HASH: Record<Tab, string> = {
  home: "",
  yard: "yard",
  hardware: "hardware",
  exporter: "record",
  worker: "kiosk",
  simulation: "simulation",
  method: "method",
};

const POLL_MS = 4000;
/** Stored readings move slower than the latest value, so they poll slower. */
const HISTORY_POLL_MS = 15_000;
/** A sleeping free Render instance takes about a minute to answer. */
const WAKE_WINDOW_MS = 90_000;
const WAKE_RETRY_MS = 5_000;

function tabFromHash(): Tab {
  const hash = window.location.hash.replace(/^#/, "");
  if (hash === "yard") return "yard";
  if (hash === "hardware") return "hardware";
  if (hash === "record") return "exporter";
  if (hash === "kiosk") return "worker";
  if (hash === "simulation") return "simulation";
  if (hash === "method") return "method";
  return "home";
}

function riskTone(risk: number | null): ConsoleTone {
  if (risk == null) return "info";
  if (risk >= 65) return "critical";
  if (risk >= 35) return "watch";
  return "good";
}

function SafeHeapMark() {
  return (
    <svg viewBox="0 0 40 40" className="brand-mark" aria-hidden="true">
      <path d="M20 2.5 35.2 11.2v17.6L20 37.5 4.8 28.8V11.2Z" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="14" cy="16.5" r="2" fill="currentColor" />
      <circle cx="26" cy="16.5" r="2" fill="currentColor" />
      <circle cx="20" cy="25.5" r="2" fill="currentColor" />
      <path d="M14 16.5h12M14 16.5l6 9M26 16.5l-6 9" fill="none" stroke="currentColor" strokeWidth="1" opacity=".55" />
    </svg>
  );
}

function AppSkeleton() {
  return (
    <div className="view skeleton-view" aria-live="polite" aria-busy="true">
      <span className="sr-only">Opening the yard.</span>
      <div className="skeleton-title">
        <span className="sk sk-eyebrow" />
        <span className="sk sk-heading" />
      </div>
      <div className="skeleton-grid" aria-hidden="true">
        <div className="sk sk-stage" />
        <div className="skeleton-rail">
          <span className="sk sk-risk" />
          <span className="sk sk-line" />
          <span className="sk sk-block" />
        </div>
      </div>
    </div>
  );
}

function WakingState({ seconds, retry, note }: { seconds: number; retry: () => void; note: string }) {
  const clock = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <div className="view state-view">
      <section className="state-panel waking-panel" aria-live="polite">
        <div className="waking-copy">
          <span className="eyebrow">CONNECTING TO THE API</span>
          <h1>Waking the <em>yard.</em></h1>
          <p className="state-lede">
            The hosted API can take up to a minute to answer. No readings are shown until it replies.
          </p>
          <p className="state-detail waking-note">{note}</p>
          <div className="state-actions">
            <button className="btn btn-solid" onClick={retry}>Retry now</button>
            <span className="waking-elapsed" aria-label={`${seconds} seconds elapsed`}>{clock} elapsed</span>
          </div>
        </div>
        <div className="waking-art" aria-hidden="true">
          <div className="waking-layer">
            {Array.from({ length: 27 }, (_, index) => (
              <i key={index} style={{ "--i": index } as React.CSSProperties} />
            ))}
          </div>
          <div className="waking-rule"><i /></div>
          <span>27 sensing points · waiting for packets</span>
        </div>
      </section>
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [booting, setBooting] = useState(() => {
    if (tabFromHash() !== "home") return false;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    try {
      if (window.sessionStorage.getItem("safeheap_booted")) return false;
    } catch {
      // Storage can be blocked; boot is still safe to show once.
    }
    return true;
  });
  const [mode, setMode] = useState<Mode>("copra");
  const [selected, setSelected] = useState("");
  const [certOpen, setCertOpen] = useState(false);
  const [data, setData] = useState<BatchResponse | null>(null);
  const [history, setHistory] = useState<ReadingHistory | null>(null);
  const [live, setLive] = useState<LiveYard | null>(null);
  const [livePingBusy, setLivePingBusy] = useState(false);
  const [liveRecalBusy, setLiveRecalBusy] = useState(false);
  const [recalNotice, setRecalNotice] = useState("");
  const [batches, setBatches] = useState<BatchSummary[]>([]);
  const [batchId, setBatchId] = useState("");
  const knownBatchIds = useRef<Set<string>>(new Set());
  const seeded = useRef(false);
  const [storage, setStorage] = useState<"mongodb" | "local-json" | "unavailable" | "unknown">("unknown");
  const [demoEnabled, setDemoEnabled] = useState(true);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [wakeSeconds, setWakeSeconds] = useState(0);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const wakeStartedAt = useRef<number | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [collectBusy, setCollectBusy] = useState(false);
  const [ping, setPing] = useState<PingFlash | null>(null);
  const [utilityOpen, setUtilityOpen] = useState(false);
  const utilityRef = useRef<HTMLDivElement>(null);
  const scrollLineRef = useRef<HTMLElement>(null);

  // Session-only log. Nothing is seeded, persisted or invented.
  const [events, setEvents] = useState<ConsoleEvent[]>([]);
  const eventId = useRef(0);
  const logEvent = useCallback((text: string, tone: ConsoleTone = "info") => {
    eventId.current += 1;
    const event: ConsoleEvent = { id: eventId.current, at: Date.now(), text, tone };
    setEvents((previous) => [...previous.slice(-35), event]);
  }, []);
  const lastLoggedRisk = useRef<number | null | undefined>(undefined);
  const lastLoggedBatch = useRef("");
  const dataRef = useRef<BatchResponse | null>(null);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  const finishBoot = useCallback(() => {
    setBooting(false);
    try {
      window.sessionStorage.setItem("safeheap_booted", "1");
    } catch {
      // Ignore storage failures; the boot has already finished in memory.
    }
  }, []);

  // The clay reading line at the top edge draws as the page scrolls.
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const progress = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      scrollLineRef.current?.style.setProperty("transform", `scaleX(${progress.toFixed(4)})`);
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
  }, [tab, loadState, booting]);

  // Scroll reveals for headings, panels and report blocks. Reduced motion skips this.
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (!("IntersectionObserver" in window)) return;
    let observer: IntersectionObserver | null = null;
    const selector = [
      ".home .story-head",
      ".home .story-static-card",
      ".home .home-tail-inner > *",
      ".workspace .page-head",
      ".report-view .report-cover",
      ".report-view .kpi-row",
      ".report-view .record-grid > *",
      ".report-view .readings-panel",
      ".hw .hw-stepper",
      ".hw .hw-panel",
      ".method .page-head",
      ".method .method-section > .section-line-head",
      ".method .m-flow",
      ".method .m-stage",
      ".method .playground",
      ".method .method-limits",
      ".simulation .page-head",
      ".simulation .kpi-row",
      ".simulation .sim-main > .panel",
      ".simulation .side > .panel",
      ".yard-view .demo-area",
    ].join(",");
    const timer = window.setTimeout(() => {
      const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector));
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            entry.target.classList.add("is-in");
            observer?.unobserve(entry.target);
          }
        },
        { rootMargin: "0px 0px -6% 0px", threshold: 0.06 },
      );
      nodes.forEach((node, index) => {
        if (node.closest(".stage") || node.closest(".boot")) return;
        node.classList.add("fx-reveal");
        node.style.setProperty("--fx-i", String(index % 4));
        observer?.observe(node);
      });
    }, 70);
    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, [tab, loadState, booting]);

  /**
   * One yard, one selected batch. The demo fixture is the default, so an empty
   * yard on first load shows the full board. A batch registered while the tab is
   * open takes over, but a batch the visitor picked by hand is never replaced.
   */
  function adoptBatches(list: BatchSummary[]) {
    const firstList = !seeded.current;
    const added = list.find((batch) => !batch.demo && !knownBatchIds.current.has(batch.id));
    list.forEach((batch) => knownBatchIds.current.add(batch.id));
    seeded.current = true;
    setBatches(list);
    setBatchId((current) => {
      if (!current || !list.some((batch) => batch.id === current)) {
        return (list.find((batch) => batch.demo) ?? list[0])?.id ?? "";
      }
      return added && !firstList ? added.id : current;
    });
  }

  // Keep the address bar in step with the view, and keep every workspace route linkable.
  useEffect(() => {
    const hash = TAB_HASH[tab];
    if (tab === "home") {
      if (window.location.hash && window.location.hash !== "#how" && window.location.hash !== "#top") {
        window.history.replaceState(null, "", window.location.pathname);
      }
    } else if (hash && window.location.hash !== `#${hash}`) {
      window.history.replaceState(null, "", `#${hash}`);
    }
    setUtilityOpen(false);
    if (tab !== "home") window.scrollTo(0, 0);
  }, [tab]);

  useEffect(() => {
    const syncFromHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", syncFromHash);
    return () => window.removeEventListener("hashchange", syncFromHash);
  }, []);

  // The header freshness line ticks on its own without refetching.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!utilityOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (utilityRef.current && !utilityRef.current.contains(event.target as Node)) setUtilityOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setUtilityOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [utilityOpen]);

  useEffect(() => {
    const controller = new AbortController();
    if (wakeStartedAt.current === null) setLoadState("loading");
    setError("");

    (async () => {
      if (!batchId) {
        const list = await listBatches(controller.signal);
        if (!list.batches.length) {
          seeded.current = true;
          setBatches([]);
          setData(null);
          setLoadState("empty");
          return;
        }
        adoptBatches(list.batches);
        return;
      }
      const [next, status] = await Promise.all([
        fetchBatch(batchId, mode, controller.signal),
        health(controller.signal),
      ]);
      wakeStartedAt.current = null;
      setWakeSeconds(0);
      setData(next);
      setStorage(status.storage);
      setDemoEnabled(status.demoMutationsEnabled !== false);
      setUpdatedAt(Date.now());
      setLoadState("ready");
      if (next.mode !== mode) setMode(next.mode);
      if (lastLoggedBatch.current !== next.batch.id || lastLoggedRisk.current !== next.risk) {
        const first = lastLoggedBatch.current !== next.batch.id;
        lastLoggedBatch.current = next.batch.id;
        lastLoggedRisk.current = next.risk;
        if (first) logEvent(`batch ${next.batch.id} loaded · risk ${next.risk ?? "unknown"}`, riskTone(next.risk));
        else logEvent(`risk ${next.risk ?? "unknown"}`, riskTone(next.risk));
      }
    })().catch((err: unknown) => {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Could not reach the API");
      if (wakeStartedAt.current === null) wakeStartedAt.current = Date.now();
      const elapsed = Date.now() - wakeStartedAt.current;
      setWakeSeconds(Math.round(elapsed / 1000));
      if (elapsed < WAKE_WINDOW_MS) {
        setLoadState("waking");
      } else {
        wakeStartedAt.current = null;
        setLoadState("error");
      }
    });

    return () => controller.abort();
  }, [mode, attempt, batchId, logEvent]);

  useEffect(() => {
    if (loadState !== "waking") return;
    const timer = window.setTimeout(() => setAttempt((n) => n + 1), WAKE_RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [loadState, attempt]);

  useEffect(() => {
    if (loadState !== "waking") return;
    const timer = window.setInterval(() => {
      if (wakeStartedAt.current !== null) {
        setWakeSeconds(Math.round((Date.now() - wakeStartedAt.current) / 1000));
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [loadState]);

  // The Rust watchdog can clear a stale raked flag on its own, so poll the heap.
  useEffect(() => {
    if (!batchId) return;
    const timer = window.setInterval(() => {
      fetchBatch(batchId, mode)
        .then((next) => {
          const previous = dataRef.current;
          setData(next);
          setUpdatedAt(Date.now());
          setLoadState("ready");
          if (lastLoggedRisk.current !== next.risk) {
            lastLoggedRisk.current = next.risk;
            if (previous && previous.risk !== next.risk) {
              logEvent(`risk ${next.risk ?? "unknown"}`, riskTone(next.risk));
            }
          }
        })
        .catch(() => {
          // The next poll or manual retry reports the failure.
        });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [batchId, mode, logEvent]);

  // Stored readings, not just the latest value: the yard sparkline and the
  // record export use the same response.
  useEffect(() => {
    if (!batchId) {
      setHistory(null);
      return;
    }
    const controller = new AbortController();
    const load = () => {
      fetchReadingHistory(batchId, 200, controller.signal)
        .then(setHistory)
        .catch(() => {
          // The batch poll reports a dead API; missing history must not blank the yard.
        });
    };
    setHistory(null);
    load();
    const timer = window.setInterval(load, HISTORY_POLL_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [batchId]);

  // The live stream changes every couple of seconds, so it polls faster than
  // the stored batch and stays out of the batch request path.
  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      fetchLiveYard(controller.signal)
        .then(setLive)
        .catch(() => {
          // A dead API already shows in the header; live data must not blank the plan.
        });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    load();
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(load, 2_000);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, []);

  // Returning to the yard should show a batch created in Register hardware.
  useEffect(() => {
    if (tab !== "yard" && tab !== "home") return;
    const controller = new AbortController();
    listBatches(controller.signal)
      .then((list) => {
        if (list.batches.length) adoptBatches(list.batches);
      })
      .catch(() => {
        // The polling tick retries.
      });
    return () => controller.abort();
  }, [tab]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      health()
        .then((status) => {
          setStorage(status.storage);
          setDemoEnabled(status.demoMutationsEnabled !== false);
        })
        .catch(() => setStorage("unavailable"));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  function changeBatch(nextId: string) {
    if (!nextId || nextId === batchId) return;
    const next = batches.find((batch) => batch.id === nextId);
    lastLoggedRisk.current = undefined;
    logEvent(`batch → ${next ? next.heap : nextId}`, "info");
    setBatchId(nextId);
    setSelected("");
  }

  function changeMode(nextMode: Mode) {
    if (nextMode === mode) return;
    logEvent(`mode → ${nextMode === "copra" ? "copra" : "coco peat"}`, "info");
    setMode(nextMode);
    setSelected("");
  }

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
      logEvent(`raked ${id} · drying`, "watch");
    } catch {
      setAttempt((n) => n + 1);
      logEvent(`rake ${id} failed`, "critical");
    } finally {
      setDemoBusy(false);
    }
  }

  async function handleLivePing(nodeId: string) {
    setLivePingBusy(true);
    try {
      await pingLiveNode(nodeId);
      setLive(await fetchLiveYard());
      logEvent(`find-me sent · ${nodeId}`, "info");
    } catch {
      setError("The find-me ping could not reach the API");
      logEvent(`find-me failed · ${nodeId}`, "critical");
    } finally {
      setLivePingBusy(false);
    }
  }

  async function handleLiveRecalibrate() {
    setLiveRecalBusy(true);
    try {
      await recalibrateLiveSpheres("ALL");
      setRecalNotice("Recalibrating dry baselines — keep hands clear…");
      window.setTimeout(() => setRecalNotice(""), 3000);
      setLive(await fetchLiveYard());
      logEvent("recalibrate all requested", "info");
    } catch {
      setError("The recalibration command could not reach the API");
      logEvent("recalibration failed", "critical");
    } finally {
      setLiveRecalBusy(false);
    }
  }

  async function handlePing(id: string) {
    try {
      const result = await pingNode(id);
      setPing({ id, simulated: result.simulated, at: Date.now() });
      logEvent(`find-me · ${id} · ${result.simulated ? "screen only" : "buzzer and LED"}`, "info");
    } catch {
      setPing({ id, simulated: true, at: Date.now() });
      logEvent(`find-me failed · ${id}`, "critical");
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
      logEvent(`collected ${id} · ${source.toLowerCase()}`, "good");
    } catch {
      setAttempt((n) => n + 1);
      logEvent(`recovery log failed · ${id}`, "critical");
    } finally {
      setCollectBusy(false);
    }
  }

  async function handleDemo(action: DemoAction) {
    setDemoBusy(true);
    try {
      const result = await runDemo(action, mode);
      if (action === "auto") {
        setAttempt((n) => n + 1);
        logEvent(`auto re-alert → ${result.autoRealert ? "on · 20s" : "off · 2h"}`, "info");
        return;
      }
      const next = await fetchBatch(batchId, mode);
      setData(next);
      setUpdatedAt(Date.now());
      lastLoggedRisk.current = next.risk;
      if (action === "critical") {
        logEvent(`wet pocket simulated · C2 · risk ${next.risk ?? "unknown"}`, "critical");
      } else if (action === "risk") {
        logEvent(`watch band simulated · C2 · risk ${next.risk ?? "unknown"}`, "watch");
      } else if (action === "dry") {
        logEvent(`step down · risk ${next.risk ?? "unknown"}`, riskTone(next.risk));
      } else {
        logEvent(`demo · ${action} · risk ${next.risk ?? "unknown"}`, riskTone(next.risk));
      }
    } catch {
      setError("The demo action could not reach the API");
      logEvent("demo action failed", "critical");
      setAttempt((n) => n + 1);
    } finally {
      setDemoBusy(false);
    }
  }

  async function handleCollectionDemo(action: "collect" | "reset-collection") {
    setCollectBusy(true);
    try {
      await runDemo(action, mode);
      const next = await fetchBatch(batchId, mode);
      setData(next);
      setUpdatedAt(Date.now());
      lastLoggedRisk.current = next.risk;
      logEvent(
        action === "collect" ? "demo recovery · 3 spheres logged" : "demo collection reset",
        action === "collect" ? "good" : "info",
      );
    } catch {
      setError("The collection demo could not reach the API");
      logEvent("collection demo failed", "critical");
    } finally {
      setCollectBusy(false);
    }
  }

  const selectedBatch = batches.find((batch) => batch.id === batchId);
  const modeLocked = Boolean(selectedBatch && !selectedBatch.demo);
  const freshSeconds = updatedAt ? Math.max(0, Math.round((now - updatedAt) / 1000)) : null;
  const storageWord =
    storage === "mongodb"
      ? "Live API"
      : storage === "local-json"
        ? "Local demo"
        : storage === "unavailable"
          ? "Storage offline"
          : "API live";
  const freshness =
    loadState === "ready"
      ? freshSeconds == null
        ? storageWord
        : `${storageWord} · ${freshSeconds}s ago`
      : loadState === "loading"
        ? "Loading"
        : loadState === "waking"
          ? "Waking API"
          : loadState === "empty"
            ? "No batches"
            : "API offline";
  const statusTone =
    loadState === "loading" || loadState === "waking" || storage === "local-json"
      ? "WATCH"
      : loadState === "error" || storage === "unavailable"
        ? "RED"
        : loadState === "empty"
          ? "UNKNOWN"
          : "GREEN";

  function openTab(next: Tab) {
    setTab(next);
    setUtilityOpen(false);
  }

  const isHome = tab === "home";

  return (
    <div className={`app ${isHome ? "is-home" : "is-workspace"}`}>
      <a className="skip" href="#main">Skip to content</a>
      <i ref={scrollLineRef} className="scroll-line" aria-hidden="true" />
      <FieldCursor />
      {booting && <BootSequence onDone={finishBoot} />}

      {!isHome && (
        <header className="topbar">
          <div className="topbar-inner">
            <button className="brand" onClick={() => openTab("home")} aria-label="SafeHeap, open home">
              <SafeHeapMark />
              <span className="brand-word">
                <strong>SafeHeap</strong>
                <small>Heap monitor</small>
              </span>
            </button>

            <div className="top-context">
              <label className="batch-switch">
                <span>Batch</span>
                <select
                  value={batchId}
                  onChange={(event) => changeBatch(event.target.value)}
                  disabled={!batches.length}
                  aria-label="Switch batch"
                >
                  {!batches.length && <option value="">No batch loaded</option>}
                  {batches.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.demo ? "Demo fixture · Pollachi" : `${item.heap} · ${item.id}`}
                    </option>
                  ))}
                </select>
              </label>
              <div className="mode-switch" role="group" aria-label="Crop mode">
                <button
                  className={mode === "copra" ? "active" : ""}
                  onClick={() => changeMode("copra")}
                  disabled={modeLocked}
                  aria-pressed={mode === "copra"}
                  title={modeLocked ? "Crop mode comes from this batch record" : undefined}
                >
                  Copra
                </button>
                <button
                  className={mode === "peat" ? "active" : ""}
                  onClick={() => changeMode("peat")}
                  disabled={modeLocked}
                  aria-pressed={mode === "peat"}
                  title={modeLocked ? "Crop mode comes from this batch record" : undefined}
                >
                  Coco peat
                </button>
              </div>
            </div>

            <nav className="tabs" aria-label="Primary views">
              {PRIMARY_TABS.map((item) => (
                <button
                  key={item.id}
                  className={tab === item.id ? "tab active" : "tab"}
                  onClick={() => openTab(item.id)}
                  aria-current={tab === item.id ? "page" : undefined}
                >
                  <span className="tab-index">{item.index}</span>
                  {item.label}
                </button>
              ))}
            </nav>

            <div className="top-right">
              <span className="freshness" role="status" aria-live="polite" title="API and database health">
                <i className={`status-dot ${statusTone}`} />
                <span>{freshness}</span>
              </span>
              <div className="utility" ref={utilityRef}>
                <button
                  className={`utility-btn ${UTILITY_TABS.some((item) => item.id === tab) ? "active" : ""}`}
                  onClick={() => setUtilityOpen((open) => !open)}
                  aria-expanded={utilityOpen}
                  aria-haspopup="menu"
                >
                  More <span aria-hidden="true">⌄</span>
                </button>
                {utilityOpen && (
                  <div className="utility-menu" role="menu" aria-label="More views">
                    {UTILITY_TABS.map((item) => (
                      <button
                        key={item.id}
                        role="menuitem"
                        className={tab === item.id ? "active" : ""}
                        onClick={() => openTab(item.id)}
                      >
                        <b>{item.label}</b>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>
      )}

      <main id="main" tabIndex={-1}>
        {isHome && !booting && (
          <HomeView
            data={data}
            loadState={loadState}
            wakeSeconds={wakeSeconds}
            freshSeconds={freshSeconds}
            error={error}
            onOpenYard={() => openTab("yard")}
            onOpenMethod={() => openTab("method")}
            onOpenRecord={() => openTab("exporter")}
            onOpenHardware={() => openTab("hardware")}
            onOpenWorker={() => openTab("worker")}
            onRetry={() => setAttempt((n) => n + 1)}
          />
        )}

        {!isHome && tab !== "hardware" && loadState === "error" && (
          <div className="view state-view">
            <section className="state-panel offline-panel" role="alert">
              <span className="eyebrow">OFFLINE</span>
              <h1>Yard <em>offline.</em></h1>
              <p className="state-lede">No readings are shown. No value is better than a stale value.</p>
              <p className="state-detail">{error}</p>
              <div className="state-actions">
                <button className="btn btn-solid" onClick={() => setAttempt((n) => n + 1)}>Retry</button>
                <button className="btn btn-line" onClick={() => openTab("method")}>Read the method</button>
              </div>
            </section>
          </div>
        )}

        {!isHome && tab !== "hardware" && loadState === "empty" && (
          <div className="view state-view">
            <section className="state-panel empty-panel">
              <span className="eyebrow">EMPTY YARD</span>
              <h1>No batches <em>yet.</em></h1>
              <p className="state-lede">Register a batch to open the heap, or read how the system works.</p>
              <div className="state-actions">
                <button className="btn btn-solid" onClick={() => openTab("hardware")}>Register hardware</button>
                <button className="btn btn-line" onClick={() => openTab("method")}>Read the method</button>
              </div>
            </section>
          </div>
        )}

        {!isHome && tab !== "hardware" && loadState === "waking" && !data && (
          <WakingState
            seconds={wakeSeconds}
            retry={() => setAttempt((n) => n + 1)}
            note={error || "The first request is still waiting for a reply."}
          />
        )}

        {!isHome && tab !== "hardware" && loadState === "loading" && !data && <AppSkeleton />}

        {tab === "hardware" && <CustomerSetupPage embedded />}

        {data && loadState === "ready" && tab !== "hardware" && !isHome && (
          <>
            {tab === "yard" && (
              <YardView
                batch={data.batch}
                batches={batches}
                selectedBatchId={batchId}
                onSelectBatch={changeBatch}
                zones={data.zones}
                nodes={data.nodes}
                totem={data.totem}
                collection={data.collection}
                counts={data.counts}
                gateway={data.gateway}
                mesh={data.mesh}
                history={history}
                updatedAt={updatedAt}
                live={live}
                onLivePing={handleLivePing}
                livePingBusy={livePingBusy}
                onLiveRecalibrate={handleLiveRecalibrate}
                liveRecalBusy={liveRecalBusy}
                recalNotice={recalNotice}
                demoEnabled={demoEnabled}
                mode={mode}
                risk={data.risk}
                selected={selected}
                onSelect={setSelected}
                onOpenExporter={() => openTab("exporter")}
                onOpenWorker={(id) => {
                  setSelected(id);
                  openTab("worker");
                }}
                onDemo={handleDemo}
                demoBusy={demoBusy}
                onRake={handleRake}
                collectBusy={collectBusy}
                onCollect={handleCollect}
                onDemoCollect={() => handleCollectionDemo("collect")}
                onResetCollection={() => handleCollectionDemo("reset-collection")}
                events={events}
                onEvent={logEvent}
              />
            )}
            {tab === "worker" && (
              <WorkerView
                nodes={data.nodes}
                zones={data.zones}
                totem={data.totem}
                selected={selected}
                onSelect={(id) => {
                  setSelected(id);
                  if (id) logEvent(`kiosk selected ${id}`, "info");
                }}
                onRake={handleRake}
                onPing={handlePing}
                onDemo={handleDemo}
                demoBusy={demoBusy}
                demoEnabled={demoEnabled}
                ping={ping}
                onExit={() => openTab("yard")}
              />
            )}
            {tab === "exporter" && (
              <ExporterView
                batch={data.batch}
                zones={data.zones}
                nodes={data.nodes}
                curve={data.curve}
                history={history}
                mode={mode}
                frame={72}
                risk={data.risk}
                onOpenCertificate={() => {
                  logEvent("certificate preview opened", "info");
                  setCertOpen(true);
                }}
              />
            )}
            {tab === "simulation" && <SimulationView mode={mode} onMode={changeMode} />}
            {tab === "method" && <MethodView mode={mode} onMode={changeMode} />}
          </>
        )}
      </main>

      {!isHome && (
        <footer className="footer">
          <span>SAFEHEAP / PROTOTYPE</span>
          <span className="footer-links">
            <button className="footer-link" onClick={() => openTab("home")}>Home</button>
            <button className="footer-link" onClick={() => openTab("worker")}>Worker kiosk</button>
            <button className="footer-link" onClick={() => openTab("simulation")}>Simulation</button>
            <button className="footer-link" onClick={() => openTab("method")}>Method</button>
          </span>
          <span>Process record. Not an aflatoxin test.</span>
        </footer>
      )}

      {certOpen && data && (
        <Certificate
          batch={data.batch}
          zones={data.zones}
          nodes={data.nodes}
          mode={mode}
          risk={data.risk}
          digest={history?.digest ?? null}
          history={history}
          onClose={() => setCertOpen(false)}
        />
      )}
    </div>
  );
}
