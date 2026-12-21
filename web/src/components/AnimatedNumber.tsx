import { useEffect, useRef, useState } from "react";

/**
 * Short count-up for headline measurements. It only animates a number the API
 * already returned; it never supplies a fallback value. Reduced motion jumps
 * straight to the reported figure.
 */
export default function AnimatedNumber({
  value,
  digits = 0,
  duration = 650,
  className,
}: {
  value: number | null;
  digits?: number;
  duration?: number;
  className?: string;
}) {
  const [shown, setShown] = useState(0);
  const previous = useRef(0);

  useEffect(() => {
    if (value == null) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      previous.current = value;
      setShown(value);
      return;
    }
    const from = previous.current;
    const delta = value - from;
    if (delta === 0) return;
    let frame = 0;
    const startedAt = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - (1 - progress) ** 3;
      setShown(from + delta * eased);
      if (progress < 1) frame = requestAnimationFrame(tick);
      else previous.current = value;
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, duration]);

  if (value == null) return <span className={className}>—</span>;
  return <span className={className}>{shown.toFixed(digits)}</span>;
}
