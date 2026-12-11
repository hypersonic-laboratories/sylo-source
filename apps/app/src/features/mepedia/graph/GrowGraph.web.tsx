/**
 * GrowGraph (web): the growing graph on a 2D canvas, with the simulation in the page (the same functions the phone runs on its UI thread:
 * ./force, ./state) and a requestAnimationFrame loop that draws only when something changed.
 *
 *   a pointer that goes down on a node holds it (the node follows, the nodes it is connected to follow it on their springs, and on release it
 *   settles; a touch in a scrolling page never holds one, the browser keeps the touch for the page, ./grab-route), else one pointer moves the graph, two (or the wheel; a pinch alone where the graph shares a scrolling page) zoom about the point between
 *   them, a click on a page picks it and a click on the empty stage puts the pick back, a double click brings the whole graph back into view.
 *
 * The graph is a picture to a screen reader; the lists beside it hold every page.
 */
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { GLOBE_FONT } from "../globe/font";

import { BAND_ALPHA, type Batches, BUCKETS, STEP_BACK } from "./batches";
import type { Load } from "./force";
import type { GrowGraphProps } from "./GrowGraph.types";
import { routeTouch } from "./grab-route";
import type { GrowInk } from "./ink";
import { useGrowInk } from "./ink";
import { dragBy, grabAt, hit, holding, letGo, loadInto, makeState, pan, pause, pick, resetView, resize, tick, zoomAt } from "./state";
import { useGrow } from "./use-grow";

/** A touch counts a page from this far off its disc (pt); a mouse from less. */
const REACH_TOUCH = 14;
const REACH_MOUSE = 6;
/** A drag starts after this many pt. */
const DRAG = 4;

export function GrowGraph(props: GrowGraphProps) {
  const { width, height, focused, onPress, accessibilityLabel, paused = false } = props;
  const ink = useGrowInk();
  const [state] = useState(makeState);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const ready = width > 0 && height > 0;
  const { feed } = useGrow(
    props,
    (load: Load) => loadInto(state, load),
    (i: number) => pick(state, i),
  );
  // the latest of what the loop and the hands read
  const sharesScroll = props.sharesScroll === true;
  const grab = props.grab !== false;
  const now = useRef({ ink, width, height, onPress, feed, sharesScroll, grab });
  useEffect(() => {
    now.current = { ink, width, height, onPress, feed, sharesScroll, grab };
  });
  useEffect(() => {
    resize(state, ready ? width : 0, ready ? height : 0);
  }, [state, ready, width, height]);
  useEffect(() => {
    state.dirty = true;
  }, [state, ink]);
  useEffect(() => {
    pause(state, paused);
  }, [state, paused]);

  // dev and the rigs: the state, to read what the graph holds and to measure it frame by frame
  useEffect(() => {
    if (!__DEV__) return;
    (window as unknown as { __grow?: unknown }).__grow = state;
  }, [state]);

  // the frame loop: runs while the screen is in front
  useEffect(() => {
    if (!focused || !ready) return;
    let raf = 0;
    let last = performance.now();
    // dev: what the simulation and the painting cost each frame (ms, then 1 if a frame was drawn), for the rigs: window.__growCost
    const costs: number[] = [];
    if (__DEV__) (window as unknown as { __growCost?: number[] }).__growCost = costs;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      // the graph moves by at most 50 ms a frame, but it cools in the time that really passed
      const real = Math.min(1, Math.max(0, (t - last) / 1000));
      const dt = Math.min(0.05, real);
      last = t;
      const c = canvas.current;
      if (!c) return;
      const t0 = __DEV__ ? performance.now() : 0;
      const b = tick(state, dt, real);
      if (b === null) {
        if (__DEV__) costs.push(performance.now() - t0, 0);
        return;
      }
      const n = now.current;
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      const W = Math.round(n.width * dpr);
      const H = Math.round(n.height * dpr);
      if (c.width !== W || c.height !== H) {
        c.width = W;
        c.height = H;
      }
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paint(ctx, b, n.ink, n.width, n.height);
      if (__DEV__) costs.push(performance.now() - t0, 1);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [state, focused, ready]);

  // the hands
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const pointers = new Map<number, { x: number; y: number }>();
    let drag: { x: number; y: number; moved: boolean; held: boolean } | null = null;
    let pinch: number | null = null;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const down = (e: PointerEvent) => {
      el.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, local(e));
      if (pointers.size === 1) {
        const at = local(e);
        const kind = e.pointerType === "mouse" ? "mouse" : e.pointerType === "pen" ? "pen" : "touch";
        const onNode = hit(state, at.x, at.y, kind === "mouse" ? REACH_MOUSE : REACH_TOUCH) >= 0;
        const route = routeTouch({ onNode, sharesScroll: now.current.sharesScroll, grab: now.current.grab, pointer: kind, web: true });
        drag = { ...at, moved: false, held: route === "grab" };
      } else {
        drag = null;
        const [a, b] = [...pointers.values()];
        pinch = Math.hypot(a.x - b.x, a.y - b.y);
      }
    };
    const move = (e: PointerEvent) => {
      const p = local(e);
      const had = pointers.get(e.pointerId);
      if (!had) {
        // hovering: a pointing hand over a page
        el.style.cursor = hit(state, p.x, p.y, REACH_MOUSE) >= 0 ? "pointer" : "grab";
        return;
      }
      if (pointers.size >= 2 && pinch !== null) {
        pointers.set(e.pointerId, p);
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch > 0 && d > 0) zoomAt(state, d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2);
        pinch = d;
        return;
      }
      if (drag === null) return;
      if (!drag.moved && Math.hypot(p.x - drag.x, p.y - drag.y) < DRAG) return;
      if (drag.held && !holding(state)) {
        const reach = e.pointerType === "mouse" ? REACH_MOUSE : REACH_TOUCH;
        if (grabAt(state, drag.x, drag.y, reach) < 0) drag.held = false;
      }
      if (drag.held) dragBy(state, p.x - had.x, p.y - had.y);
      else pan(state, p.x - had.x, p.y - had.y);
      drag.moved = true;
      pointers.set(e.pointerId, p);
      el.style.cursor = "grabbing";
    };
    const up = (e: PointerEvent) => {
      const was = drag;
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      el.style.cursor = "grab";
      if (holding(state)) letGo(state);
      if (was !== null && !was.moved && e.type === "pointerup") {
        const i = hit(state, was.x, was.y, e.pointerType === "mouse" ? REACH_MOUSE : REACH_TOUCH);
        now.current.onPress(i >= 0 ? (now.current.feed.idAt(i) ?? null) : null);
      }
      if (pointers.size === 0) drag = null;
    };
    const wheel = (e: WheelEvent) => {
      // where the graph shares the page, the wheel scrolls it and only a pinch (the wheel with ctrl held) zooms
      if (now.current.sharesScroll && !e.ctrlKey) return;
      e.preventDefault();
      const p = local(e);
      // a trackpad pinch arrives as a wheel with ctrl held, and in smaller steps
      zoomAt(state, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), p.x, p.y);
    };
    const dbl = () => resetView(state);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("dblclick", dbl);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("dblclick", dbl);
    };
  }, [state]);

  return (
    <View style={{ width, height }} accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>
      <canvas
        ref={canvas}
        aria-hidden
        style={{
          width,
          height,
          display: "block",
          cursor: "grab",
          // where the graph shares the page, a swipe still scrolls it; two fingers move the graph
          touchAction: props.sharesScroll ? "pan-y" : "none",
          userSelect: "none",
          WebkitUserSelect: "none",
        }}
      />
    </View>
  );
}

