/**
 * GrowGraph (iOS and Android): the growing graph as one Skia picture, recorded on the UI thread, with the whole simulation living there too.
 *
 * The JS thread never draws a frame and never holds the layout: it works the graph out of the pages (./growth), compares it with what the UI
 * thread already has (./feed) and sends only what is new, a few numbers a page. The UI thread runs the frame (./state: births, one step of
 * the forces, the camera's fit), batches the result (./batches) and records a picture (paint, below) only when something changed, so a graph
 * at rest draws nothing at all.
 *
 *  - a finger that goes down on a node and moves a little holds it (./state `grabAt`, haptics on taking it, on a snap to a neighbour and on
 *    letting go): it follows the finger, the nodes it is connected to follow it on their springs, and on release it settles. A finger on empty
 *    space moves the graph (two where it shares a scrolling page, where one is the page's: the grab's gesture fails there at once and the page
 *    scrolls as it always did, and so it does for any finger that moves before it has held still on a node for the hold time: ./grab-hold);
 *  - a pinch zooms about the point between the fingers;
 *  - a tap on a page presses it, a tap on the empty stage puts the pick back, a double tap brings the whole graph back into view.
 *
 * Every worklet that matters is a module function (README gotcha 6: the React Compiler hoists a capture-free arrow out of a worklet
 * inside a component, and the UI thread cannot call it).
 */
