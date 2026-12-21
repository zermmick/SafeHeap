import { useEffect, useState } from "react";
import { AW_GATE, statusFor, thresholds, type Mode, type Status } from "../data";

const FLOW = [
  {
    key: "sense",
    n: "01",
    kicker: "Sense",
    title: "Sphere",
    device: "ESP32-C3 · SHT4x · 4 copper pads",
    passes: "Air temperature, humidity and four pad readings become one local moisture value and a risk band.",
    limit: "One reading covers one sphere, not the whole heap. Bands are prototype limits.",
  },
  {
    key: "decide",
    n: "02",
    kicker: "Edge decision",
    title: "Hub",
    device: "ESP-NOW · lamp · siren · microSD",
    passes: "The highest active sphere risk wins. The hub holds its lamp and siren and drops silent spheres from the decision.",
    limit: "The hub has no Wi-Fi. This web app never drives the lane lamp or siren.",
  },
  {
    key: "record",
    n: "03",
    kicker: "Signed record",
    title: "API",
    device: "Rust API · SHA-256 · ECDSA P-256",
    passes: "The bridge posts packets. The API stores each row, returns a SHA-256 digest and verifies the gateway signature.",
    limit: "Store-and-forward is not built. A web check does not replace field calibration.",
  },
];

const STATUS_WORD: Record<Status, string> = { GREEN: "Within band", WATCH: "Watch", RED: "Critical" };

function FlowArt({ active }: { active: string }) {
  return (
    <svg className="flow-art" viewBox="0 0 760 170" role="img" aria-label="Sensing to edge decision to signed record diagram">
      <defs>
        <marker id="m-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 10 5 0 10Z" fill="currentColor" />
        </marker>
      </defs>
      {/* Sphere: three layers and pads */}
      <g className={`flow-node-art ${active === "sense" ? "is-active" : ""}`}>
        <circle cx="112" cy="82" r="50" fill="none" stroke="currentColor" strokeWidth="1.2" />
        {[52, 82, 112].map((y, row) =>
          [72, 102, 132].map((x, col) => (
            <circle key={`${row}-${col}`} cx={x + (row === 1 ? 10 : 0)} cy={y - 6} r={row === 1 ? 7 : 5} fill="currentColor" opacity={row === 1 ? 1 : 0.45} />
          )),
        )}
        <path d="M50 112c16 10 32 14 52 16M50 54c18-8 36-12 58-16" fill="none" stroke="currentColor" strokeWidth="1" opacity=".5" />
        <text x="112" y="158" textAnchor="middle">27 spheres</text>
      </g>

      {/* Link 1 */}
      <g className={`flow-link-art ${active === "sense" || active === "decide" ? "is-active" : ""}`}>
        <path d="M190 82H330" fill="none" stroke="currentColor" strokeWidth="1.4" strokeDasharray="4 5" />
        <path d="M310 82h20" fill="none" stroke="currentColor" strokeWidth="1.6" markerEnd="url(#m-arrow)" />
        <text x="260" y="66" textAnchor="middle">ESP-NOW</text>
        <text x="260" y="104" textAnchor="middle" className="flow-sub">no internet needed</text>
        {active === "decide" && <circle r="4" fill="currentColor"><animateMotion dur="1.8s" repeatCount="indefinite" path="M190 82H330" /></circle>}
      </g>

      {/* Hub */}
      <g className={`flow-node-art ${active === "decide" ? "is-active" : ""}`}>
        <rect x="346" y="108" width="66" height="22" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M379 108V58M379 58l-22-14M379 58l22-14" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <circle cx="357" cy="44" r="9" fill="currentColor" />
        <circle cx="379" cy="34" r="12" fill="currentColor" opacity=".9" />
        <circle cx="401" cy="44" r="9" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <text x="379" y="158" textAnchor="middle">Lamp + siren</text>
      </g>

      {/* Link 2 */}
      <g className={`flow-link-art ${active === "decide" || active === "record" ? "is-active" : ""}`}>
        <path d="M446 82H588" fill="none" stroke="currentColor" strokeWidth="1.4" strokeDasharray="4 5" />
        <path d="M568 82h20" fill="none" stroke="currentColor" strokeWidth="1.6" markerEnd="url(#m-arrow)" />
        <text x="516" y="66" textAnchor="middle">HTTPS</text>
        <text x="516" y="104" textAnchor="middle" className="flow-sub">packet rows</text>
        {active === "record" && <circle r="4" fill="currentColor"><animateMotion dur="1.8s" repeatCount="indefinite" path="M446 82H588" /></circle>}
      </g>

      {/* Record */}
      <g className={`flow-node-art ${active === "record" ? "is-active" : ""}`}>
        <rect x="606" y="34" width="102" height="104" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M622 58h70M622 74h54M622 90h64M622 106h40" stroke="currentColor" strokeWidth="2" opacity=".75" />
        <circle cx="694" cy="120" r="10" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="m689 120 4 4 7-8" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <text x="657" y="158" textAnchor="middle">Digest + signature</text>
      </g>
    </svg>
  );
}

