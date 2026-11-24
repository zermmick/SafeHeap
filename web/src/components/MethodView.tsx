import type { Mode } from "../data";

const STEPS = [
  {
    n: "01",
    title: "Sense both air and kernel",
    body: "An SHT4x reads the interstitial air. Four copper pads behind the shell read the dielectric shift of whatever presses against it, and reject a face that is only an air gap.",
  },
  {
    n: "02",
    title: "Decide on the edge",
    body: "The ESP32 converts wet to dry basis, runs a copra isotherm, and combines it with contact time and temperature. The answer is a zone colour and a risk index — no cloud round trip.",
  },
  {
    n: "03",
    title: "Record and hand over",
    body: "The gateway keeps an offline log, drives the yard board, and syncs a hash-chained batch record. The exporter gets a curve and a PDF they can check.",
  },
];

const ARCH = ["Sensor sphere", "ESP-NOW LR", "Edge gateway", "Rust API", "TypeScript portal"];

export default function MethodView({ mode }: { mode: Mode }) {
  const target = mode === "copra" ? "6–7% wb" : "15–18% wb";
  const danger = mode === "copra" ? "above 12% wb" : "above 18% or below 12%";

  return (
    <div className="view method">
      <section className="method-hero">
        <div>
          <p className="eyebrow">The method · {mode === "copra" ? "copra" : "coco peat"} profile</p>
          <h1>The safety loop stays in the yard.</h1>
          <p className="lede">
            SafeHeap is not a dashboard that happens to have sensors. It is a local control loop: the sphere, the
            gateway and the traffic light keep working when the internet does not.
          </p>
          <div className="method-facts">
            <span><b>{target}</b> target band</span>
            <span><b>{danger}</b> action window</span>
            <span><b>₹0</b> SIM and cloud at pilot</span>
          </div>
        </div>
        <div className="method-art" aria-hidden="true">
          <div className="orb">
            <span className="orb-ring" />
            <span className="orb-core" />
            <span className="orb-pad p1" />
            <span className="orb-pad p2" />
            <span className="orb-pad p3" />
            <span className="orb-pad p4" />
          </div>
          <p>4 pads · through-shell sensing</p>
        </div>
      </section>

      <section className="steps">
        {STEPS.map((s) => (
          <article key={s.n} className="step">
            <span className="step-n">{s.n}</span>
            <h2>{s.title}</h2>
            <p>{s.body}</p>
          </article>
        ))}
      </section>

      <section className="panel arch-panel">
        <div className="panel-head">
          <div>
            <h2>One flow, two modes</h2>
            <p>The same payload runs copra or coco peat; only the thresholds and the clock change.</p>
          </div>
          <span className="pill green">Offline-first</span>
        </div>
        <div className="arch-row">
          {ARCH.map((a, i) => (
            <div className="arch-item" key={a}>
              <span>{a}</span>
              {i < ARCH.length - 1 && <i aria-hidden="true">→</i>}
            </div>
          ))}
        </div>
        <p className="fineprint">
          Alerts: local Wi-Fi board + gateway. Records: batched JSON to Firebase Spark, or a phone hotspot at the end
          of the batch. The PDF is generated in the browser.
        </p>
      </section>

      <section className="scope-grid">
        <article className="panel">
          <h2>What this prototype does</h2>
          <ul className="ticks">
            <li>Renders nine zones from a mock batch of 30 spheres</li>
            <li>Separates air-gap faces from real contact in the payload</li>
            <li>Switches copra and coco-peat thresholds</li>
            <li>Produces a printable batch record with a chain head</li>
          </ul>
        </article>
        <article className="panel">
          <h2>What it does not claim</h2>
          <ul className="crosses">
            <li>No laboratory aflatoxin result</li>
            <li>No “germination in N hours” countdown</li>
            <li>No field-calibrated dielectric constants yet</li>
            <li>No cellular, IVR or cloud AI in the MVP</li>
          </ul>
        </article>
      </section>

      <p className="source-note">
        Threshold anchors: copra ≤12% wb for sun/hot-air drying (FAO); 6–7% wb storage target (Philippine BAFS);
        aflatoxin risk at aw &gt; 0.82. EU 2023/915: aflatoxin B1 2–8 ppb for oilseeds; US FDA 20 ppb total.
      </p>
    </div>
  );
}
