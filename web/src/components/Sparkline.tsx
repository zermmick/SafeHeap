import { band, statusFor, type Mode, type ReadingPoint } from "../data";

const WIDTH = 240;
const HEIGHT = 54;
const PAD = 6;

interface Props {
  points: ReadingPoint[];
  mode: Mode;
}

/**
 * The stored moisture reports for one sphere. It draws only what the API
 * returned: no smoothing, no interpolated history. With fewer than two
 * measured points there is no line to draw, so it says so.
 */
export default function Sparkline({ points, mode }: Props) {
  const measured = points.filter(
    (point): point is ReadingPoint & { moistureWetBasisPct: number } =>
      point.moistureWetBasisPct != null,
  );

  if (measured.length === 0) {
    return (
      <p className="spark-empty">
        {points.length
          ? "The stored report carries no moisture value yet."
          : "No stored reports for this sphere yet."}
      </p>
    );
  }
  if (measured.length === 1) {
    return <p className="spark-empty">One moisture report so far. A trend appears after the next packet.</p>;
  }

  const spec = band(mode);
  const values = measured.map((point) => point.moistureWetBasisPct);
  const low = Math.min(...values, spec.targetLow);
  const high = Math.max(...values, spec.targetHigh);
  const span = Math.max(high - low, 1);
  const x = (index: number) => PAD + (index / (measured.length - 1)) * (WIDTH - PAD * 2);
  const y = (value: number) => HEIGHT - PAD - ((value - low) / span) * (HEIGHT - PAD * 2);

  const line = measured
    .map(
      (point, index) =>
        `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(point.moistureWetBasisPct).toFixed(1)}`,
    )
    .join(" ");
  const first = measured[0].moistureWetBasisPct;
  const last = measured[measured.length - 1];
  const tone = statusFor(mode, last.moistureWetBasisPct).toLowerCase();
  const bandTop = y(spec.targetHigh);
  const bandHeight = Math.max(1, y(spec.targetLow) - bandTop);

  return (
    <>
      <svg
        className="spark"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`Moisture trend across ${measured.length} reports, from ${first.toFixed(1)} to ${last.moistureWetBasisPct.toFixed(1)} percent wet basis`}
      >
        <rect
          className="spark-band"
          x={PAD}
          y={bandTop}
          width={WIDTH - PAD * 2}
          height={bandHeight}
        />
        <line
          className="spark-danger"
          x1={PAD}
          x2={WIDTH - PAD}
          y1={y(spec.dangerAt)}
          y2={y(spec.dangerAt)}
        />
        <path className="spark-line" d={line} />
        <circle
          className={`spark-dot ${tone}`}
          cx={x(measured.length - 1)}
          cy={y(last.moistureWetBasisPct)}
          r={3}
        />
      </svg>
      <span className="spark-foot">
        <span>
          {first.toFixed(1)} → {last.moistureWetBasisPct.toFixed(1)}% wb
        </span>
        <span>
          {measured.length} reports · target {spec.targetLow}–{spec.targetHigh}%
        </span>
      </span>
    </>
  );
}
