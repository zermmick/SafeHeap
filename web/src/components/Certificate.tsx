import { useEffect, useState } from "react";
import { verifySignedRecord, type SignatureCheck } from "../signature";
import {
  hardwareOnlySeries,
  thresholds,
  type BatchMeta,
  type Mode,
  type ReadingHistory,
  type SphereNode,
  type Zone,
} from "../data";

interface Props {
  batch: BatchMeta;
  zones: Zone[];
  nodes: SphereNode[];
  mode: Mode;
  risk: number | null;
  digest: string | null;
  history: ReadingHistory | null;
  onClose: () => void;
}

export default function Certificate({ batch, zones, nodes, mode, risk, digest, history, onClose }: Props) {
  const [signature, setSignature] = useState<SignatureCheck>({ state: "none", claims: null, reason: null });
  const [copied, setCopied] = useState(false);
  const reportedNodes = nodes.filter((node) => node.detected && node.telemetry);
  const liveSeries = hardwareOnlySeries(history, nodes);
  const measured = reportedNodes
    .map((node) => node.telemetry?.moistureWetBasisPct)
    .filter((value): value is number => value != null);
  const liveMeasured = liveSeries
    .map((series) => series.points[series.points.length - 1]?.moistureWetBasisPct)
    .filter((value): value is number => value != null);
  const allMeasured = [...measured, ...liveMeasured];
  const meanMoisture = allMeasured.length ? allMeasured.reduce((sum, value) => sum + value, 0) / allMeasured.length : null;
  const wettest = allMeasured.length ? Math.max(...allMeasured) : null;
  const red =
    reportedNodes.some((node) => node.riskLevel === "CRITICAL") ||
    liveSeries.some((series) => series.points[series.points.length - 1]?.riskLevel === "CRITICAL");
  const { targetLow, targetHigh } = thresholds(mode);
  const reportingCount = reportedNodes.length + liveSeries.length;
  const recordDigest = reportingCount ? digest : null;
  const signed =
    signature.state === "verified" &&
    recordDigest != null &&
    signature.claims?.digest === recordDigest &&
    signature.claims?.batchId === batch.id;
  const signedAt =
    signed && signature.claims?.issuedAtMs ? new Date(signature.claims.issuedAtMs).toLocaleString("en-IN") : null;
  const signatureMismatch = signature.state === "verified" && !signed;
  const statusLine = signed
    ? "Signature verified"
    : signatureMismatch
      ? "Signature mismatch"
      : signature.state === "invalid"
        ? "Signature invalid"
        : recordDigest
          ? "Unsigned record"
          : red
            ? "Preview only · action line crossed"
            : "Preview only";
  const statusNote = signed
    ? "Gateway P-256 signature matches the stored rows."
    : signatureMismatch
      ? "Digest or batch ID does not match. Do not trust this record."
      : signature.state === "invalid"
        ? "Token does not verify. Do not trust this record."
        : reportingCount
          ? "A verified gateway signature is still required for an issued record."
          : "No device readings yet.";

  useEffect(() => {
    let cancelled = false;
    if (!history?.signedRecord) {
      setSignature({ state: "none", claims: null, reason: null });
      return;
    }
    setSignature({ state: "checking", claims: null, reason: null });
    void verifySignedRecord(history.signedRecord).then((result) => {
      if (!cancelled) setSignature(result);
    });
    return () => {
      cancelled = true;
    };
  }, [history?.signedRecord]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function copyDigest() {
    if (!recordDigest) return;
    try {
      await navigator.clipboard.writeText(recordDigest);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Batch process record preview">
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <div className="certificate">
          <header className="cert-head">
            <div className="cert-brand">
              <svg viewBox="0 0 40 40" aria-hidden="true">
                <path d="M20 2.5 35.2 11.2v17.6L20 37.5 4.8 28.8V11.2Z" fill="none" stroke="currentColor" strokeWidth="2.4" />
                <circle cx="14" cy="16.5" r="2.4" fill="currentColor" />
                <circle cx="26" cy="16.5" r="2.4" fill="currentColor" />
                <circle cx="20" cy="25.5" r="2.4" fill="currentColor" />
              </svg>
              <div>
                <strong>SAFEHEAP</strong>
                <span>Process record</span>
              </div>
            </div>
            <div className="cert-type">
              <span>PREVIEW</span>
              <b>NOT A FOOD SAFETY CERTIFICATE</b>
            </div>
          </header>

          <div className="cert-title">
            <p className="eyebrow">BATCH ID</p>
            <h2>{batch.id}</h2>
            <span>{batch.yard} · {mode === "copra" ? "Copra" : "Coco peat"} · started {batch.started}</span>
          </div>

          <div className="cert-stats">
            <div><span>Batch weight</span><b>{batch.weightKg.toLocaleString("en-IN")} kg</b></div>
            <div><span>Mean moisture</span><b>{meanMoisture == null ? "—" : `${meanMoisture.toFixed(1)}% wb`}</b></div>
            <div><span>Wettest</span><b>{wettest == null ? "—" : `${wettest.toFixed(1)}% wb`}</b></div>
            <div><span>Target band</span><b>{targetLow}–{targetHigh}% wb</b></div>
            <div><span>Slots</span><b>{batch.nodes}</b></div>
            <div><span>Risk index</span><b>{risk == null ? "—" : `${risk} / 100`}</b></div>
          </div>

          <div className="cert-table-title">
            <span>Reported rows</span>
            <small>{reportingCount} position{reportingCount === 1 ? "" : "s"}</small>
          </div>
          <table className="cert-table">
            <thead>
              <tr><th>Sphere</th><th>Zone</th><th>Moisture</th><th>Temp</th><th>Status</th></tr>
            </thead>
            <tbody>
              {reportedNodes.map((node) => {
                const zone = zones.find((item) => item.id === node.zone);
                const status =
                  node.riskLevel === "UNKNOWN" || node.telemetry?.moistureWetBasisPct == null
                    ? "No moisture"
                    : node.riskLevel === "CRITICAL"
                      ? "Critical"
                      : node.riskLevel === "RISK"
                        ? "Watch"
                        : "Within band";
                return (
                  <tr key={node.id}>
                    <td>{node.id}{node.telemetry?.hardwareId ? <small> · {node.telemetry.hardwareId}</small> : null}</td>
                    <td>{zone?.name ?? node.zone}</td>
                    <td>{node.telemetry?.moistureWetBasisPct == null ? "—" : `${node.telemetry.moistureWetBasisPct.toFixed(1)}%`}</td>
                    <td>{node.telemetry?.temperatureC == null ? "—" : `${node.telemetry.temperatureC.toFixed(1)} °C`}</td>
                    <td>{status}</td>
                  </tr>
                );
              })}
              {liveSeries.map((series) => {
                const last = series.points[series.points.length - 1];
                const status =
                  last?.riskLevel === "CRITICAL"
                    ? "Critical"
                    : last?.riskLevel === "RISK"
                      ? "Watch"
                      : last?.riskLevel === "NORMAL"
                        ? "Within band"
                        : "No moisture";
                return (
                  <tr key={`live-${series.nodeId}`}>
                    <td>{series.nodeId}{series.hardwareId ? <small> · {series.hardwareId}</small> : null}</td>
                    <td>Live hub</td>
                    <td>{last?.moistureWetBasisPct == null ? "—" : `${last.moistureWetBasisPct.toFixed(1)}%`}</td>
                    <td>{last?.temperatureC == null ? "—" : `${last.temperatureC.toFixed(1)} °C`}</td>
                    <td>{status}</td>
                  </tr>
                );
              })}
              {!reportingCount && (
                <tr><td colSpan={5} className="table-empty">No readings yet.</td></tr>
              )}
            </tbody>
          </table>

          <div className="cert-foot">
            <div className="cert-digest">
              <span>Digest · SHA-256</span>
              <code>{recordDigest ?? "No stored readings"}</code>
              {recordDigest && (
                <button className="copy-btn no-print" onClick={() => void copyDigest()}>
                  {copied ? "Copied" : "Copy digest"}
                </button>
              )}
              <small>
                {recordDigest
                  ? signature.state === "checking"
                    ? "Checking signature…"
                    : signed
                      ? `Gateway P-256 verified${signedAt ? ` · ${signedAt}` : ""} · ${signature.claims?.rows ?? reportingCount} rows`
                      : signatureMismatch
                        ? "Digest mismatch."
                        : signature.state === "invalid"
                          ? signature.reason ?? "Signature invalid."
                          : "No gateway signature attached."
                  : "No stored readings."}
              </small>
              {signed && <span className="sig-badge valid">Verified · ES256</span>}
              {(signature.state === "invalid" || signatureMismatch) && (
                <span className="sig-badge invalid">Not verified</span>
              )}
            </div>
            <div>
              <span>Calibration</span>
              <b>{batch.calibration}</b>
              <small>Prototype bands. Batch hash {batch.hash}.</small>
            </div>
          </div>

          <div className={`cert-status ${signed ? "signed" : "draft"}`}>
            <b>{statusLine}</b>
            <span>{statusNote}</span>
          </div>

          <div className="cert-sign-row">
            <div>
              <span>Verified by</span>
              <b>{signed ? "Gateway signature" : "Not signed"}</b>
            </div>
            <div>
              <span>Issued</span>
              <b>{signedAt ?? "Not issued"}</b>
            </div>
            <div>
              <span>Document</span>
              <b>Process record · {batch.id}</b>
            </div>
          </div>

          <p className="cert-disclaimer">
            Preview only. Not a food-safety or aflatoxin certificate. Prototype bands need field validation.
          </p>
        </div>

        <div className="modal-actions no-print">
          <span>PDF via browser print.</span>
          <div>
            <button className="btn btn-ghost" onClick={onClose}>Close</button>
            <button className="btn btn-primary" onClick={() => window.print()}>Print / PDF</button>
          </div>
        </div>
      </div>
    </div>
  );
}