import {
  Canvas,
  createPicture,
  matchFont,
  PaintStyle,
  Picture,
  type SkCanvas,
  type SkFont,
  Skia,
  type SkPath,
  type SkPicture,
  StrokeCap,
  StrokeJoin,
} from "@shopify/react-native-skia";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { View } from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  State,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from "react-native-gesture-handler";
import { type SharedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { haptic } from "@/design";

import { NATIVE_FONT } from "../globe/font";

import { BAND_ALPHA, type Batches, BUCKETS, STEP_BACK } from "./batches";
import { type Load, nowMs } from "./force";
import type { GrowGraphProps } from "./GrowGraph.types";
import { GRAB_SLOP, type Hold, holdDown, holdFrame, holdMove, holdTaps, holdUp, makeHold } from "./grab-hold";
import { type GrowInk, useGrowInk } from "./ink";
import { dragBy, type GrowState, grabAt, hit, holding, letGo, loadInto, makeState, pan, pause, pick, resetView, resize, tick, zoomAt } from "./state";
import { useGrow } from "./use-grow";

const TOUCH_REACH = 16;

const LABEL_SIZE = 11;

/** On a page that scrolls, a tap is over before a hold begins (grab-hold's HOLD_MS), and within the distance a hold takes, so a finger is one or the other. */
const TAP_MAX = 300;
/** A screen of its own has no hold to tell a tap from, so a slow tap is still a tap. */
const TAP_SLOW = 400;

/** What the UI thread paints with: colours as strings, and the two fonts. */
type Look = { ink: GrowInk; font: SkFont; bold: SkFont };

let empty: SkPicture | null = null;

/** A picture with nothing in it, to show until the first frame. */
function EMPTY(): SkPicture {
  empty ??= createPicture(() => undefined);
  return empty;
}

// ───────────────────────────────────────────── on the UI thread (module worklets)

type St = SharedValue<GrowState | null>;

function loadOn(state: St, load: Load) {
  "worklet";
  state.modify((s) => {
    "worklet";
    const g = s ?? makeState();
    loadInto(g, load);
    return g;
  });
}

function pickOn(state: St, i: number) {
  "worklet";
  state.modify((s) => {
    "worklet";
    const g = s ?? makeState();
    pick(g, i);
    return g;
  });
}

function resizeOn(state: St, w: number, h: number) {
  "worklet";
  state.modify((s) => {
    "worklet";
    const g = s ?? makeState();
    resize(g, w, h);
    return g;
  });
}

function pauseOn(state: St, paused: boolean) {
  "worklet";
  state.modify((s) => {
    "worklet";
    const g = s ?? makeState();
    pause(g, paused);
    return g;
  });
}

/** Draw once more (a new look). */
function touchOn(state: St) {
  "worklet";
  state.modify((s) => {
    "worklet";
    if (s !== null) s.dirty = true;
    return s;
  });
}

function panOn(state: St, dx: number, dy: number) {
  "worklet";
  state.modify((s) => {
    "worklet";
    // a node held by a finger is never also the view's: the graph stays where it is while a node moves
    if (s !== null && !holding(s)) pan(s, dx, dy);
    return s;
  });
}

/** A finger went down at (x, y): the node under it, or -1. Nothing is held yet (a grab starts when the finger moves). */
function candOn(state: St, cand: SharedValue<number>, x: number, y: number) {
  "worklet";
  state.modify((s) => {
    "worklet";
    cand.set(s === null ? -1 : hit(s, x, y, TOUCH_REACH));
    return s;
  });
}

/** The finger moved far enough to count: the node is held, and (on a screen of its own, where there was no rest to buzz for) a haptic says so. */
function grabOn(state: St, cand: SharedValue<number>, x: number, y: number, buzz: boolean) {
  "worklet";
  state.modify((s) => {
    "worklet";
    if (s !== null && cand.get() >= 0 && grabAt(s, x, y, TOUCH_REACH) >= 0 && buzz) scheduleOnRN(haptic, "arm");
    return s;
  });
}

/** A frame ran: a finger that has stayed on a node for the hold time arms the hold (a haptic says so). Only a page that scrolls asks for a rest. */
function holdFrameOn(hold: SharedValue<Hold>, gap: number) {
  "worklet";
  // only a finger resting on a node has anything to arm: the idle frame costs one read
  if (hold.get().phase !== "resting") return;
  const h = { ...hold.get() };
  const armed = holdFrame(h, Date.now(), gap) === "arm";
  hold.set(h);
  if (armed) scheduleOnRN(haptic, "arm");
}

/** A finger went down: the node under it (or none) and the time. */
function holdDownOn(hold: SharedValue<Hold>, x: number, y: number, onNode: boolean) {
  "worklet";
  const h = { ...hold.get() };
  holdDown(h, x, y, Date.now(), onNode);
  hold.set(h);
}

/** The finger lifted or the touch was cancelled: nothing rests on the node any more, so no later frame arms (and buzzes) a hold. */
function holdUpOn(hold: SharedValue<Hold>) {
  "worklet";
  const h = { ...hold.get() };
  holdUp(h);
  hold.set(h);
}

/** A finger moved: wait, give the touch up, or take the node (grab-hold). */
function holdMoveOn(hold: SharedValue<Hold>, x: number, y: number, needsRest: boolean): "wait" | "fail" | "take" {
  "worklet";
  const h = { ...hold.get() };
  const verdict = holdMove(h, x, y, Date.now(), needsRest);
  hold.set(h);
  return verdict;
}

/** The finger moved: the node moves with it, and a tick says when it comes up against a node it is connected to. */
function dragOn(state: St, dx: number, dy: number) {
  "worklet";
  state.modify((s) => {
    "worklet";
    if (s !== null && dragBy(s, dx, dy)) scheduleOnRN(haptic, "select");
    return s;
  });
}

/** The finger lifted (or the touch was taken): the node is let go with the finger's speed, and settles. */
function releaseOn(state: St, vx: number, vy: number) {
  "worklet";
  state.modify((s) => {
    "worklet";
    if (s !== null && letGo(s, vx, vy)) scheduleOnRN(haptic, "commit");
    return s;
  });
}

function zoomOn(state: St, factor: number, fx: number, fy: number) {
  "worklet";
  state.modify((s) => {
    "worklet";
    if (s !== null) zoomAt(s, factor, fx, fy);
    return s;
  });
}

function viewOn(state: St) {
  "worklet";
  state.modify((s) => {
    "worklet";
    if (s !== null) resetView(s);
    return s;
  });
}

function tapOn(state: St, hold: SharedValue<Hold>, x: number, y: number, onTap: (i: number) => void) {
  "worklet";
  // a finger that held a node is not also a tap
  if (!holdTaps(hold.get())) return;
  state.modify((s) => {
    "worklet";
    if (s !== null) scheduleOnRN(onTap, hit(s, x, y, TOUCH_REACH));
    return s;
  });
}

function say(line: string) {
  console.log(line);
}

// ───────────────────────────────────────────── painting

/** A coordinate as the path string writes it: a tenth of a point is finer than a screen shows, and a short number parses and draws faster. */
function n1(v: number): number {
  "worklet";
  return Math.round(v * 10) / 10;
}

/** Connections (x0 y0 x1 y1 each) as one path, built as one string and parsed once: a native call a batch, not a call and an object a point. */
function linesPath(xy: readonly number[]): SkPath | null {
  "worklet";
  let d = "";
  for (let i = 0; i < xy.length; i += 4) d += `M${n1(xy[i])} ${n1(xy[i + 1])}L${n1(xy[i + 2])} ${n1(xy[i + 3])}`;
  return Skia.Path.MakeFromSVGString(d);
}

/** Discs of one radius (x y each) as one path of circles. */
function discsPath(xy: readonly number[], r: number): SkPath | null {
  "worklet";
  const rr = n1(r);
  const w = n1(2 * r);
  let d = "";
  for (let i = 0; i < xy.length; i += 2) d += `M${n1(xy[i] - r)} ${n1(xy[i + 1])}a${rr} ${rr} 0 1 0 ${w} 0a${rr} ${rr} 0 1 0 ${-w} 0`;
  return Skia.Path.MakeFromSVGString(d);
}

function paint(canvas: SkCanvas, b: Batches, look: Look) {
  "worklet";
  const ink = look.ink;
  const p = Skia.Paint();
  p.setAntiAlias(true);
  p.setStrokeCap(StrokeCap.Round);
  p.setStrokeJoin(StrokeJoin.Round);
  const back = b.stepped ? STEP_BACK : 1;
  // edges: one stroke a band
  p.setStyle(PaintStyle.Stroke);
  p.setStrokeWidth(1);
  for (let band = 0; band < 3; band++) {
    const pts = b.bands[band];
    if (pts.length === 0) continue;
    p.setColor(Skia.Color(ink.edge));
    p.setAlphaf(BAND_ALPHA[band] * back);
    const path = linesPath(pts);
    if (path !== null) canvas.drawPath(path, p);
  }
  for (let i = 0; i < b.drawing.length; i += 5) {
    p.setColor(Skia.Color(ink.edge));
    p.setAlphaf(Math.min(1, b.drawing[i + 4]));
    canvas.drawLine(b.drawing[i], b.drawing[i + 1], b.drawing[i + 2], b.drawing[i + 3], p);
  }
  if (b.lit.length > 0) {
    p.setColor(Skia.Color(ink.edgeStrong));
    p.setAlphaf(0.85);
    p.setStrokeWidth(1.4);
    const lit = linesPath(b.lit);
    if (lit !== null) canvas.drawPath(lit, p);
  }
  // discs: filled circles, one path a kind and size
  p.setStyle(PaintStyle.Fill);
  for (let pass = 0; pass < 2; pass++) {
    const set = pass === 0 ? b.discs : b.litDiscs;
    for (let k = 0; k < set.length; k++) {
      const pts = set[k];
      if (pts.length === 0) continue;
      p.setColor(Skia.Color(ink.kinds[Math.floor(k / 4)]));
      p.setAlphaf(pass === 0 ? 0.95 * back : 0.95);
      const dots = discsPath(pts, BUCKETS[k % 4] * b.rScale);
      if (dots !== null) canvas.drawPath(dots, p);
    }
  }
  for (let i = 0; i < b.births.length; i += 6) {
    p.setColor(Skia.Color(ink.kinds[b.births[i + 3]]));
    p.setAlphaf(b.births[i + 5] * 0.95 * back);
    canvas.drawCircle(b.births[i], b.births[i + 1], Math.max(0.1, b.births[i + 2] * b.births[i + 4]), p);
  }
  if (b.centre !== null) {
    p.setColor(Skia.Color(ink.glow));
    p.setAlphaf(0.16);
    canvas.drawCircle(b.centre[0], b.centre[1], b.centre[2] * 1.9, p);
    p.setColor(Skia.Color(ink.centre));
    p.setAlphaf(1);
    canvas.drawCircle(b.centre[0], b.centre[1], b.centre[2], p);
  }
  if (b.picked !== null) {
    const r = b.picked[2] * 1.25;
    p.setColor(Skia.Color(ink.kinds[b.picked[3]]));
    p.setAlphaf(1);
    canvas.drawCircle(b.picked[0], b.picked[1], r, p);
    p.setStyle(PaintStyle.Stroke);
    p.setStrokeWidth(2);
    p.setColor(Skia.Color(ink.ring));
    p.setAlphaf(1);
    canvas.drawCircle(b.picked[0], b.picked[1], r + 3, p);
  }
  // names, with a halo of the stage's own colour so no line runs through a letter
  const halo = Skia.Paint();
  halo.setAntiAlias(true);
  halo.setStyle(PaintStyle.Stroke);
  halo.setStrokeWidth(3.5);
  halo.setStrokeJoin(StrokeJoin.Round);
  halo.setColor(Skia.Color(ink.halo));
  const fill = Skia.Paint();
  fill.setAntiAlias(true);
  fill.setColor(Skia.Color(ink.name));
  for (const l of b.labels) {
    const font = l.strong ? look.bold : look.font;
    halo.setAlphaf(l.a * 0.9);
    canvas.drawText(l.text, l.x - l.w / 2, l.y, halo, font);
    fill.setAlphaf(l.a);
    canvas.drawText(l.text, l.x - l.w / 2, l.y, fill, font);
  }
}

/** Dev `bench`: where the UI thread's time goes, a line every two seconds in the Metro log (with the frame times of globe/bench). */
function report(s: GrowState) {
  "worklet";
  const p = s.perf;
  const t = nowMs();
  if (p.since === 0) p.since = t;
  if (t - p.since < 2000) return;
  const f = Math.max(1, p.frames);
  const d = Math.max(1, p.draws);
  scheduleOnRN(
    say,
    `[grow cost] ${((t - p.since) / 1000).toFixed(1)}s frames=${p.frames} drawn=${p.draws} nodes=${s.sim.active}/${s.sim.n} edges=${s.sim.m} sim=${(p.sim / f).toFixed(2)}ms/frame batch=${(p.batch / d).toFixed(2)}ms paint=${(p.paint / d).toFixed(2)}ms step=${s.sim.cost.toFixed(2)}ms every=${s.sim.every}`,
  );
  p.frames = 0;
  p.draws = 0;
  p.sim = 0;
  p.batch = 0;
  p.paint = 0;
  p.since = t;
}

/** One frame: the graph moves, and a new picture is recorded only if anything drawn changed. */
function frameOn(state: St, picture: SharedValue<SkPicture>, look: SharedValue<Look | null>, dt: number, real: number, bench: boolean) {
  "worklet";
  const l = look.get();
  if (l === null) return;
  state.modify((s) => {
    "worklet";
    if (s === null) return s;
    const b = tick(s, dt, real);
    if (b !== null) {
      const t = nowMs();
      picture.set(createPicture((canvas) => paint(canvas, b, l)));
      s.perf.paint += nowMs() - t;
    }
    if (bench) report(s);
    return s;
  });
}

export function GrowGraph(props: GrowGraphProps) {
  const { width, height, focused, onPress, accessibilityLabel, paused = false, sharesScroll = false, bench = false, grab = true } = props;
  const ready = width > 0 && height > 0;
  const ink = useGrowInk();
  const state = useSharedValue<GrowState | null>(null);
  const picture = useSharedValue<SkPicture>(EMPTY());
  const look = useSharedValue<Look | null>(null);
  const { feed } = useGrow(
    props,
    (load: Load) => scheduleOnUI(loadOn, state, load),
    (i: number) => scheduleOnUI(pickOn, state, i),
  );

  const fonts = useMemo(
    () => ({
      font: matchFont({ fontFamily: NATIVE_FONT, fontSize: LABEL_SIZE, fontWeight: "500" }),
      bold: matchFont({ fontFamily: NATIVE_FONT, fontSize: LABEL_SIZE, fontWeight: "600" }),
    }),
    [],
  );
  useEffect(() => {
    look.set({ ink, ...fonts });
    scheduleOnUI(touchOn, state);
  }, [look, state, ink, fonts]);
  useEffect(() => {
    scheduleOnUI(resizeOn, state, ready ? width : 0, ready ? height : 0);
  }, [state, ready, width, height]);
  useEffect(() => {
    scheduleOnUI(pauseOn, state, paused);
  }, [state, paused]);

  // the finger's hold (grab-hold): where and when it went down, whether it rested, whether it took the node
  const hold = useSharedValue<Hold>(makeHold());
  // the frame: on the UI thread, while the screen is in front
  const frame = useFrameCallback((info) => {
    "worklet";
    const gap = info.timeSincePreviousFrame ?? 16.7;
    frameOn(state, picture, look, Math.min(0.05, gap / 1000), Math.min(1, gap / 1000), bench);
    if (sharesScroll) holdFrameOn(hold, gap);
  }, false);
  useEffect(() => {
    frame.setActive(focused && ready);
  }, [frame, focused, ready]);

  // the screen's press, read when a hand calls it: the screen makes new ones every render and the gestures' worklets must not change
  const hands = useRef({ onPress, feed });
  useLayoutEffect(() => {
    hands.current = { onPress, feed };
  });
  const press = (i: number) => {
    hands.current.onPress(i >= 0 ? (hands.current.feed.idAt(i) ?? null) : null);
  };

  const cand = useSharedValue(-1);
  const grabGesture = usePanGesture({
    enabled: grab,
    manualActivation: true,
    maxPointers: 1,
    onTouchesDown: (e) => {
      "worklet";
      const t = e.allTouches[0];
      if (t) {
        candOn(state, cand, t.x, t.y);
        // a second finger is a pinch's, never a hold
        holdDownOn(hold, t.x, t.y, cand.get() >= 0 && e.allTouches.length === 1);
      }
    },
    onTouchesMove: (e) => {
      "worklet";
      if (e.state === State.ACTIVE) return;
      const t = e.allTouches[0];
      if (!t) return;
      // the finger's own rule: a page that scrolls keeps every touch that moves before a still hold, and a touch that did not start on a node
      // is not wanted at all. A refusal fails this gesture at once, and the page scrolls (or the graph pans) exactly as it would without it
      const verdict = holdMoveOn(hold, t.x, t.y, sharesScroll);
      if (verdict === "wait") return;
      if (verdict === "fail") {
        GestureStateManager.fail(e.handlerTag);
        return;
      }
      GestureStateManager.activate(e.handlerTag);
      // a page that scrolls buzzed when the hold armed; a screen of its own, which asked for no rest, buzzes now
      const down = hold.get();
      grabOn(state, cand, down.x, down.y, !sharesScroll);
    },
    onUpdate: (e) => {
      "worklet";
      dragOn(state, e.changeX, e.changeY);
    },
    onDeactivate: (e) => {
      "worklet";
      releaseOn(state, e.velocityX, e.velocityY);
    },
    onFinalize: () => {
      "worklet";
      cand.set(-1);
      holdUpOn(hold);
    },
  });
  const panGesture = usePanGesture({
    // past the grab's own slop: a finger on a node holds it before the view can move
    minDistance: GRAB_SLOP + 1,
    // where the graph shares a scrolling page, one finger is the page's
    minPointers: sharesScroll ? 2 : 1,
    maxPointers: 2,
    onUpdate: (e) => {
      "worklet";
      panOn(state, e.changeX, e.changeY);
    },
  });
  const pinchGesture = usePinchGesture({
    onUpdate: (e) => {
      "worklet";
      zoomOn(state, e.scaleChange, e.focalX, e.focalY);
    },
  });
  const tapGesture = useTapGesture({
    maxDistance: GRAB_SLOP,
    maxDuration: sharesScroll ? TAP_MAX : TAP_SLOW,
    onActivate: (e) => {
      "worklet";
      tapOn(state, hold, e.x, e.y, press);
    },
  });
  const doubleTapGesture = useTapGesture({
    numberOfTaps: 2,
    maxDistance: 16,
    onActivate: () => {
      "worklet";
      viewOn(state);
    },
  });
  const gesture = useSimultaneousGestures(grabGesture, panGesture, pinchGesture, tapGesture, doubleTapGesture);

  return (
    <GestureDetector gesture={gesture}>
      <View collapsable={false} style={{ width, height }} accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>
        {ready ? (
          <Canvas style={{ width, height }} pointerEvents="none">
            <Picture picture={picture} />
          </Canvas>
        ) : null}
      </View>
    </GestureDetector>
  );
}
