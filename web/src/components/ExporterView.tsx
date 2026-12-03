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

const LABEL: Record<Status, string> = { GREEN: "Within prototype band", WATCH: "Watch line", RED: "Critical line" };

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
  const meanMoisture = allMoisture.length
    ? allMoisture.reduce((sum, value) => sum + value, 0) / allMoisture.length
    : null;
  const red =
    measured.some(({ node }) => node.riskLevel === "CRITICAL") ||
    liveSeries.some((series) => series.points[series.points.length - 1]?.riskLevel === "CRITICAL");
  const sorted = [...reporting].sort(
    (a, b) => (b.telemetry?.moistureWetBasisPct ?? -Infinity) - (a.telemetry?.moistureWetBasisPct ?? -Infinity),
  );
  const { targetLow, targetHigh } = thresholds(mode);
  const storedReadings = history?.series.reduce((sum, series) => sum + series.points.length, 0) ?? 0;
  const digest = storedReadings > 0 ? history?.digest ?? null : null;
  const recovered = nodes.filter((node) => node.collectedAtMs != null);
  const signed =
    signature.state === "verified" &&
    digest != null &&
    signature.claims?.digest === digest &&
    signature.claims?.batchId === batch.id;
  const signatureMismatch = signature.state === "verified" && !signed;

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

  return (
    <div className="view">
      <div className="section-head">
        <div>
          <p className="eyebrow">Exporter portal · {batch.id}</p>
          <h1>Show a buyer how the batch dried.</h1>
          <p className="lede">
            Reports arrive per sphere and are kept as a history you can export. The curve below is an illustrative
            profile; the reading table and the CSV are what the hub actually reported, and the process record carries
            a gateway signature once the API issues one.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn btn-ghost" onClick={handleExport} disabled={storedReadings === 0}>
            Export readings CSV
          </button>
          <button className="btn btn-ghost" onClick={handleRecoveryExport} disabled={recovered.length === 0}>
            Export recovery CSV
          </button>
          <button className="btn btn-primary" onClick={onOpenCertificate}>
            Open process record
          </button>
        </div>
      </div>

      <div className="kpi-row">
        <article className="kpi">
          <span>Mean reported moisture</span>
          {meanMoisture == null ? (
            <strong className="kpi-none">No data</strong>
          ) : (
            <strong>{meanMoisture.toFixed(1)}<small>% wb</small></strong>
          )}
          <em>{allMoisture.length} sensor readings · target {targetLow}–{targetHigh}%</em>
        </article>
        <article className="kpi">
          <span>Wettest reported sphere</span>
          {wettest == null ? (
            <strong className="kpi-none">No data</strong>
          ) : (
            <strong>{wettest.toFixed(1)}<small>% wb</small></strong>
          )}
          <em>{wettest == null ? "Waiting for moisture packets" : red ? "Above the prototype action line" : "Prototype threshold only"}</em>
        </article>
        <article className="kpi">
          <span>Configured batch</span>
          <strong>{batch.weightKg.toLocaleString("en-IN")}<small>kg</small></strong>
          <em>{batch.nodes} configured positions · {reporting.length} reported</em>
        </article>
        <article className={`kpi ${red ? "alert" : ""}`}>
          <span>Process record</span>
          <strong className="kpi-word">{signed ? "Signed" : digest ? "Digest ready" : "Preview only"}</strong>
          <em>{signed ? "ECDSA P-256 verified" : digest ? "SHA-256 of the stored rows" : measured.length ? "Still unsigned" : "Waiting for sensor data"}</em>
        </article>
      </div>

      <div className="exporter-layout">
        <section className="panel chart-panel">
          <div className="panel-head">
            <div>
              <h2>Illustrative drying curve</h2>
              <p>{mode === "copra" ? "Copra · sample profile" : "Coco peat · sample profile"}</p>
            </div>
            <div className="chart-legend">
              <span><i className="swatch clay" /> Moisture</span>
              <span><i className="swatch green" /> Target band</span>
              <span><i className="swatch red" /> Action line</span>
            </div>
          </div>
          <DryingCurve points={curve} mode={mode} frame={frame} />
          <div className="chart-foot">
            <span>Illustrative curve · hub history is not connected</span>
            <span>Sample temperature {current.temp.toFixed(1)} °C</span>
          </div>
        </section>

        <aside className="panel meta-panel">
          <h2>Batch record</h2>
          <dl>
            <div><dt>Batch</dt><dd>{batch.id}</dd></div>
            <div><dt>Yard</dt><dd>{batch.yard}</dd></div>
            <div><dt>Started</dt><dd>{batch.started}</dd></div>
            <div><dt>Crop mode</dt><dd>{mode === "copra" ? "Copra" : "Coco peat"}</dd></div>
            <div><dt>Calibration</dt><dd>{batch.calibration}</dd></div>
            <div><dt>Reported edge risk index</dt><dd>{risk == null ? "—" : `${risk} / 100`}</dd></div>
          </dl>
          <div className="hash-box">
            <span>Readings digest · SHA-256</span>
            <code>{digest ?? "No stored readings yet"}</code>
            <small>
              {digest
                ? signed
                  ? `Signature verified offline against the P-256 key inside the token (${signature.claims?.rows ?? storedReadings} rows).`
                  : signature.state === "checking"
                    ? "Checking the gateway signature…"
                    : signatureMismatch
                      ? "The signed digest does not match the stored rows."
                      : signature.state === "invalid"
                        ? signature.reason ?? "The attached signature does not verify."
                        : `Hash of the ${storedReadings} stored reading${storedReadings === 1 ? "" : "s"} behind this export. No gateway signature is attached.`
                : "The digest appears once the hub has stored at least one report."}
            </small>
            {signed && <span className="sig-badge valid">Signature verified · ES256</span>}
            {(signature.state === "invalid" || signatureMismatch) && (
              <span className="sig-badge invalid">Signature not verified</span>
            )}
          </div>
          <p className="fineprint">
            This preview uses prototype data. The readings can carry a gateway signature, but this is not a
            laboratory aflatoxin test.
          </p>
        </aside>
      </div>

      <section className="panel table-panel">
        <div className="panel-head">
          <div>
            <h2>Latest hardware readings</h2>
            <p>
              {reporting.length} positions have reported · {liveSeries.length} live hardware node{liveSeries.length === 1 ? "" : "s"} · {storedReadings} stored reading
              {storedReadings === 1 ? "" : "s"}
            </p>
          </div>
          <span className="muted">{reporting.length ? "Telemetry received" : "Awaiting telemetry"}</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Sphere</th><th>Zone</th><th>Temperature</th><th>Air RH</th><th>Moisture</th><th>Battery</th><th>Status</th></tr>
            </thead>
            <tbody>
              {sorted.map((node) => {
                const zone = zones.find((item) => item.id === node.zone);
                const telemetry = node.telemetry;
                const hasMoisture = telemetry?.moistureWetBasisPct != null;
                const status: Status = node.riskLevel === "UNKNOWN" || !hasMoisture ? "WATCH" : node.riskLevel === "CRITICAL" ? "RED" : node.riskLevel === "RISK" ? "WATCH" : "GREEN";
                return (
                  <tr key={node.id}>
                    <td>
                      <b>{node.id}</b>
                      <small className="muted">{telemetry?.hardwareId ?? "ID not reported"}</small>
                    </td>
                    <td>{zone?.name ?? node.zone}</td>
                    <td>{telemetry?.temperatureC == null ? "—" : `${telemetry.temperatureC.toFixed(1)} °C`}</td>
                    <td>{telemetry?.humidityPct == null ? "—" : `${telemetry.humidityPct.toFixed(1)}%`}</td>
                    <td><b>{telemetry?.moistureWetBasisPct == null ? "—" : `${telemetry.moistureWetBasisPct.toFixed(1)}%`}</b></td>
                    <td>{telemetry?.batteryV == null ? "—" : `${telemetry.batteryV.toFixed(2)} V`}</td>
                    <td><span className={`status-chip ${status}`}><i className={`status-dot ${status}`} />{hasMoisture ? LABEL[status] : "Awaiting moisture"}</span></td>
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
                    <td>
                      <b>{series.nodeId}</b>
                      <small className="muted">{series.hardwareId ?? "Live hub"}</small>
                    </td>
                    <td>Live hub</td>
                    <td>{last?.temperatureC == null ? "—" : `${last.temperatureC.toFixed(1)} °C`}</td>
                    <td>—</td>
                    <td><b>{moisture == null ? "—" : `${moisture.toFixed(1)}%`}</b></td>
                    <td>—</td>
                    <td><span className={`status-chip ${status}`}><i className={`status-dot ${status}`} />{moisture == null ? "Awaiting moisture" : LABEL[status]}</span></td>
                  </tr>
                );
              })}
              {!sorted.length && !liveSeries.length && <tr><td colSpan={7} className="muted">No hardware telemetry has reached the API yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
