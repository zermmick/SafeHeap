import { useState, type FormEvent } from "react";
import type { CollectionSource, CollectionSummary, SphereNode } from "../data";

interface Props {
  collection: CollectionSummary;
  nodes: SphereNode[];
  busy: boolean;
  demoEnabled: boolean;
  onCollect: (id: string, source: CollectionSource) => void;
}

const COUNTERS: Array<{ key: keyof CollectionSummary; label: string }> = [
  { key: "expected", label: "Planned" },
  { key: "detected", label: "Reported" },
  { key: "collected", label: "Collected" },
  { key: "left", label: "Left" },
];

function shortTime(ms: number | null): string {
  if (!ms) return "";
  return new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

export default function RecoveryPanel({ collection, nodes, busy, demoEnabled, onCollect }: Props) {
  const [scan, setScan] = useState("");
  const [error, setError] = useState("");

  const recent = nodes
    .filter((node) => node.collected)
    .sort((a, b) => (b.collectedAtMs ?? 0) - (a.collectedAtMs ?? 0))
    .slice(0, 6);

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
    <section className="recovery-panel" aria-label="Sphere recovery">
      <div className="drawer-lead">
        <p>Recovery is logged separately from reporting.</p>
        <span className={`pill ${collection.left === 0 ? "green" : "amber"}`}>
          {collection.left === 0 ? "All recovered" : `${collection.left} left`}
        </span>
      </div>

      <dl className="recovery-counts">
        {COUNTERS.map((item) => (
          <div key={item.key}>
            <dt>{item.label}</dt>
            <dd>{collection[item.key] as number}</dd>
          </div>
        ))}
      </dl>
      <div className="recovery-bar" aria-hidden="true">
        <i style={{ width: `${progress}%` }} />
      </div>

      {demoEnabled ? (
        <>
          <form className="scan-form drawer-form" onSubmit={submit}>
            <label htmlFor="scan">Sphere ID</label>
            <div className="scan-row">
              <input
                id="scan"
                value={scan}
                onChange={(event) => {
                  setScan(event.target.value);
                  setError("");
                }}
                placeholder="e.g. C2-3"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "scan-error" : undefined}
              />
              <button className="btn btn-primary" type="submit" disabled={busy}>
                {busy ? "Saving…" : "Log"}
              </button>
            </div>
          </form>
          {error && (
            <p className="scan-error" id="scan-error" role="alert">
              {error}
            </p>
          )}
        </>
      ) : (
        <p className="fineprint">Recovery logging is off on this deployment.</p>
      )}

      <div className="recent-block">
        <h3>Recent</h3>
        {recent.length > 0 ? (
          <ul className="recent-list">
            {recent.map((node) => (
              <li key={node.id}>
                <b>{node.id}</b>
                <span>{node.collectionSource?.toLowerCase() ?? "scan"}</span>
                <time>{shortTime(node.collectedAtMs)}</time>
              </li>
            ))}
          </ul>
        ) : (
          <p className="fineprint">No recoveries logged.</p>
        )}
      </div>
    </section>
  );
}
