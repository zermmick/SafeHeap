import { useMemo, useRef, useState } from "react";
import fixture from "../../../shared/sample-ingest-v2.json";
import { fetchBatch, ingest, type IngestRequest, type IngestResult } from "../api";
import type { SphereNode } from "../data";

interface Attempt {
  id: number;
  label: string;
  at: string;
  ok: boolean;
  result: IngestResult | null;
  error: string;
}

const FIXTURE_TEXT = JSON.stringify(fixture, null, 2);
const REBOOT_BOOT_ID = "sphere-a1-boot-2";
const REBOOT_OFFSET_MS = 60_000;

function parseBody(text: string): IngestRequest {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || !("snapshots" in value)) {
    throw new Error("Payload must be an ingest object with snapshots");
  }
  return value as IngestRequest;
}

function rebootBody(body: IngestRequest): IngestRequest {
  const receivedAtEpochMs = (body.gateway?.receivedAtEpochMs ?? Date.now()) + REBOOT_OFFSET_MS;
  return {
    ...body,
    gateway: body.gateway
      ? { ...body.gateway, receivedAtEpochMs }
      : { receivedAtEpochMs },
    snapshots: body.snapshots.map((snapshot) => ({
      ...snapshot,
      bootId: REBOOT_BOOT_ID,
      capturedAtEpochMs:
        snapshot.capturedAtEpochMs == null
          ? null
          : snapshot.capturedAtEpochMs + REBOOT_OFFSET_MS,
    })),
  };
}

function timeLabel(ms: number | null): string {
  if (ms == null) return "—";
  return new Date(ms).toLocaleTimeString();
}

