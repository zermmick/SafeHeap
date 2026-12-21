import { useState, type PointerEvent } from "react";
import type { Mode, Point } from "../data";
import { thresholds } from "../data";

interface Props {
  points: Point[];
  mode: Mode;
  frame: number;
}

const W = 760;
const H = 300;
const PAD = { l: 46, r: 16, t: 14, b: 34 };

export default function DryingCurve({ points, mode, frame }: Props) {
  const { dangerAt: danger, targetLow, targetHigh } = thresholds(mode);
  const [hover, setHover] = useState<number | null>(null);
  const maxY = 50;
  const activeIndex = hover ?? Math.min(frame, points.length - 1);
  const current = points[activeIndex] ?? points[points.length - 1];

  if (!points.length) {
    return <p className="curve-empty">The API returned no curve points for this batch.</p>;
  }

  const x = (i: number) => PAD.l + (i / Math.max(1, points.length - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v / maxY) * (H - PAD.t - PAD.b);

  const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.mc).toFixed(1)}`).join(" ");
  const area = `${line} L${x(points.length - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const maxHour = points[points.length - 1].hour;

  function onMove(event: PointerEvent<SVGRectElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    setHover(Math.round(ratio * (points.length - 1)));
  }

  return (
    <div className="curve-wrap">
      <svg className="curve" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Illustrative drying profile for ${mode}. Move across the curve to read day and moisture.`}>
        <defs>
          <linearGradient id="curveFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#234b3a" stopOpacity="0.2" />
            <stop offset="100%" stopColor="#234b3a" stopOpacity="0" />
          </linearGradient>
        </defs>

        {[10, 20, 30, 40, 50].map((v) => (
          <g key={v}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="grid-line" />
            <text x={PAD.l - 10} y={y(v) + 4} className="axis-label" textAnchor="end">{v}</text>
          </g>
        ))}

        <rect
          x={PAD.l}
          y={y(targetHigh)}
          width={W - PAD.l - PAD.r}
          height={y(targetLow) - y(targetHigh)}
          className="target-band"
        />
        <text x={W - PAD.r} y={y(targetHigh) - 7} className="threshold-label" textAnchor="end">
          Target {targetLow}–{targetHigh}%
        </text>
        <line x1={PAD.l} x2={W - PAD.r} y1={y(danger)} y2={y(danger)} className="danger-line" />
        <text x={PAD.l + 6} y={y(danger) - 7} className="threshold-label clay">
          Action {danger}%
        </text>

        <path d={area} fill="url(#curveFill)" />
        <path d={line} className="curve-line" />

        <line x1={x(activeIndex)} x2={x(activeIndex)} y1={PAD.t} y2={H - PAD.b} className="cursor-line" />
        <circle cx={x(activeIndex)} cy={y(current.mc)} r="5.5" className="cursor-dot" />

        {hover != null && (
          <g>
            <rect x={Math.min(x(activeIndex) + 12, W - 150)} y={PAD.t + 4} width="136" height="48" rx="2" className="cursor-tag" />
            <text x={Math.min(x(activeIndex) + 24, W - 138)} y={PAD.t + 23} className="cursor-tag-label">
              Day {(current.hour / 24).toFixed(2)} · {current.temp.toFixed(1)} °C
            </text>
            <text x={Math.min(x(activeIndex) + 24, W - 138)} y={PAD.t + 42} className="cursor-tag-value">
              {current.mc.toFixed(1)}% wb
            </text>
          </g>
        )}

        {[0, 24, 48, 72, 96].filter((d) => d <= maxHour).map((d) => (
          <text key={d} x={x(points.findIndex((p) => p.hour >= d))} y={H - 12} className="axis-label" textAnchor="middle">
            D{d / 24}
          </text>
        ))}

        {/* Invisible hit area drives the hover crosshair without touching data. */}
        <rect
          x={PAD.l}
          y={PAD.t}
          width={W - PAD.l - PAD.r}
          height={H - PAD.t - PAD.b}
          fill="transparent"
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        />
      </svg>
      <p className="curve-readout" aria-live="polite">
        {hover == null
          ? `Day ${(current.hour / 24).toFixed(1)} · ${current.mc.toFixed(1)}% wb`
          : `Day ${(current.hour / 24).toFixed(2)} · ${current.mc.toFixed(1)}% wb · ${current.temp.toFixed(1)} °C`}
      </p>
    </div>
  );
}
