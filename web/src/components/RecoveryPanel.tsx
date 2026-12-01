import { useState, type FormEvent } from "react";
import type { CollectionSource, CollectionSummary, SphereNode } from "../data";

interface Props {
  collection: CollectionSummary;
  nodes: SphereNode[];
  busy: boolean;
  demoEnabled: boolean;
  onCollect: (id: string, source: CollectionSource) => void;
  onDemoCollect: () => void;
  onReset: () => void;
}

const COUNTERS: Array<{ key: keyof CollectionSummary; label: string; hint: string }> = [
  { key: "expected", label: "Planned", hint: "lattice slots" },
  { key: "detected", label: "Reported", hint: "has sent data" },
  { key: "collected", label: "Collected", hint: "recovery logged" },
  { key: "left", label: "Uncollected", hint: "planned minus collected" },
];

function shortTime(ms: number | null): string {
  if (!ms) return "";
  return new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

export default function RecoveryPanel({
  collection,
  nodes,
  busy,
  demoEnabled,
  onCollect,
  onDemoCollect,
  onReset,
}: Props) {
  const [scan, setScan] = useState("");
  const [error, setError] = useState("");

  const recent = nodes
    .filter((node) => node.collected)
    .sort((a, b) => (b.collectedAtMs ?? 0) - (a.collectedAtMs ?? 0))
    .slice(0, 4);

  const progress = collection.expected ? (collection.collected / collection.expected) * 100 : 0;

  function submit(event: FormEvent) {
    event.preventDefault();
    const id = scan.trim().toUpperCase();
    if (!id) {
      setError("Enter a sphere ID first.");
      return;
    }
    const node = nodes.find((item) => item.id === id);
    if (!node) {
      setError(`${id} is not registered in this batch.`);
      return;
    }
    if (node.collected) {
      setError(`${id} was already logged at ${shortTime(node.collectedAtMs)}.`);
      return;
    }
    setError("");
    setScan("");
    onCollect(id, "MANUAL");
  }

  return (
    <section className="panel recovery-panel" aria-label="Sphere recovery">
      <div className="panel-head compact">
        <div>
          <h2>Sphere recovery</h2>
          <p>Planned · reported · collected · uncollected</p>
        </div>
        <span className={`pill ${collection.left === 0 ? "green" : "amber"}`}>
          {collection.left === 0 ? "All recovered" : `${collection.left} left`}
        </span>
      </div>

      <dl className="recovery-counts">
        {COUNTERS.map((item) => (
          <div key={item.key}>
            <dt>{item.label}</dt>
            <dd>{collection[item.key] as number}</dd>
            <small>{item.hint}</small>
          </div>
        ))}
      </dl>
      <div className="recovery-bar" aria-hidden="true">
        <i style={{ width: `${progress}%` }} />
      </div>

      {demoEnabled ? (
        <>
          <form className="scan-form" onSubmit={submit}>
            <label htmlFor="scan">Log a recovered sphere</label>
            <div className="scan-row">
              <input
                id="scan"
                value={scan}
                onChange={(event) => {
                  setScan(event.target.value);
                  setError("");
                }}
                placeholder="Sphere ID, e.g. C2-3"
                autoComplete="off"
                spellCheck={false}
              />
              <button className="btn btn-primary" type="submit">
                Log sphere
              </button>
            </div>
          </form>
          {error && (
            <p className="scan-error" role="alert">
              {error}
            </p>
          )}

          <div className="recovery-demo">
            <button className="btn btn-ghost" onClick={onDemoCollect} disabled={busy}>
              Collect 3 (demo)
            </button>
            <button className="btn btn-ghost" onClick={onReset} disabled={busy}>
              Reset collection
            </button>
          </div>
        </>
      ) : (
        <p className="fineprint">
          Recovery logging is switched off on this deployment. The planned, reported and collected counts above are the
          stored record.
        </p>
      )}

      {recent.length > 0 && (
        <ul className="recent-list">
          {recent.map((node) => (
            <li key={node.id}>
              <b>{node.id}</b>
              <span>{node.collectionSource?.toLowerCase() ?? "scan"}</span>
              <time>{shortTime(node.collectedAtMs)}</time>
            </li>
          ))}
        </ul>
      )}

      <p className="fineprint">
        Collection is logged manually and tracked separately from raking. Positions stay assigned lattice slots, not live
        locations.
      </p>
    </section>
  );
}