const TAU = Math.PI * 2;

function paint(ctx: CanvasRenderingContext2D, b: Batches, ink: GrowInk, w: number, h: number): void {
  ctx.clearRect(0, 0, w, h);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const back = b.stepped ? STEP_BACK : 1;
  // edges: one stroke a band
  ctx.lineWidth = 1;
  ctx.strokeStyle = ink.edge;
  for (let band = 0; band < 3; band++) {
    const pts = b.bands[band];
    if (pts.length === 0) continue;
    ctx.globalAlpha = BAND_ALPHA[band] * back;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 4) {
      ctx.moveTo(pts[i], pts[i + 1]);
      ctx.lineTo(pts[i + 2], pts[i + 3]);
    }
    ctx.stroke();
  }
  for (let i = 0; i < b.drawing.length; i += 5) {
    ctx.globalAlpha = Math.min(1, b.drawing[i + 4]);
    ctx.beginPath();
    ctx.moveTo(b.drawing[i], b.drawing[i + 1]);
    ctx.lineTo(b.drawing[i + 2], b.drawing[i + 3]);
    ctx.stroke();
  }
  if (b.lit.length > 0) {
    ctx.strokeStyle = ink.edgeStrong;
    ctx.lineWidth = 1.4;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    for (let i = 0; i < b.lit.length; i += 4) {
      ctx.moveTo(b.lit[i], b.lit[i + 1]);
      ctx.lineTo(b.lit[i + 2], b.lit[i + 3]);
    }
    ctx.stroke();
  }
  // discs: one fill a kind and size
  for (let pass = 0; pass < 2; pass++) {
    const set = pass === 0 ? b.discs : b.litDiscs;
    ctx.globalAlpha = pass === 0 ? 0.95 * back : 0.95;
    for (let k = 0; k < set.length; k++) {
      const pts = set[k];
      if (pts.length === 0) continue;
      const r = BUCKETS[k % 4] * b.rScale;
      ctx.fillStyle = ink.kinds[Math.floor(k / 4)];
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) {
        ctx.moveTo(pts[i] + r, pts[i + 1]);
        ctx.arc(pts[i], pts[i + 1], r, 0, TAU);
      }
      ctx.fill();
    }
  }
  for (let i = 0; i < b.births.length; i += 6) {
    ctx.globalAlpha = b.births[i + 5] * 0.95 * back;
    ctx.fillStyle = ink.kinds[b.births[i + 3]];
    ctx.beginPath();
    ctx.arc(b.births[i], b.births[i + 1], Math.max(0.1, b.births[i + 2] * b.births[i + 4]), 0, TAU);
    ctx.fill();
  }
  if (b.centre !== null) {
    const [x, y, r] = b.centre;
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = ink.glow;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.9, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = ink.centre;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }
  if (b.picked !== null) {
    const [x, y, r, kind] = b.picked;
    ctx.globalAlpha = 1;
    ctx.fillStyle = ink.kinds[kind];
    ctx.beginPath();
    ctx.arc(x, y, r * 1.25, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = ink.ring;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.25 + 3, 0, TAU);
    ctx.stroke();
  }
  // names, with a halo of the stage's own colour so no line runs through a letter
  ctx.textAlign = "center";
  ctx.lineWidth = 3.5;
  for (const l of b.labels) {
    ctx.font = `${l.strong ? 600 : 500} 11px ${GLOBE_FONT}`;
    ctx.globalAlpha = l.a * 0.9;
    ctx.strokeStyle = ink.halo;
    ctx.strokeText(l.text, l.x, l.y);
    ctx.globalAlpha = l.a;
    ctx.fillStyle = ink.name;
    ctx.fillText(l.text, l.x, l.y);
  }
  ctx.globalAlpha = 1;
}
