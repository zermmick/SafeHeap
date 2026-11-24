import { batchSummary, thresholds, type BatchMeta, type Mode, type Point, type Status, type Zone } from "../data";
import DryingCurve from "./DryingCurve";

interface Props {
  batch: BatchMeta;
  zones: Zone[];
  curve: Point[];
  mode: Mode;
  frame: number;
  risk: number;
  onOpenCertificate: () => void;
}

const LABEL: Record<Status, string> = { GREEN: "Stable", WATCH: "Watch", RED: "Act now" };

export default function ExporterView({ batch, zones, curve, mode, frame, risk, onOpenCertificate }: Props) {
  const summary = batchSummary(zones);
  const current = curve[frame] ?? curve[curve.length - 1];
  const red = zones.some((z) => z.status === "RED");
  const sorted = [...zones].sort((a, b) => b.emc - a.emc).slice(0, 6);
  const { targetLow, targetHigh } = thresholds(mode);

  return (
    <div className="view">
      <div className="section-head">
        <div>
          <p className="eyebrow">Exporter portal · {batch.id}</p>
          <h1>Every batch leaves a record.</h1>
          <p className="lede">
            The drying curve, the zone map and the device list travel with the lot — so a buyer can check the process,
            not just the price.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn btn-ghost" onClick={onOpenCertificate}>
            Preview certificate
          </button>
          <button className="btn btn-primary" onClick={onOpenCertificate}>
            Download PDF
          </button>
        </div>
      </div>

      <div className="kpi-row">
        <article className="kpi">
          <span>Current moisture</span>
          <strong>{current.mc.toFixed(1)}<small>% wb</small></strong>
          <em>Target {targetLow}–{targetHigh}%</em>
        </article>
        <article className="kpi">
          <span>Wettest zone</span>
          <strong>{summary.max.toFixed(1)}<small>%</small></strong>
          <em>{red ? "Above the action line" : "Inside the safe band"}</em>
        </article>
        <article className="kpi">
          <span>Batch weight</span>
          <strong>{batch.weightKg.toLocaleString("en-IN")}<small>kg</small></strong>
          <em>{batch.nodes} spheres · 9 zones</em>
        </article>
        <article className={`kpi ${red ? "alert" : ""}`}>
          <span>Certificate</span>
          <strong>{red ? "Draft" : "Ready"}</strong>
          <em>{red ? "Resolve the red zone first" : "Hash chain verified"}</em>
        </article>
      </div>

      <div className="exporter-layout">
        <section className="panel chart-panel">
          <div className="panel-head">
            <div>
              <h2>Drying curve</h2>
              <p>{mode === "copra" ? "Copra · food-safety profile" : "Coco peat · export QA profile"}</p>
            </div>
            <div className="chart-legend">
              <span><i className="swatch clay" /> Moisture</span>
              <span><i className="swatch green" /> Target band</span>
              <span><i className="swatch red" /> Action line</span>
            </div>
          </div>
          <DryingCurve points={curve} mode={mode} frame={frame} />
          <div className="chart-foot">
            <span>96 snapshots · one every 15 minutes</span>
            <span>Last reading {current.temp.toFixed(1)} °C</span>
          </div>
        </section>

        <aside className="panel meta-panel">
          <h2>Batch record</h2>
          <dl>
            <div><dt>Batch</dt><dd>{batch.id}</dd></div>
            <div><dt>Yard</dt><dd>{batch.yard}</dd></div>
            <div><dt>Started</dt><dd>{batch.started}</dd></div>
            <div><dt>Crop mode</dt><dd>{mode === "copra" ? "MODE_COPRA" : "MODE_COCO_PEAT"}</dd></div>
            <div><dt>Calibration</dt><dd>{batch.calibration}</dd></div>
            <div><dt>Risk index</dt><dd>{risk} / 100</dd></div>
          </dl>
          <div className="hash-box">
            <span>SHA-256 chain head</span>
            <code>{batch.hash}</code>
            <small><i className="status-dot GREEN" /> HMAC verified at gateway</small>
          </div>
          <p className="fineprint">
            This is a process record. It is tamper-evident, not a laboratory aflatoxin test. Sampling and lab
            verification are still required at export.
          </p>
        </aside>
      </div>

      <section className="panel table-panel">
        <div className="panel-head">
          <div>
            <h2>Latest readings</h2>
            <p>Highest moisture first · all 30 spheres reporting</p>
          </div>
          <span className="muted">Updated 2 min ago</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Zone</th>
                <th>Depth</th>
                <th>Temp</th>
                <th>RH</th>
                <th>Moisture</th>
                <th>Pads</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((z) => (
                <tr key={z.id}>
                  <td><b>{z.id}</b> <span className="muted">{z.name}</span></td>
                  <td>{z.depth}</td>
                  <td>{z.temp.toFixed(1)} °C</td>
                  <td>{z.rh}%</td>
                  <td><b>{z.emc.toFixed(1)}%</b></td>
                  <td>{z.pads}/4</td>
                  <td>
                    <span className={`status-chip ${z.status}`}>
                      <i className={`status-dot ${z.status}`} />
                      {LABEL[z.status]}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
