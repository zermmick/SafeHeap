import type { Mode, Point } from "../data";
import { thresholds } from "../data";

interface Props {
  points: Point[];
  mode: Mode;
  frame: number;
}

const W = 760;
const H = 280;
const PAD = { l: 44, r: 18, t: 18, b: 34 };

export default function DryingCurve({ points, mode, frame }: Props) {
  const { dangerAt: danger, targetLow, targetHigh } = thresholds(mode);
  const maxY = 50;
  const x = (i: number) => PAD.l + (i / (points.length - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v / maxY) * (H - PAD.t - PAD.b);

  const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.mc).toFixed(1)}`).join(" ");
  const area = `${line} L${x(points.length - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const current = points[frame] ?? points[points.length - 1];

  return (
    <svg className="curve" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Moisture drying curve for ${mode}`}>
      <defs>
        <linearGradient id="curveFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#22483a" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#22483a" stopOpacity="0" />
        </linearGradient>
      </defs>

      {[10, 20, 30, 40, 50].map((v) => (
        <g key={v}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="grid-line" />
          <text x={PAD.l - 9} y={y(v) + 4} className="axis-label" textAnchor="end">
            {v}
          </text>
        </g>
      ))}

      {mode === "peat" ? (
        <rect
          x={PAD.l}
          y={y(targetHigh)}
          width={W - PAD.l - PAD.r}
          height={y(targetLow) - y(targetHigh)}
          className="target-band"
        />
      ) : (
        <rect
          x={PAD.l}
          y={y(targetHigh)}
          width={W - PAD.l - PAD.r}
          height={y(targetLow) - y(targetHigh)}
          className="target-band"
        />
      )}

      <line x1={PAD.l} x2={W - PAD.r} y1={y(danger)} y2={y(danger)} className="danger-line" />
      <text x={W - PAD.r} y={y(danger) - 7} className="danger-label" textAnchor="end">
        {mode === "copra" ? "12% danger" : "18% over-dry / mould limit"}
      </text>

      <path d={area} fill="url(#curveFill)" />
      <path d={line} className="curve-line" />

      <line x1={x(frame)} x2={x(frame)} y1={PAD.t} y2={H - PAD.b} className="cursor-line" />
      <circle cx={x(frame)} cy={y(current.mc)} r="5.5" className="cursor-dot" />
      <g>
        <rect x={Math.min(x(frame) + 10, W - 138)} y={PAD.t + 6} width="124" height="44" rx="2" className="cursor-tag" />
        <text x={Math.min(x(frame) + 22, W - 126)} y={PAD.t + 24} className="cursor-tag-label">
          Day {(current.hour / 24).toFixed(1)}
        </text>
        <text x={Math.min(x(frame) + 22, W - 126)} y={PAD.t + 41} className="cursor-tag-value">
          {current.mc.toFixed(1)}% wb
        </text>
      </g>

      {[0, 24, 48, 72, 96].filter((d) => d <= points[points.length - 1].hour).map((d) => (
        <text key={d} x={x(Math.min(d * 4, points.length - 1))} y={H - 10} className="axis-label" textAnchor="middle">
          D{d / 24}
        </text>
      ))}

      <text x={PAD.l} y={12} className="axis-title">
        MOISTURE · % WET BASIS
      </text>
    </svg>
  );
}
