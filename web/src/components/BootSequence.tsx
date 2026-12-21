import { useEffect, useState } from "react";

/**
 * Short boot: 27 sensor points snap into a 3 × 3 × 3 lattice.
 * It carries no readings and never waits for the API.
 */
export default function BootSequence({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const out = window.setTimeout(() => setLeaving(true), 860);
    const done = window.setTimeout(onDone, 1120);
    const skip = () => {
      window.clearTimeout(out);
      window.clearTimeout(done);
      onDone();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Enter" || event.key === " ") skip();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(out);
      window.clearTimeout(done);
      window.removeEventListener("keydown", onKey);
    };
  }, [onDone]);

  const layers = ["Surface", "Mid-core", "Bottom"];

  return (
    <div
      className={`boot ${leaving ? "is-leaving" : ""}`}
      role="status"
      aria-live="polite"
      onClick={onDone}
    >
      <div className="boot-inner">
        <div className="boot-grid" aria-hidden="true">
          {layers.map((layer, layerIndex) => (
            <div className="boot-layer" key={layer}>
              {Array.from({ length: 9 }, (_, dot) => {
                const index = layerIndex * 9 + dot;
                return (
                  <i
                    key={dot}
                    style={
                      {
                        "--i": index,
                        "--x": dot % 3,
                        "--y": Math.floor(dot / 3),
                        "--row": layerIndex,
                      } as React.CSSProperties
                    }
                  />
                );
              })}
            </div>
          ))}
        </div>
        <div className="boot-copy">
          <strong>SafeHeap</strong>
          <span>27 sensing points · 3 layers</span>
        </div>
        <div className="boot-rule" aria-hidden="true"><i /></div>
      </div>
    </div>
  );
}
