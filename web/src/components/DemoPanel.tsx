import type { DemoAction } from "../api";

const ACTIONS: Array<{ action: DemoAction; label: string; hint: string }> = [
  { action: "risk", label: "Preview Orange Watch", hint: "Dashboard-only moisture simulation" },
  { action: "critical", label: "Preview Red Alert", hint: "Dashboard-only alert simulation" },
  { action: "dry", label: "Simulate Pocket Drying (Step Down)", hint: "Step the pocket one band closer to green" },
];

export default function DemoPanel({
  autoRealert,
  busy,
  onDemo,
}: {
  autoRealert: boolean;
  busy: boolean;
  onDemo: (action: DemoAction) => void;
}) {
  return (
    <div className="demo-grid">
      {ACTIONS.map((item) => (
        <button
          key={item.action}
          className="demo-btn"
          onClick={() => onDemo(item.action)}
          disabled={busy}
        >
          <b>{item.label}</b>
          <small>{item.hint}</small>
        </button>
      ))}
      <button
        className={`demo-btn toggle ${autoRealert ? "on" : ""}`}
        onClick={() => onDemo("auto")}
        aria-pressed={autoRealert}
        disabled={busy}
      >
        <b>Toggle 20s Auto Re-Alert Demo</b>
        <small>
          {autoRealert
            ? "ON · raked pockets re-alert after 20 s if they have not dried"
            : "OFF · raked pockets wait 2 hours before re-alerting"}
        </small>
      </button>
    </div>
  );
}
