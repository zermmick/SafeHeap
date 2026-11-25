import { thresholds, type Mode } from "../data";

const STEPS = [
  {
    n: "01",
    title: "Sense both air and kernel",
    body: "The planned ESP32-C3 sphere uses an SHT4x and four copper pads. The hardware and its readings are not connected to this website yet.",
  },
  {
    n: "02",
    title: "Decide at the hub",
    body: "The target design sends sphere packets over ESP-NOW to an ESP32-C3 hub. Local decisions and alerts must continue when the internet is unavailable; this firmware path is still to be built and field-tested.",
  },
  {
    n: "03",
    title: "Record and hand over",
    body: "The current Rust API runs on Render and stores records in Atlas. Offline hub logging and buyer-verifiable signatures are planned, not yet implemented.",
  },
];

const ARCH = ["ESP32-C3 sphere · planned", "ESP-NOW · planned", "ESP32-C3 hub · planned", "Rust API · Render", "Atlas + website"];

export default function MethodView({ mode }: { mode: Mode }) {
  const spec = thresholds(mode);
  const target = `${spec.targetLow}–${spec.targetHigh}% wb`;
  const danger = mode === "copra" ? `above ${spec.dangerAt}% wb` : `above ${spec.dangerAt}% or below ${spec.lowAt}%`;

  return (
    <div className="view method">
      <section className="method-hero">
        <div>
          <p className="eyebrow">The method · {mode === "copra" ? "copra" : "coco peat"} profile</p>
          <h1>The safety loop stays in the yard.</h1>
          <p className="lede">
            SafeHeap is designed for local alerts when the internet is down. The current software prototype is cloud-connected; the physical sphere and hub are not yet integrated.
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
            <h2>Cloud is running; hardware is next</h2>
            <p>The Render API and Atlas are connected. The hub-to-cloud telemetry path still needs firmware and integration.</p>
          </div>
          <span className="pill amber">Hardware pending</span>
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
          Current records use the Rust API and MongoDB Atlas. The printable process record is a prototype and does not have a gateway signature yet.
        </p>
      </section>

      <section className="scope-grid">
        <article className="panel">
          <h2>What this prototype does</h2>
          <ul className="ticks">
            <li>Shows a sample 27-position 3D lattice and demo controls</li>
            <li>Connects the website to the Rust API and Atlas</li>
            <li>Prints a process-record preview</li>
          </ul>
        </article>
        <article className="panel">
          <h2>What it does not claim</h2>
          <ul className="crosses">
            <li>No laboratory aflatoxin result</li>
            <li>No “germination in N hours” countdown</li>
            <li>No physical sensor or hub is connected yet</li>
            <li>No gateway signature or offline record chain is verified yet</li>
            <li>No field-calibrated dielectric constants or danger countdown</li>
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
