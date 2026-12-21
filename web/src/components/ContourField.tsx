import { useEffect, useRef } from "react";

/**
 * Restrained topographic field behind the hero. Pointer movement bends the
 * contours by a few pixels. It is decoration only and never carries data.
 */
export default function ContourField() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 0;
    let height = 0;
    let frame = 0;
    let visible = true;
    const pointer = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };
    const start = performance.now();

    function resize() {
      if (!canvas || !context) return;
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (reduced) draw(0);
    }

    function draw(time: number) {
      if (!context) return;
      context.clearRect(0, 0, width, height);
      pointer.x += (pointer.tx - pointer.x) * 0.035;
      pointer.y += (pointer.ty - pointer.y) * 0.035;
      const t = time * 0.00006;
      const lines = width < 700 ? 9 : 14;
      const cols = width < 700 ? 16 : 30;

      for (let line = 0; line < lines; line += 1) {
        const base = (line + 0.7) / (lines + 0.4) * height;
        context.beginPath();
        for (let col = 0; col <= cols; col += 1) {
          const u = col / cols;
          const x = u * width;
          const ridge =
            Math.sin(u * 5.2 + line * 0.42 + t) * (10 + line * 0.9) +
            Math.sin(u * 11.4 - line * 0.27 - t * 0.6) * 3.5;
          const pull =
            Math.exp(-((u - pointer.x) ** 2 * 9 + ((line / lines) - pointer.y) ** 2 * 5)) *
            (22 * (pointer.y - 0.5) + 10);
          const y = base + ridge + pull;
          if (col === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        }
        context.strokeStyle = line === 4 ? "rgba(196, 86, 43, 0.2)" : "rgba(11, 26, 20, 0.115)";
        context.lineWidth = line === 4 ? 1.15 : 0.8;
        context.stroke();
      }
    }

    function tick(time: number) {
      if (visible) draw(time - start);
      frame = requestAnimationFrame(tick);
    }

    function onPointer(event: PointerEvent) {
      const rect = canvas?.getBoundingClientRect();
      if (!rect) return;
      pointer.tx = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      pointer.ty = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    }

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    const visibility = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.02 },
    );
    visibility.observe(canvas);

    if (reduced) {
      draw(0);
    } else {
      window.addEventListener("pointermove", onPointer, { passive: true });
      frame = requestAnimationFrame(tick);
    }

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      visibility.disconnect();
      window.removeEventListener("pointermove", onPointer);
    };
  }, []);

  return <canvas ref={canvasRef} className="contour-field" aria-hidden="true" />;
}
