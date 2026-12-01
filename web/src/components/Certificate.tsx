import { useEffect } from "react";
import { thresholds, type BatchMeta, type Mode, type SphereNode, type Zone } from "../data";

interface Props {
  batch: BatchMeta;
  zones: Zone[];
  nodes: SphereNode[];
  mode: Mode;
  risk: number | null;
  digest: string | null;
  onClose: () => void;
}

export default function Certificate({ batch, zones, nodes, mode, risk, digest, onClose }: Props) {
  const reportedNodes = nodes.filter((node) => node.detected && node.telemetry);
  const measured = reportedNodes
    .map((node) => node.telemetry?.moistureWetBasisPct)
    .filter((value): value is number => value != null);
  const meanMoisture = measured.length ? measured.reduce((sum, value) => sum + value, 0) / measured.length : null;
  const wettest = measured.length ? Math.max(...measured) : null;
  const red = reportedNodes.some((node) => node.riskLevel === "CRITICAL");
  const { targetLow, targetHigh } = thresholds(mode);
  const recordDigest = reportedNodes.length ? digest : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Process record preview">
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="certificate">
          <header className="cert-head">
            <div className="cert-brand">
              <svg viewBox="0 0 40 40" aria-hidden="true">
                <path d="M20 2.5 35.2 11.2v17.6L20 37.5 4.8 28.8V11.2Z" fill="none" stroke="currentColor" strokeWidth="2" />
                <circle cx="14" cy="17" r="2" fill="currentColor" />
                <circle cx="26" cy="17" r="2" fill="currentColor" />
                <circle cx="20" cy="26" r="2" fill="currentColor" />
              </svg>
              <div>
                <strong>SafeHeap</strong>
                <span>Copra and coco peat</span>
              </div>
            </div>
            <div className="cert-type">
              <span>Batch process record</span>
              <b>PROCESS RECORD PREVIEW</b>
            </div>
          </header>

          <div className="cert-title">
            <p>Preview for</p>
            <h2>{batch.id}</h2>
            <span>{batch.yard} · {mode === "copra" ? "Copra" : "Coco peat"} · {batch.started}</span>
          </div>

          <div className="cert-stats">
            <div><span>Batch weight</span><b>{batch.weightKg.toLocaleString("en-IN")} kg</b></div>
            <div><span>Mean reported moisture</span><b>{meanMoisture == null ? "—" : `${meanMoisture.toFixed(1)}% wb`}</b></div>
            <div><span>Wettest reported sphere</span><b>{wettest == null ? "—" : `${wettest.toFixed(1)}% wb`}</b></div>
            <div><span>Target band</span><b>{targetLow}–{targetHigh}% wb</b></div>
            <div><span>Configured positions</span><b>{batch.nodes}</b></div>
            <div><span>Reported edge risk index</span><b>{risk == null ? "—" : `${risk} / 100`}</b></div>
          </div>

          <table className="cert-table">
            <thead>
              <tr><th>Sphere</th><th>Zone</th><th>Moisture</th><th>Temp</th><th>Status</th></tr>
            </thead>
            <tbody>
              {reportedNodes.map((node) => {
                const zone = zones.find((item) => item.id === node.zone);
                const status = node.riskLevel === "UNKNOWN" || node.telemetry?.moistureWetBasisPct == null
                  ? "Awaiting moisture"
                  : node.riskLevel === "CRITICAL"
                    ? "Prototype critical line"
                    : node.riskLevel === "RISK"
                      ? "Prototype watch line"
                      : "Within prototype band";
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
              {!reportedNodes.length && <tr><td colSpan={5}>No hardware readings have been received.</td></tr>}
            </tbody>
          </table>

          <div className="cert-foot">
            <div>
              <span>Readings digest · SHA-256</span>
              <code>{recordDigest ?? "No stored readings"}</code>
              <small>
                {recordDigest
                  ? "Hash of the stored rows in this record. No gateway signature is attached."
                  : "The digest appears once the hub has stored a report."}
              </small>
            </div>
            <div>
              <span>Calibration</span>
              <b>{batch.calibration}</b>
              <small>Hardware firmware is not connected.</small>
            </div>
          </div>

          <div className="cert-status draft">
            <b>
              {recordDigest
                ? "UNSIGNED RECORD — readings digest attached"
                : red
                  ? "PREVIEW ONLY — reported reading crosses action line"
                  : "PREVIEW ONLY — not signed or issued"}
            </b>
            <span>
              {reportedNodes.length
                ? `${reportedNodes.length} sphere positions have reported. A verified gateway signature and calibrated readings are still required.`
                : "No device data has arrived. The current batch profile is illustrative sample data."}
            </span>
          </div>

          <p className="cert-disclaimer">
            This preview does not certify the batch, food safety, or aflatoxin status. Sensor rows show reported
            telemetry; the drying curve and target bands remain illustrative until validated against field data.
          </p>
        </div>

        <div className="modal-actions no-print">
          <button className="btn btn-ghost" onClick={onClose}>Close</button>
          <button className="btn btn-primary" onClick={() => window.print()}>Print / save as PDF</button>
        </div>
      </div>
    </div>
  );
}