export default function SampleIngestPage() {
  const [text, setText] = useState(FIXTURE_TEXT);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [last, setLast] = useState<IngestResult | null>(null);
  const [history, setHistory] = useState<Attempt[]>([]);
  const [node, setNode] = useState<SphereNode | null>(null);
  const nextAttemptId = useRef(0);

  const parsed = useMemo(() => {
    try {
      return { body: parseBody(text), error: "" };
    } catch (err) {
      return { body: null, error: err instanceof Error ? err.message : "Invalid JSON" };
    }
  }, [text]);

  async function post(label: string, body: IngestRequest): Promise<boolean> {
    const at = new Date().toLocaleTimeString();
    const id = nextAttemptId.current++;
    try {
      const result = await ingest(body, token);
      setLast(result);
      setHistory((items) => [{ id, label, at, ok: true, result, error: "" }, ...items]);
      setError("");
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Ingest failed";
      setError(message);
      setHistory((items) => [{ id, label, at, ok: false, result: null, error: message }, ...items]);
      return false;
    }
  }

  async function sendCurrent() {
    if (busy || !parsed.body) return;
    setBusy(true);
    await post("Current payload", parsed.body);
    setBusy(false);
  }

  async function runSequence() {
    if (busy) return;
    setBusy(true);
    setText(FIXTURE_TEXT);
    const base = parseBody(FIXTURE_TEXT);
    const seq = base.snapshots[0]?.seq ?? "—";
    await post("1 · First upload", base);
    await post("2 · Exact retry", base);
    await post(`3 · New boot, same seq ${seq}`, rebootBody(base));
    setBusy(false);
  }

  async function refreshNode() {
    if (!parsed.body) return;
    setError("");
    try {
      const data = await fetchBatch(parsed.body.batchId, "copra");
      const slot = parsed.body.snapshots[0]?.slotId ?? parsed.body.snapshots[0]?.nodeId ?? "";
      setNode(data.nodes.find((item) => item.id === slot) ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh batch");
    }
  }

  const snapshotCount = parsed.body?.snapshots.length ?? 0;

  return (
    <main className="sample-page">
      <header className="sample-head">
        <div>
          <p className="eyebrow">SafeHeap · standalone test harness</p>
          <h1>Sample ingest test</h1>
          <p className="sample-lede">
            Send the recorded <code>sample-ingest-v2.json</code> payload to the live API, retry the exact same
            payload, then replay it with a new boot ID but the same sequence number. This checks boot-aware
            deduplication. This page is separate from the yard dashboard.
          </p>
        </div>
        <div className="sample-actions">
          <a className="btn btn-ghost" href="/customer-setup.html">
            Customer setup
          </a>
          <a className="btn btn-ghost" href="/">
            Back to main dashboard
          </a>
        </div>
      </header>

      <div className="sample-grid">
        <section className="sample-card">
          <div className="sample-card-head">
            <div>
              <h2>Request payload</h2>
              <p>
                {snapshotCount} snapshot{snapshotCount === 1 ? "" : "s"} · batch {parsed.body?.batchId ?? "—"} ·
                schema {parsed.body?.schemaVersion ?? "—"}
              </p>
            </div>
            <button className="btn btn-ghost" onClick={() => setText(FIXTURE_TEXT)} disabled={busy}>
              Load fixture
            </button>
          </div>

          <label className="sample-field">
            <span>Gateway token</span>
            <input
              type="password"
              value={token}
              placeholder="Optional · SAFEHEAP_INGEST_TOKEN"
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
            />
          </label>

          <textarea
            className="sample-editor"
            value={text}
            spellCheck={false}
            aria-label="Ingest request JSON"
            onChange={(event) => setText(event.target.value)}
          />

          {parsed.error ? <p className="sample-error">JSON error: {parsed.error}</p> : null}

          <div className="sample-actions">
            <button className="btn btn-primary" onClick={sendCurrent} disabled={busy || !parsed.body}>
              {busy ? "Sending…" : "Send current payload"}
            </button>
            <button className="btn btn-ghost" onClick={runSequence} disabled={busy || !parsed.body}>
              Run 3-step sample
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => parsed.body && setText(JSON.stringify(rebootBody(parsed.body), null, 2))}
              disabled={busy || !parsed.body}
            >
              Make same-seq reboot
            </button>
            <button className="btn btn-ghost" onClick={refreshNode} disabled={!parsed.body}>
              Refresh batch node
            </button>
          </div>
        </section>

        <section className="sample-card">
          <div className="sample-card-head">
            <div>
              <h2>Last successful response</h2>
              <p>{last ? `Schema ${last.schemaVersion} · ${timeLabel(last.gateway?.lastReceiptMs ?? null)}` : "No upload yet"}</p>
            </div>
          </div>

          {error ? <p className="sample-error">{error}</p> : null}

          <div className="sample-metrics">
            <div><span>Accepted</span><b className={last ? undefined : "sample-none"}>{last?.accepted ?? "—"}</b></div>
            <div><span>Duplicates</span><b className={last ? undefined : "sample-none"}>{last?.duplicates ?? "—"}</b></div>
            <div><span>Stored</span><b className={last ? undefined : "sample-none"}>{last?.stored ?? "—"}</b></div>
            <div><span>Unmapped</span><b className={last ? undefined : "sample-none"}>{last?.unmapped ?? "—"}</b></div>
            <div><span>Rejected</span><b className={last ? undefined : "sample-none"}>{last?.rejected ?? "—"}</b></div>
          </div>

          <h3 className="sample-subhead">Upload history</h3>
          <table className="sample-table">
            <thead>
              <tr><th>Step</th><th>Time</th><th>Result</th></tr>
            </thead>
            <tbody>
              {history.length === 0 ? (
                <tr><td colSpan={3} className="sample-empty">No uploads recorded.</td></tr>
              ) : (
                history.map((item) => (
                  <tr key={item.id}>
                    <td>{item.label}</td>
                    <td>{item.at}</td>
                    <td className={item.ok ? "sample-ok" : "sample-error"}>
                      {item.ok
                        ? `${item.result?.accepted ?? 0} accepted · ${item.result?.duplicates ?? 0} duplicate`
                        : `Failed: ${item.error}`}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          <h3 className="sample-subhead">Node as the API sees it</h3>
          {node ? (
            <div className="sample-node">
              <div><span>Position</span><b>{node.id}</b></div>
              <div><span>Risk</span><b>{node.riskLevel}</b></div>
              <div><span>Source</span><b>{node.riskSource}</b></div>
              <div><span>Sequence</span><b>{node.seq ?? "—"}</b></div>
              <div><span>Captured</span><b>{timeLabel(node.capturedAtMs)}</b></div>
              <div><span>Received</span><b>{timeLabel(node.receivedAtMs)}</b></div>
              <div><span>Boot</span><b>{node.bootId ?? "—"}</b></div>
              <div><span>Quality</span><b>{node.timestampQuality ?? "—"}</b></div>
            </div>
          ) : (
            <p className="sample-empty">Run an upload, then refresh the batch node.</p>
          )}
        </section>
      </div>
    </main>
  );
}
