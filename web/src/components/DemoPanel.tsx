import type { DemoAction } from "../api";

const ACTIONS: Array<{ action: DemoAction; label: string; hint: string }> = [
  { action: "risk", label: "Watch band", hint: "Push C2 to watch" },
  { action: "critical", label: "Simulate wet pocket", hint: "C2 · critical band" },
  { action: "dry", label: "Step down", hint: "Dry one band" },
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
          type="button"
          className={`demo-btn ${item.action === "critical" ? "is-primary" : ""}`}
          onClick={() => onDemo(item.action)}
          disabled={busy}
        >
          <b>{item.label}</b>
          <small>{item.hint}</small>
        </button>
      ))}
      <button
        type="button"
        className={`demo-btn toggle ${autoRealert ? "on" : ""}`}
        onClick={() => onDemo("auto")}
        aria-pressed={autoRealert}
        disabled={busy}
      >
        <b>Auto re-alert</b>
        <small>{autoRealert ? "On · 20s" : "Off · 2h"}</small>
      </button>
    </div>
  );
}
