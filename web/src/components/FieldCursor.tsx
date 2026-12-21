import { useEffect, useRef } from "react";

/**
 * Field cursor: a small clay dot with a trailing ring. It grows on controls,
 * says DRAG over a 3D stage, and gives way to the caret in text fields.
 * Fine pointers only; reduced motion and touch keep the native cursor.
 */
export default function FieldCursor() {
  const ringRef = useRef<HTMLDivElement>(null);
  const dotRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)");
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!fine.matches || reduce.matches) return;

    const ring = ringRef.current;
    const dot = dotRef.current;
    if (!ring || !dot) return;

    const root = document.documentElement;
    root.classList.add("has-field-cursor");

    let x = window.innerWidth / 2;
    let y = window.innerHeight / 2;
    let trailX = x;
    let trailY = y;
    let frame = 0;
    let shown = false;

    const move = (event: PointerEvent) => {
      x = event.clientX;
      y = event.clientY;
      if (!shown) {
        shown = true;
        trailX = x;
        trailY = y;
        ring.classList.add("is-visible");
        dot.classList.add("is-visible");
      }
      const target = event.target as Element | null;
      const field = target?.closest("input, textarea, select");
      const drag = !field && target?.closest(".stage-canvas, .hero-canvas, .story-canvas, .worker-canvas, .sim-canvas");
      const link = !field && !drag && target?.closest("a, button, [role='button'], .static-pearl, label");
      ring.classList.toggle("is-drag", Boolean(drag));
      ring.classList.toggle("is-link", Boolean(link));
      ring.classList.toggle("is-text", Boolean(field));
      dot.classList.toggle("is-hidden", Boolean(field));
    };

    const down = () => ring.classList.add("is-down");
    const up = () => ring.classList.remove("is-down");
    const leave = () => {
      shown = false;
      ring.classList.remove("is-visible");
      dot.classList.remove("is-visible");
    };

    const tick = () => {
      trailX += (x - trailX) * 0.3;
      trailY += (y - trailY) * 0.3;
      ring.style.transform = `translate3d(${trailX}px, ${trailY}px, 0) translate(-50%, -50%)`;
      dot.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
      frame = requestAnimationFrame(tick);
    };

    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    document.addEventListener("pointerleave", leave);
    frame = requestAnimationFrame(tick);

    return () => {
      root.classList.remove("has-field-cursor");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      document.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div className="field-cursor" aria-hidden="true">
      <div ref={ringRef} className="field-cursor-ring">
        <span className="field-cursor-label">Drag</span>
      </div>
      <div ref={dotRef} className="field-cursor-dot" />
    </div>
  );
}
