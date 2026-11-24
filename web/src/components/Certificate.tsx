import { useEffect } from "react";
import { batchSummary, thresholds, type BatchMeta, type Mode, type Zone } from "../data";

interface Props {
  batch: BatchMeta;
  zones: Zone[];
  mode: Mode;
  risk: number;
  onClose: () => void;
}

export default function Certificate({ batch, zones, mode, risk, onClose }: Props) {
  const summary = batchSummary(zones);
  const red = zones.some((z) => z.status === "RED");
  const { targetLow, targetHigh } = thresholds(mode);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Batch certificate">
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
                <span>Biomass intelligence</span>
              </div>
            </div>
            <div className="cert-type">
              <span>Batch process record</span>
              <b>DRYING CERTIFICATE</b>
            </div>
          </header>

          <div className="cert-title">
            <p>Issued for</p>
            <h2>{batch.id}</h2>
            <span>{batch.yard} · {mode === "copra" ? "Copra" : "Coco peat"} · {batch.started}</span>
          </div>

          <div className="cert-stats">
            <div><span>Batch weight</span><b>{batch.weightKg.toLocaleString("en-IN")} kg</b></div>
            <div><span>Mean moisture</span><b>{summary.mean.toFixed(1)}% wb</b></div>
            <div><span>Wettest zone</span><b>{summary.max.toFixed(1)}% wb</b></div>
            <div><span>Target band</span><b>{targetLow}–{targetHigh}% wb</b></div>
            <div><span>Spheres</span><b>{batch.nodes} / {batch.nodes}</b></div>
            <div><span>Risk index</span><b>{risk} / 100</b></div>
          </div>

          <table className="cert-table">
            <thead>
              <tr><th>Zone</th><th>Depth</th><th>Moisture</th><th>Temp</th><th>Status</th></tr>
            </thead>
            <tbody>
              {zones.map((z) => (
                <tr key={z.id}>
                  <td>{z.id}</td>
                  <td>{z.depth}</td>
                  <td>{z.emc.toFixed(1)}%</td>
                  <td>{z.temp.toFixed(1)} °C</td>
                  <td>{z.status === "GREEN" ? "Stable" : z.status === "WATCH" ? "Watch" : "Act now"}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="cert-foot">
            <div>
              <span>Integrity</span>
              <code>{batch.hash}</code>
              <small>SHA-256 chain head · HMAC verified at the gateway</small>
            </div>
            <div>
              <span>Calibration</span>
              <b>{batch.calibration}</b>
              <small>Firmware 0.9.3 · schema v1</small>
            </div>
          </div>

          <div className={`cert-status ${red ? "draft" : "ready"}`}>
            <b>{red ? "DRAFT — action required" : "RECORD COMPLETE"}</b>
            <span>
              {red
                ? "A zone is above the action line. Resolve it and re-issue before export."
                : "All zones ended inside the safe band for this batch."}
            </span>
          </div>

          <p className="cert-disclaimer">
            This document records sensor readings and a hash-chained log. It is not a laboratory aflatoxin test and
            does not certify food safety on its own. Export sampling and accredited laboratory analysis remain
            required. Verify this record against the batch ID and chain head.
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
