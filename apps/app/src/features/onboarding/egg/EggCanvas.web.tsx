/**
 * The egg's canvas on the web and in the desktop window: the browser's 2D canvas, painted through the shared
 * painter (paint.ts) so it looks as it does on a phone. Why not Skia's web canvas: it is a 2.9 MB download
 * before the first paint (the globe made the same call). While `live` it looks every animation frame and paints
 * only when the sim has stepped since (the sim steps only when something moves: sim.ts cadence), and once more on
 * any change after that, so a waiting egg costs a few paints a second and a settled screen nothing.
 */
import { useEffect, useRef } from "react";

import { useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";

import type { EggCanvasProps } from "./EggCanvas.types";
import { type Painter, paintEgg } from "./paint";

function canvasPainter(ctx: CanvasRenderingContext2D): Painter {
  let ga = 1;
  const stack: number[] = [];
  const clamp = (a: number) => Math.max(0, Math.min(1, a));
  return {
    save: () => {
      ctx.save();
      stack.push(ga);
    },
    restore: () => {
      ctx.restore();
      ga = stack.pop() ?? 1;
    },
    translate: (x, y) => ctx.translate(x, y),
    rotate: (rad) => ctx.rotate(rad),
    scale: (x, y) => ctx.scale(x, y),
    alpha: (a) => {
      ga = a;
    },
    path: () => ctx.beginPath(),
    moveTo: (x, y) => ctx.moveTo(x, y),
    lineTo: (x, y) => ctx.lineTo(x, y),
    quadTo: (cx, cy, x, y) => ctx.quadraticCurveTo(cx, cy, x, y),
    close: () => ctx.closePath(),
    rect: (x, y, w, h) => ctx.rect(x, y, w, h),
    oval: (cx, cy, rx, ry) => {
      ctx.moveTo(cx + rx, cy);
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    },
    arc: (cx, cy, r, start, sweep) => {
      ctx.moveTo(cx + Math.cos(start) * r, cy + Math.sin(start) * r);
      ctx.arc(cx, cy, r, start, start + sweep);
    },
    fill: (color, a) => {
      ctx.globalAlpha = clamp(a * ga);
      ctx.fillStyle = color;
      ctx.fill();
    },
    stroke: (color, a, width) => {
      ctx.globalAlpha = clamp(a * ga);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
    },
    fillRadial: (cx, cy, r, colors, stops) => {
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(0.01, r));
      colors.forEach((k, i) => g.addColorStop(stops[i], k));
      ctx.globalAlpha = clamp(ga);
      ctx.fillStyle = g;
      ctx.fill();
    },
    clip: () => ctx.clip(),
  };
}

/** The egg's keyboard focus ring (the egg itself is a button over this canvas, in Egg.tsx): the app's focus colour, round, clear of the shell. */
const FOCUS_CSS = `
[data-sylo-egg] { outline: none; }
[data-sylo-egg]:focus-visible { box-shadow: 0 0 0 2px var(--sylo-egg-focus); }
[data-sylo-egg-words]:focus { outline: none; }
`;

export function EggCanvas({ sim, look, geo, stage, width, height, live }: EggCanvasProps) {
  const { colors } = useTheme();
  useEffect(() => {
    injectCSS("egg-focus", FOCUS_CSS);
    document.documentElement.style.setProperty("--sylo-egg-focus", colors.border.focus);
  }, [colors.border.focus]);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const props = useRef({ sim, look, geo, stage, width, height });
  props.current = { sim, look, geo, stage, width, height };

  useEffect(() => {
    let raf = 0;
    let stopped = false;
    let painted = -1;
    const paint = () => {
      const c = canvas.current;
      const n = props.current;
      if (!c || n.width <= 0 || n.height <= 0) return;
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      const W = Math.round(n.width * dpr);
      const H = Math.round(n.height * dpr);
      if (c.width !== W || c.height !== H) {
        c.width = W;
        c.height = H;
      }
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const s = n.sim.get();
      painted = s.n;
      paintEgg(canvasPainter(ctx), s, n.look, n.geo, n.stage);
    };
    const tick = () => {
      if (stopped) return;
      if (props.current.sim.get().n !== painted) paint();
      if (live) raf = requestAnimationFrame(tick);
    };
    // the first paint always (a new size, look or scheme), then only when the sim has moved
    paint();
    if (live) raf = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
    };
  }, [live, look, geo, stage, width, height]);

  return <canvas ref={canvas} aria-hidden style={{ width, height, display: "block", pointerEvents: "none", userSelect: "none" }} />;
}
