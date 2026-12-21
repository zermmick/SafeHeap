import {
  hardwareOnlySeries,
  readingsCsv,
  recoveryCsv,
  thresholds,
  type BatchMeta,
  type Mode,
  type Point,
  type ReadingHistory,
  type SphereNode,
  type Status,
  type Zone,
} from "../data";
import { useEffect, useState } from "react";
import { verifySignedRecord, type SignatureCheck } from "../signature";
import DryingCurve from "./DryingCurve";
import AnimatedNumber from "./AnimatedNumber";

interface Props {
  batch: BatchMeta;
  zones: Zone[];
  nodes: SphereNode[];
  curve: Point[];
  history: ReadingHistory | null;
  mode: Mode;
  frame: number;
  risk: number | null;
  onOpenCertificate: () => void;
}

const LABEL: Record<Status, string> = { GREEN: "Within band", WATCH: "Watch", RED: "Critical" };

export default function ExporterView({
  batch,
  zones,
  nodes,
  curve,
  history,
  mode,
  frame,
  risk,
  onOpenCertificate,
}: Props) {
  const [signature, setSignature] = useState<SignatureCheck>({ state: "none", claims: null, reason: null });
  const [copied, setCopied] = useState<"" | "digest" | "id" | "hash">("");
  const current = curve[frame] ?? curve[curve.length - 1];
  const reporting = nodes.filter((node) => node.detected && node.telemetry);
  const measured = reporting
    .map((node) => ({ node, moisture: node.telemetry?.moistureWetBasisPct }))
    .filter((item): item is { node: SphereNode; moisture: number } => item.moisture != null);
  const liveSeries = hardwareOnlySeries(history, nodes);
  const liveMeasured = liveSeries
    .map((series) => series.points[series.points.length - 1]?.moistureWetBasisPct)
    .filter((value): value is number => value != null);
  const allMoisture = [...measured.map((item) => item.moisture), ...liveMeasured];
  const wettest = allMoisture.length ? Math.max(...allMoisture) : null;
  const meanMoisture = allMoisture.length ? allMoisture.reduce((sum, value) => sum + value, 0) / allMoisture.length : null;
  const red =
    measured.some(({ node }) => node.riskLevel === "CRITICAL") ||
    liveSeries.some((series) => series.points[series.points.length - 1]?.riskLevel === "CRITICAL");
  const sorted = [...reporting].sort(
    (a, b) => (b.telemetry?.moistureWetBasisPct ?? -Infinity) - (a.telemetry?.moistureWetBasisPct ?? -Infinity),
  );
  const { targetLow, targetHigh, dangerAt } = thresholds(mode);
  const storedReadings = history?.series.reduce((sum, series) => sum + series.points.length, 0) ?? 0;
  const digest = storedReadings > 0 ? history?.digest ?? null : null;
  const recovered = nodes.filter((node) => node.collectedAtMs != null);
  const signed =
    signature.state === "verified" &&
    digest != null &&
    signature.claims?.digest === digest &&
    signature.claims?.batchId === batch.id;
  const signatureMismatch = signature.state === "verified" && !signed;
  const recordWord = signed ? "Verified" : signature.state === "checking" ? "Checking" : digest ? "Unsigned" : "Preview";
  const recordTone = signed ? "green" : signatureMismatch || signature.state === "invalid" ? "red" : digest ? "amber" : "unknown";
  const signatureNote = !digest
    ? "No stored readings yet."
    : signed
      ? `Verified offline · ${signature.claims?.rows ?? storedReadings} rows.`
      : signature.state === "checking"
        ? "Checking signature…"
        : signatureMismatch
          ? "Digest mismatch."
          : signature.state === "invalid"
            ? signature.reason ?? "Signature invalid."
            : "No gateway signature attached.";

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

  function download(name: string, text: string) {
    const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function handleExport() {
    if (!history || storedReadings === 0) return;
    download(`${batch.id}-readings.csv`, readingsCsv(history));
  }

  function handleRecoveryExport() {
    if (!recovered.length) return;
    download(`${batch.id}-recovery.csv`, recoveryCsv(batch.id, zones, nodes));
  }

  async function copyText(value: string, key: "digest" | "id" | "hash") {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied((current) => (current === key ? "" : current)), 1800);
    } catch {
      setCopied("");
    }
  }

  return (
    <div className="view record-view">
      <header className="page-head record-head">
        <div>
          <span className="eyebrow">03 / CASE FILE</span>
          <h1>Record<em>.</em></h1>
        </div>
        <div className="report-actions">
          <button className="btn btn-ghost" onClick={handleExport} disabled={storedReadings === 0}>
            Readings CSV
          </button>
          <button className="btn btn-ghost" onClick={handleRecoveryExport} disabled={recovered.length === 0}>
            Recovery CSV
          </button>
          <button className="btn btn-primary" onClick={onOpenCertificate}>
            Certificate / PDF
          </button>
        </div>
      </header>

      <article className="report-cover">
        <div className="cover-id">
          <span className="cover-label">Batch identity</span>
          <div className="identity-line">
            <strong className="identity-id">{batch.id}</strong>
            <button className="copy-btn on-paper" onClick={() => void copyText(batch.id, "id")} aria-label="Copy batch ID">
              {copied === "id" ? "Copied" : "Copy ID"}
            </button>
          </div>
          <div className="cover-tags">
            <span>{batch.yard}</span>
            <span>{mode === "copra" ? "COPRA" : "COCO PEAT"}</span>
            <span>STARTED {batch.started}</span>
          </div>
        </div>
        <dl className="report-identity">
          <div><dt>Yard</dt><dd>{batch.yard}</dd></div>
          <div><dt>Crop</dt><dd>{batch.crop}</dd></div>
          <div><dt>Calibration</dt><dd>{batch.calibration}</dd></div>
          <div><dt>Config</dt><dd>{batch.nodes} slots · {batch.weightKg.toLocaleString("en-IN")} kg</dd></div>
          <div className="identity-hash">
            <dt>Batch hash</dt>
            <dd>
              <code>{batch.hash}</code>
              {batch.hash && batch.hash !== "Not generated" && (
                <button className="copy-btn on-paper" onClick={() => void copyText(batch.hash, "hash")} aria-label="Copy batch hash">
                  {copied === "hash" ? "Copied" : "Copy hash"}
                </button>
              )}
            </dd>
          </div>
        </dl>
      </article>

      <section className="kpi-row record-kpis" aria-label="Key readings">
        <article className="kpi">
          <span className="kpi-label">Mean moisture</span>
          {meanMoisture == null ? (
            <strong className="kpi-none">—</strong>
          ) : (
            <strong><AnimatedNumber value={meanMoisture} digits={1} /><small>% wb</small></strong>
          )}
          <em>{allMoisture.length} readings · target {targetLow}–{targetHigh}%</em>
        </article>
        <article className="kpi">
          <span className="kpi-label">Wettest</span>
          {wettest == null ? (
            <strong className="kpi-none">—</strong>
          ) : (
            <strong><AnimatedNumber value={wettest} digits={1} /><small>% wb</small></strong>
          )}
          <em>{wettest == null ? "No moisture yet" : red ? "Past the action line" : "Prototype band"}</em>
        </article>
        <article className="kpi">
          <span className="kpi-label">Risk index</span>
          {risk == null ? <strong className="kpi-none">—</strong> : <strong>{risk}<small>/ 100</small></strong>}
          <em>Prototype indicator</em>
        </article>
        <article className={`kpi record-state ${recordTone}`}>
          <span className="kpi-label">Record</span>
          <strong className="kpi-word">{recordWord}</strong>
          <em>{signed ? "ECDSA P-256" : digest ? "SHA-256 digest" : "No stored readings"}</em>
        </article>
      </section>

      <div className="record-grid">
        <section className="chart-panel record-curve" aria-label="Illustrative drying curve">
          <div className="section-line-head">
            <div>
              <span className="eyebrow">PROFILE / {mode === "copra" ? "COPRA" : "COCO PEAT"}</span>
              <h2>Drying curve</h2>
            </div>
            <div className="chart-legend">
              <span><i className="swatch ink" /> Moisture</span>
              <span><i className="swatch green" /> Target {targetLow}–{targetHigh}%</span>
              <span><i className="swatch red" /> Action {dangerAt}%</span>
            </div>
          </div>
          <DryingCurve points={curve} mode={mode} frame={frame} />
          <div className="chart-foot">
            <span>Illustrative profile, not hub history</span>
            <span>{current?.temp.toFixed(1)} °C at marker</span>
          </div>
        </section>

        <aside className="record-chain" aria-label="Digest and signature">
          <div className="section-line-head">
            <div>
              <span className="eyebrow">PROOF</span>
              <h2>Digest chain</h2>
            </div>
            <span className={`state-word ${recordTone}`}><i aria-hidden="true" />{recordWord}</span>
          </div>

          <ol className="chain-steps">
            <li>
              <span className="chain-n">1</span>
              <div>
                <b>Stored rows</b>
                <small>{storedReadings} rows · {history?.series.length ?? 0} series</small>
              </div>
            </li>
            <li>
              <span className="chain-n">2</span>
              <div>
                <b>SHA-256</b>
                <code>{digest ?? "No stored readings"}</code>
                {digest && (
                  <button className="copy-btn" onClick={() => void copyText(digest, "digest")} aria-label="Copy readings digest">
                    {copied === "digest" ? "Copied" : "Copy digest"}
                  </button>
                )}
              </div>
            </li>
            <li>
              <span className="chain-n">3</span>
              <div>
                <b>Gateway signature</b>
                <small>{signatureNote}</small>
                {signed && <span className="sig-badge valid">Verified · ES256</span>}
                {(signature.state === "invalid" || signatureMismatch) && (
                  <span className="sig-badge invalid">Not verified</span>
                )}
              </div>
            </li>
          </ol>

          <p className="fineprint">Digest is not a signature. Process record, not an aflatoxin test.</p>
        </aside>
      </div>

      <section className="readings-panel" aria-label="Latest hardware readings">
        <div className="section-line-head">
          <div>
            <span className="eyebrow">READINGS</span>
            <h2>Latest readings</h2>
            <p>{reporting.length} positions · {liveSeries.length} live nodes · {storedReadings} stored readings</p>
          </div>
          <span className="table-state">{reporting.length ? "Telemetry received" : "Awaiting telemetry"}</span>
        </div>
        <div className="table-wrap">
          <table className="readings-table">
            <thead>
              <tr>
                <th>Sphere</th><th>Zone</th><th>Temp</th><th>Air RH</th><th>Moisture</th><th>Battery</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((node) => {
                const zone = zones.find((item) => item.id === node.zone);
                const telemetry = node.telemetry;
                const hasMoisture = telemetry?.moistureWetBasisPct != null;
                const status: Status =
                  node.riskLevel === "UNKNOWN" || !hasMoisture
                    ? "WATCH"
                    : node.riskLevel === "CRITICAL"
                      ? "RED"
                      : node.riskLevel === "RISK"
                        ? "WATCH"
                        : "GREEN";
                return (
                  <tr key={node.id}>
                    <td><b>{node.id}</b><small>{telemetry?.hardwareId ?? "No ID"}</small></td>
                    <td>{zone?.name ?? node.zone}</td>
                    <td>{telemetry?.temperatureC == null ? "—" : `${telemetry.temperatureC.toFixed(1)} °C`}</td>
                    <td>{telemetry?.humidityPct == null ? "—" : `${telemetry.humidityPct.toFixed(1)}%`}</td>
                    <td><b>{telemetry?.moistureWetBasisPct == null ? "—" : `${telemetry.moistureWetBasisPct.toFixed(1)}%`}</b></td>
                    <td>{telemetry?.batteryV == null ? "—" : `${telemetry.batteryV.toFixed(2)} V`}</td>
                    <td>
                      <span className={`status-chip ${hasMoisture ? status : "WATCH"}`}>
                        <i className={`status-dot ${hasMoisture ? status : "WATCH"}`} />
                        {hasMoisture ? LABEL[status] : "No moisture"}
                      </span>
                    </td>
                  </tr>
                );
              })}
              {liveSeries.map((series) => {
                const last = series.points[series.points.length - 1];
                const moisture = last?.moistureWetBasisPct ?? null;
                const status: Status =
                  last?.riskLevel === "CRITICAL"
                    ? "RED"
                    : last?.riskLevel === "RISK"
                      ? "WATCH"
                      : last?.riskLevel === "NORMAL"
                        ? "GREEN"
                        : "WATCH";
                return (
                  <tr key={`live-${series.nodeId}`}>
                    <td><b>{series.nodeId}</b><small>{series.hardwareId ?? "Live hub"}</small></td>
                    <td>Live hub</td>
                    <td>{last?.temperatureC == null ? "—" : `${last.temperatureC.toFixed(1)} °C`}</td>
                    <td>—</td>
                    <td><b>{moisture == null ? "—" : `${moisture.toFixed(1)}%`}</b></td>
                    <td>—</td>
                    <td>
                      <span className={`status-chip ${moisture == null ? "WATCH" : status}`}>
                        <i className={`status-dot ${moisture == null ? "WATCH" : status}`} />
                        {moisture == null ? "No moisture" : LABEL[status]}
                      </span>
                    </td>
                  </tr>
                );
              })}
              {!sorted.length && !liveSeries.length && (
                <tr>
                  <td colSpan={7} className="table-empty">
                    No telemetry yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