export default function MethodView({ mode, onMode }: { mode: Mode; onMode: (mode: Mode) => void }) {
  const [active, setActive] = useState("sense");
  const [crop, setCrop] = useState<Mode>(mode);
  const [moisture, setMoisture] = useState(11.2);
  const [line, setLine] = useState<"watch" | "action">("action");

  useEffect(() => {
    setCrop(mode);
  }, [mode]);

  const step = FLOW.find((item) => item.key === active) ?? FLOW[0];
  const spec = thresholds(crop);
  const status = statusFor(crop, moisture);
  const maxMoisture = 26;
  const thresholdValue = line === "watch" ? spec.watchAt : spec.dangerAt;
  const thresholdCrossed =
    line === "watch"
      ? moisture >= spec.watchAt
      : spec.dangerInclusive
        ? moisture >= spec.dangerAt
        : moisture > spec.dangerAt;

  const W = 680;
  const PAD = 28;
  const x = (value: number) => PAD + (value / maxMoisture) * (W - PAD * 2);

  function changeCrop(next: Mode) {
    setCrop(next);
    onMode(next);
  }

  return (
    <div className="view method">
      <header className="page-head method-head">
        <div>
          <span className="eyebrow">METHOD / {mode === "copra" ? "COPRA" : "COCO PEAT"}</span>
          <h1>Read the <em>line.</em></h1>
        </div>
        <div className="method-facts">
          <span><b>{spec.targetLow}–{spec.targetHigh}%</b>Target · wb</span>
          <span><b>{crop === "copra" ? `${spec.watchAt} / ${spec.dangerAt}%` : `${spec.lowAt}–${spec.dangerAt}%`}</b>{crop === "copra" ? "Watch / action" : "Operating band"}</span>
          <span><b>LOCAL</b>Alarm on hub</span>
        </div>
      </header>

      <section className="method-section" aria-labelledby="method-flow-title">
        <div className="section-line-head">
          <div>
            <span className="eyebrow">01 / THE PATH OF ONE READING</span>
            <h2 id="method-flow-title">Sense → decide → <em>sign.</em></h2>
          </div>
          <p className="section-note">Choose a stage. The diagram highlights what it receives and hands on.</p>
        </div>

        <div className="m-flow" role="group" aria-label="Reading path stages">
          {FLOW.map((item, index) => (
            <div className="m-flow-slot" key={item.key}>
              <button
                type="button"
                className={`m-node ${active === item.key ? "is-active" : ""}`}
                onClick={() => setActive(item.key)}
                onFocus={() => setActive(item.key)}
                aria-pressed={active === item.key}
                aria-controls="method-readout"
              >
                <span className="m-node-n">{item.n}</span>
                <span className="m-node-kicker">{item.kicker}</span>
                <strong>{item.title}</strong>
                <small>{item.device}</small>
              </button>
              {index < FLOW.length - 1 && (
                <span className={`m-link ${active === item.key || active === FLOW[index + 1].key ? "is-on" : ""}`} aria-hidden="true">
                  <span>{index === 0 ? "ESP-NOW" : "HTTPS"}</span>
                  <i><b /></i>
                </span>
              )}
            </div>
          ))}
        </div>

        <div className="m-stage">
          <div className="m-diagram">
            <FlowArt active={active} />
          </div>
          <div className="m-readout" id="method-readout" aria-live="polite">
            <span className="eyebrow">{step.n} / {step.kicker}</span>
            <h3>{step.title}</h3>
            <p>{step.passes}</p>
            <div className="m-limit">
              <b>Prototype limit</b>
              <span>{step.limit}</span>
            </div>
          </div>
        </div>
      </section>

      <section className="method-section" aria-labelledby="method-play-title">
        <div className="section-line-head">
          <div>
            <span className="eyebrow">02 / PROTOTYPE PLAYGROUND</span>
            <h2 id="method-play-title">One rule, <em>two values.</em></h2>
          </div>
          <p className="section-note">Crop and moisture feed the same threshold function the yard uses.</p>
        </div>

        <div className="playground">
          <div className="playground-controls">
            <div className="pg-group">
              <span className="pg-label">Crop</span>
              <div className="mode-switch on-paper" role="group" aria-label="Playground crop">
                <button type="button" className={crop === "copra" ? "active" : ""} onClick={() => changeCrop("copra")} aria-pressed={crop === "copra"}>Copra</button>
                <button type="button" className={crop === "peat" ? "active" : ""} onClick={() => changeCrop("peat")} aria-pressed={crop === "peat"}>Coco peat</button>
              </div>
            </div>

            <label className="pg-slider" htmlFor="pg-moisture">
              <span className="pg-label">Moisture</span>
              <output>{moisture.toFixed(1)}% wb</output>
              <input
                id="pg-moisture"
                type="range"
                min={2}
                max={24}
                step={0.1}
                value={moisture}
                onChange={(event) => setMoisture(Number(event.target.value))}
              />
              <span className="pg-range"><span>2%</span><span>24%</span></span>
            </label>

            <div className="pg-group">
              <span className="pg-label">Emphasise line</span>
              <div className="seg-control on-paper" role="group" aria-label="Threshold line to check">
                <button type="button" className={line === "watch" ? "active" : ""} onClick={() => setLine("watch")} aria-pressed={line === "watch"}>Watch {spec.watchAt}%</button>
                <button type="button" className={line === "action" ? "active" : ""} onClick={() => setLine("action")} aria-pressed={line === "action"}>
                  {crop === "copra" ? `Action ${spec.dangerAt}%` : `Upper ${spec.dangerAt}%`}
                </button>
              </div>
            </div>
          </div>

          <div className="playground-result" aria-live="polite">
            <div className="pg-result-head">
              <span className="pg-label">Result</span>
              <span className={`pg-status ${status.toLowerCase()}`}><i aria-hidden="true" />{STATUS_WORD[status]}</span>
            </div>

            <div className="pg-gauge">
              <svg viewBox={`0 0 ${W} 130`} role="img" aria-label={`Moisture ${moisture.toFixed(1)} percent wet basis for ${crop}. Status ${STATUS_WORD[status]}.`}>
                <rect x={x(spec.targetLow)} y="44" width={Math.max(2, x(spec.targetHigh) - x(spec.targetLow))} height="26" className="pg-band" />
                <line x1={x(0)} x2={x(maxMoisture)} y1="57" y2="57" className="pg-axis" />
                {crop === "peat" && spec.lowAt != null && (
                  <>
                    <line x1={x(spec.lowAt)} x2={x(spec.lowAt)} y1="32" y2="82" className="pg-line low" />
                    <text x={x(spec.lowAt)} y="100" textAnchor="middle" className="pg-tick">low {spec.lowAt}</text>
                  </>
                )}
                <line x1={x(spec.watchAt)} x2={x(spec.watchAt)} y1="32" y2="82" className={`pg-line watch ${line === "watch" ? "focus" : ""}`} />
                <line x1={x(spec.dangerAt)} x2={x(spec.dangerAt)} y1="32" y2="82" className={`pg-line action ${line === "action" ? "focus" : ""}`} />
                <text x={x(spec.targetLow)} y="26" textAnchor="middle" className="pg-tick">target {spec.targetLow}</text>
                <text x={x(spec.watchAt)} y="100" textAnchor="middle" className="pg-tick">watch {spec.watchAt}</text>
                <text x={x(spec.dangerAt)} y="100" textAnchor="middle" className="pg-tick">{crop === "copra" ? "action" : "upper"} {spec.dangerAt}</text>
                <line x1={x(moisture)} x2={x(moisture)} y1="34" y2="84" className="pg-cursor" />
                <circle cx={x(moisture)} cy="57" r="6" className={`pg-dot ${status.toLowerCase()}`} />
                <text x={x(moisture)} y="118" textAnchor="middle" className="pg-cursor-label">{moisture.toFixed(1)}%</text>
                <text x={x(0)} y="100" textAnchor="middle" className="pg-tick">0</text>
                <text x={x(maxMoisture)} y="100" textAnchor="middle" className="pg-tick">{maxMoisture}</text>
              </svg>
            </div>

            <p className="pg-rule">
              <code>statusFor("{crop}", {moisture.toFixed(1)})</code> → <b>{status}</b>
            </p>
            <p className="pg-explain">
              {moisture.toFixed(1)}% is {thresholdCrossed ? "past" : "below"} the {line === "watch" ? "watch" : crop === "copra" ? "action" : "upper"} line at {thresholdValue}% wb.
              {crop === "copra"
                ? ` Target ${spec.targetLow}–${spec.targetHigh}% · watch ${spec.watchAt}% · action ${spec.dangerAt}% inclusive.`
                : ` Target ${spec.targetLow}–${spec.targetHigh}% · low ${spec.lowAt}% · upper ${spec.dangerAt}% · watch ${spec.watchAt}%.`}
            </p>
            <p className="pg-note">
              Method illustration only. This playground uses the shared threshold rule, not live sensor readings.
            </p>
          </div>
        </div>
      </section>

      <section className="method-limits" aria-label="Scope and limits">
        <div className="method-limits-head">
          <span className="eyebrow">03 / WHAT THIS IS</span>
          <h2>Honest by <em>design.</em></h2>
        </div>
        <div className="method-limits-grid">
          <div>
            <h3>Does</h3>
            <ul className="ticks">
              <li>Keeps planned, registered, reporting and recovered counts separate.</li>
              <li>Streams live hub packets with radio-estimated positions.</li>
              <li>Stores readings with a SHA-256 digest and ECDSA P-256 check.</li>
              <li>Exports readings CSV, recovery CSV and a printable process record.</li>
            </ul>
          </div>
          <div>
            <h3>Does not</h3>
            <ul className="crosses">
              <li>No laboratory aflatoxin test.</li>
              <li>No validated time-to-danger forecast.</li>
              <li>No field calibration for every yard.</li>
              <li>No web control of the lamp, siren or alarm decision.</li>
              <li>No surveyed coordinates for radio positions.</li>
              <li>No replay of un-uploaded readings.</li>
            </ul>
          </div>
        </div>
        <div className="method-anchors">
          <p>
            <b>Bands {crop === "copra" ? "copra" : "coco peat"}.</b>{" "}
            {crop === "copra"
              ? `Target ${spec.targetLow}–${spec.targetHigh}% wb. Watch at ${spec.watchAt}%. Action at ${spec.dangerAt}% wb and above.`
              : `Target ${spec.targetLow}–${spec.targetHigh}% wb. Watch at ${spec.watchAt}%. Flagged below ${spec.lowAt}% or above ${spec.dangerAt}% wb.`}{" "}
            Bands come from <code>shared/thresholds.json</code>.
          </p>
          <p>
            Anchors: FAO 12% wb; BAFS 6–7% wb; aflatoxin aw &gt; {AW_GATE}. Reference points, not a certified calibration.
          </p>
        </div>
      </section>
    </div>
  );
}
