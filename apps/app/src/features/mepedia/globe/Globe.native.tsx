/**
 * Globe (iOS and Android): Mepedia's globe as one Skia picture, recorded on the UI thread every frame
 * the camera or the live state changes (scene.ts says what's where; this paints it), with Gesture
 * Handler's hands on the same thread:
 *
 *  - one finger on the globe turns it: the point you touched stays under your finger (grabAt), and
 *    a throw coasts and slows on friction (releaseSpin); a finger caught mid-spin stops it;
 *  - two fingers pinch toward the surface about the point between them;
 *  - a tap on a page presses it (the screen turns it to the front and picks it, or opens a page
 *    that's already picked); a tap on the empty globe or the space beside it puts the pick back;
 *  - a hold on a page peeks at it (the card) without turning; a double tap on the empty globe flies
 *    in to that point, and all the way in, back out.
 *
 * Where the globe shares the page (the phone), a touch beside the disc is left to the page's scroll:
 * the pan decides on touch-down (manual activation), so the page never scrolls under a finger that
 * started on the globe, and never stops scrolling under one that started beside it. Every gesture's
 * `enabled` is fixed (RNGH 3.2.1: a shared value there silently kills the composed gesture on iOS).
 *
 * VoiceOver: the globe is a picture with a name; the list under it reaches every page. Its actions
 * turn it and bring it back to rest, for anyone who wants to look round it with VoiceOver on.
 * Nothing draws until the stage has a real size (a hidden tab lays out at 0 × 0).
 *
 * The lines' dots flow and your glow breathes on the frame clock, only while Mepedia is the screen you
 * see and motion is allowed (the ambient gate); the picture is recorded each frame then, as it is
 * while you turn the globe. Otherwise it's recorded only when something changes.
 */
import { t } from "@lingui/core/macro";
import {
  BlurStyle,
  Canvas,
  ClipOp,
  createPicture,
  matchFont,
  PaintStyle,
  Picture,
  PointMode,
  type SkCanvas,
  type SkFont,
  type SkImage,
  Skia,
  type SkPaint,
  type SkPath,
  StrokeCap,
  StrokeJoin,
  TileMode,
} from "@shopify/react-native-skia";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Image, View } from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  useLongPressGesture,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from "react-native-gesture-handler";
import { cancelAnimation, useDerivedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useAmbientMotion } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";

import { releaseSpin, releaseZoom, rubberZoom, ZOOM_STEP } from "./camera";
import { HOVER_DOT, KIN_DOT, LINE_DOT } from "./dots";
import { NATIVE_FONT } from "./font";
import type { GlobeProps } from "./Globe.types";
import { farDot, hitAt, TOUCH_REACH } from "./hit";
import { stateOf, useGlobeLive } from "./live";
import { KIND_MARK } from "./marks";
import type { GModel } from "./model";
import { CARD_PAD, type Frame, frameOf, type NodeOut, type Stroke } from "./scene";
import { clampPitch, faceAt, grabAt, rubberPitch, turnOf, unrot } from "./sphere";
import { useStageMotion } from "./stage";

/** The fonts the globe sets its words in (the system sans; their widths are the model's, measure.native.ts). */
type Fonts = { name: SkFont; nameStrong: SkFont; cardName: SkFont; cardRole: SkFont; initial: SkFont };
/** The initial's font size; it's scaled to each disc. */
const INITIAL = 20;
/** ms a finger holds a page before it peeks (LifeMap's hold), and pt a finger moves before the globe turns. */
const HOLD = 320;
const PAN_START = 4;
/** The longest a tap lasts (ms), and how long after a hold its release is still the hold's. */
const TAP_MAX = 400;
const HELD_RELEASE = 1500;
/** How deep the stage's edges fade (pt); the web's too. */
const EDGE = 28;
/** Your glow (the web's): its reach (× your radius) and its swell at the top of a breath; the ring's reach past you and its opacity as it leaves. */
const GLOW_REACH = 2.1;
const GLOW_SWELL = 0.5;
const RING_REACH = 1.6;
const RING_ALPHA = 0.5;
/** A globe being born (the web's): its meridians' width (pt), a connection's tip's radius, and the light's band (× the radius) and angle. */
const WIRE_LINE = 0.75;
const HEAD = 1.8;
const SHEEN_BAND = 0.5;
const SHEEN_ANGLE = Math.PI * 0.2;

export function Globe(props: GlobeProps) {
  useLanguageUpdates();
  const { model, width, height, cx, cy, r0, camera, selected, focus, hovered, reveal, focused, reduced, onPress, onHold, sharesScroll, birth } = props;
  const ready = width > 0 && height > 0 && r0 > 0;
  const live = useGlobeLive({ model, selected, focus, hovered, reveal, reduced, ready, focused, camera });
  const stage = useStageMotion(cx, cy, r0, reduced);
  // the ambient clock: the lines flow and your glow breathes only while you can see them (the gate)
  const alive = useAmbientMotion(ready);
  const clock = useSharedValue(0);
  const tick = useFrameCallback((info) => {
    "worklet";
    clock.set(info.timestamp / 1000);
  }, false);
  // why an effect: useFrameCallback reads its autostart once (README gotcha 1)
  useEffect(() => {
    tick.setActive(alive);
  }, [tick, alive]);

  // the camera's own idea of the stage (only a real one: never 0 × 0)
  useEffect(() => {
    if (ready) camera.frame.set({ w: width, h: height, cx, cy, r0 });
  }, [ready, camera.frame, width, height, cx, cy, r0]);

  const look = model.look;
  const fonts = useMemo<Fonts>(() => {
    const s = model.text;
    return {
      name: matchFont({ fontFamily: NATIVE_FONT, fontSize: look.label * s, fontWeight: "400" }),
      nameStrong: matchFont({ fontFamily: NATIVE_FONT, fontSize: look.label * s, fontWeight: look.strong }),
      cardName: matchFont({ fontFamily: NATIVE_FONT, fontSize: look.cardName * s, fontWeight: "600" }),
      cardRole: matchFont({ fontFamily: NATIVE_FONT, fontSize: look.cardRole * s, fontWeight: "400" }),
      initial: matchFont({ fontFamily: NATIVE_FONT, fontSize: INITIAL, fontWeight: "600" }),
    };
  }, [look, model.text]);
  const marks = useMemo(() => {
    const out: Record<string, SkPath> = {};
    for (const [k, d] of Object.entries(KIND_MARK)) {
      const p = Skia.Path.MakeFromSVGString(d);
      if (p) out[k] = p;
    }
    return out;
  }, []);
  const photos = usePhotos(model.photos);

  const picture = useDerivedValue(() => {
    // a globe being born reads its own clock too (onboarding's first globe): each tick of it records a new picture
    const st = stateOf(live, alive ? clock.get() : 0, birth ? { t: birth.t.get(), plan: birth.plan, reduced } : null);
    const f = ready
      ? frameOf(
          model,
          {
            yaw: camera.yaw.get(),
            pitch: camera.pitch.get(),
            zoom: camera.zoom.get(),
            w: width,
            h: height,
            cx: stage.cx.get(),
            cy: stage.cy.get(),
            r0: stage.r0.get(),
          },
          st,
        )
      : null;
    return createPicture((canvas) => {
      if (f) paint(canvas, f, model, fonts, marks, photos, st.selT);
    });
  });

  // ── hands
  const grab = useSharedValue({ x: 0, y: 0, z: 1 });
  const pinching = useSharedValue(false);
  const pinchFrom = useSharedValue({ z: 1, x: 0, y: 0, z3: 1 });
  const regrab = useSharedValue(false);
  const { yaw, pitch, zoom } = camera;
  const { cx: sx, cy: sy, r0: sr } = stage;
  // the screen's press and hold, read when a hand calls them: the screen makes new ones whenever its pages or its pick change, and the
  // gestures' worklets must not change with them (a new callback is a new handler config, swapped under a finger mid-drag)
  const hands = useRef({ onPress, onHold });
  useLayoutEffect(() => {
    hands.current = { onPress, onHold };
  });
  // a hold's own release is never a tap as well (it would open the page the hold just picked)
  const held = useRef({ id: "", at: 0 });
  const press = (i: number) => {
    const id = i >= 0 ? model.pages[i].id : null;
    if (id && held.current.id === id && Date.now() - held.current.at < HELD_RELEASE) return;
    hands.current.onPress(id);
  };
  const hold = (i: number) => {
    if (i < 0) return;
    held.current = { id: model.pages[i].id, at: Date.now() };
    hands.current.onHold?.(model.pages[i].id);
  };
  const flyIn = (wx: number, wy: number, wz: number) => {
    camera.turnTo({ x: wx, y: wy, z: wz });
    camera.zoomTo(camera.zoom.get() >= 2.9 ? 1 : camera.zoom.get() * ZOOM_STEP);
  };
  const finishReveal = () => {
    if (live.reveal.get() < 1) live.reveal.set(1);
  };

  /** The world point under a stage point now (a worklet). */
  const under = (x: number, y: number) => {
    "worklet";
    const R = sr.get() * zoom.get();
    const [fx, fy, fz] = faceAt(x, y, sx.get(), sy.get(), R);
    const [gx, gy, gz] = unrot(turnOf(yaw.get(), pitch.get()), fx, fy, fz);
    return { x: gx, y: gy, z: gz };
  };
  /** Turn so the held world point sits under (x, y) (a worklet). */
  const holdAt = (g: { x: number; y: number; z: number }, x: number, y: number) => {
    "worklet";
    const R = sr.get() * zoom.get();
    const [fx, fy, fz] = faceAt(x, y, sx.get(), sy.get(), R);
    const to = grabAt(g.x, g.y, g.z, fx, fy, fz, yaw.get());
    yaw.set(to.yaw);
    pitch.set(rubberPitch(to.pitch));
  };
  const frameNow = (): Frame => {
    "worklet";
    return frameOf(
      model,
      { yaw: yaw.get(), pitch: pitch.get(), zoom: zoom.get(), w: width, h: height, cx: sx.get(), cy: sy.get(), r0: sr.get() },
      stateOf(live),
    );
  };

  const pan = usePanGesture({
    // a few points before the page's own scroll would take the touch (UIScrollView waits ~10 pt), so a
    // drag that starts on the globe turns it and the page stays still
    minDistance: PAN_START,
    maxPointers: 2,
    onBegin: (e) => {
      "worklet";
      const R = sr.get() * zoom.get();
      const dx = e.x - sx.get();
      const dy = e.y - sy.get();
      const on = dx * dx + dy * dy <= (R + 12) * (R + 12);
      // beside the globe, the touch is the page's: it scrolls there (the phone)
      if (sharesScroll && !on) {
        GestureStateManager.fail(e.handlerTag);
        return;
      }
      // a finger on a turning globe stops it where it is, before it has moved at all
      cancelAnimation(yaw);
      cancelAnimation(pitch);
    },
    onActivate: (e) => {
      "worklet";
      // a hand catches the globe: whatever it was doing stops where it is
      cancelAnimation(yaw);
      cancelAnimation(pitch);
      scheduleOnRN(finishReveal);
      grab.set(under(e.x, e.y));
    },
    onUpdate: (e) => {
      "worklet";
      if (pinching.get()) return;
      if (regrab.get()) {
        regrab.set(false);
        grab.set(under(e.x, e.y));
        return;
      }
      holdAt(grab.get(), e.x, e.y);
    },
    onDeactivate: (e) => {
      "worklet";
      if (pinching.get()) return;
      // the throw: where the held point would be a moment on, as the globe's own spin
      const g = grab.get();
      const R = sr.get() * zoom.get();
      const h = 1 / 60;
      const [ax, ay, az] = faceAt(e.x, e.y, sx.get(), sy.get(), R);
      const [bx, by, bz] = faceAt(e.x + e.velocityX * h, e.y + e.velocityY * h, sx.get(), sy.get(), R);
      const a = grabAt(g.x, g.y, g.z, ax, ay, az, yaw.get());
      const b = grabAt(g.x, g.y, g.z, bx, by, bz, a.yaw);
      // why no arrow function here: the React Compiler hoists one out of the worklet (`_temp`), and the
      // UI thread can't call it (it threw on every release); a module worklet is safe
      releaseSpin(yaw, pitch, (b.yaw - a.yaw) / h, (clampPitch(b.pitch) - clampPitch(a.pitch)) / h, reduced);
    },
  });

  const pinch = usePinchGesture({
    onActivate: (e) => {
      "worklet";
      cancelAnimation(zoom);
      cancelAnimation(yaw);
      cancelAnimation(pitch);
      pinching.set(true);
      const g = under(e.focalX, e.focalY);
      pinchFrom.set({ z: zoom.get(), x: g.x, y: g.y, z3: g.z });
    },
    onUpdate: (e) => {
      "worklet";
      const p = pinchFrom.get();
      zoom.set(rubberZoom(p.z * e.scale));
      holdAt({ x: p.x, y: p.y, z: p.z3 }, e.focalX, e.focalY);
    },
    onDeactivate: () => {
      "worklet";
      releaseZoom(zoom, reduced);
    },
    onFinalize: () => {
      "worklet";
      pinching.set(false);
      // a finger left on the glass carries on turning from where the globe is now
      regrab.set(true);
    },
  });

  const tap = useTapGesture({
    maxDistance: 10,
    maxDuration: TAP_MAX,
    onActivate: (e) => {
      "worklet";
      scheduleOnRN(press, hitAt(frameNow(), e.x, e.y, TOUCH_REACH));
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    maxDistance: 16,
    onActivate: (e) => {
      "worklet";
      // a double tap on a page is two taps on it (turn and pick, then open), never a zoom
      if (hitAt(frameNow(), e.x, e.y, TOUCH_REACH) >= 0) return;
      const R = sr.get() * zoom.get();
      const dx = e.x - sx.get();
      const dy = e.y - sy.get();
      if (dx * dx + dy * dy > R * R) return;
      const g = under(e.x, e.y);
      scheduleOnRN(flyIn, g.x, g.y, g.z);
    },
  });

  const longPress = useLongPressGesture({
    minDuration: HOLD,
    maxDistance: 10,
    onActivate: (e) => {
      "worklet";
      scheduleOnRN(hold, hitAt(frameNow(), e.x, e.y, TOUCH_REACH));
    },
  });

  const gesture = useSimultaneousGestures(pan, pinch, tap, doubleTap, longPress);

  return (
    <GestureDetector gesture={gesture}>
      <View
        collapsable={false}
        style={{ width, height }}
        accessible
        accessibilityRole="image"
        accessibilityLabel={props.accessibilityLabel}
        accessibilityHint={props.accessibilityHint}
        accessibilityActions={[
          { name: "increment", label: t`Turn right` },
          { name: "decrement", label: t`Turn left` },
          { name: "escape", label: t`Back to rest` },
        ]}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === "increment") camera.turnBy(-0.5, 0);
          else if (e.nativeEvent.actionName === "decrement") camera.turnBy(0.5, 0);
          else camera.rest();
        }}
      >
        {ready ? (
          <Canvas style={{ width, height }} pointerEvents="none">
            <Picture picture={picture} />
          </Canvas>
        ) : null}
      </View>
    </GestureDetector>
  );
}

/** The pictures as Skia images, decoded once per model (null until each arrives). */
function usePhotos(files: readonly (number | string)[]): (SkImage | null)[] {
  const key = files.map((file) => (typeof file === "string" ? `${file.length}:${file.slice(64, 96)}:${file.slice(-32)}` : String(file))).join(",");
  // keyed by the set they were decoded for, so a new set never shows the last one's pictures
  const [got, setGot] = useState<{ key: string; list: (SkImage | null)[] }>({ key: "", list: [] });
  useEffect(() => {
    let alive = true;
    // all at once: each change of the pictures re-makes the canvas's worklet, so one change, not five
    Promise.all(
      files.map((file) => {
        if (typeof file === "string") {
          // a picture the person gave (a data address): decoded from its bytes, off the network and the disk
          const at = file.indexOf("base64,");
          return Promise.resolve(at < 0 ? null : Skia.Image.MakeImageFromEncoded(Skia.Data.fromBase64(file.slice(at + 7))));
        }
        const uri = Image.resolveAssetSource(file)?.uri;
        return uri
          ? Skia.Data.fromURI(uri)
              .then((data) => Skia.Image.MakeImageFromEncoded(data))
              .catch(() => null)
          : Promise.resolve(null);
      }),
    ).then((list) => {
      if (alive) setGot({ key, list });
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return got.key === key ? got.list : EMPTY;
}
const EMPTY: (SkImage | null)[] = [];

// ───────────────────────────────────────────── painting (worklets: the picture is recorded on the UI thread)

function color(hex: string) {
  "worklet";
  return Skia.Color(hex);
}

/** Colour a paint at an opacity, keeping the colour's own alpha (Skia's setAlphaf replaces it: a 20% tint went solid). */
function ink(paint: SkPaint, hex: string, a: number) {
  "worklet";
  paint.setColor(Skia.Color(hex));
  paint.setAlphaf(Math.max(0, Math.min(1, paint.getAlphaf() * a)));
}

/** An ink at an alpha (an #RRGGBB token, as rgba). */
function withA(hex: string, a: number): string {
  "worklet";
  if (hex.charAt(0) !== "#") return hex;
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;
}

/** x, y pairs as Skia's points. */
function pointsOf(xy: readonly number[]): { x: number; y: number }[] {
  "worklet";
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < xy.length; i += 2) out.push({ x: xy[i], y: xy[i + 1] });
  return out;
}

/**
 * One side's dotted lines: round points, one call per run of alike dots (never a dash path effect: Skia dashes on the CPU), with one
 * paint and the two inks parsed once a side. Each dot sits where the scene put it on its line (./dots), so it turns with the line.
 */
function drawDots(canvas: SkCanvas, f: Frame, line: string, strong: string, back: boolean) {
  "worklet";
  const s = Skia.Paint();
  s.setAntiAlias(true);
  s.setStyle(PaintStyle.Stroke);
  s.setStrokeCap(StrokeCap.Round);
  const lineInk = color(line);
  const strongInk = color(strong);
  for (const r of f.dots) {
    if (r.back !== back || r.pts.length === 0) continue;
    s.setStrokeWidth(r.kind === "hover" ? HOVER_DOT : LINE_DOT);
    s.setColor(r.kind === "hover" ? strongInk : lineInk);
    s.setAlphaf(r.a * f.alpha);
    canvas.drawPoints(PointMode.Points, pointsOf(r.pts), s);
  }
}

/** A globe being born, or a small world's sphere: one side's meridians, a hairline path each run. */
function drawStrokes(canvas: SkCanvas, b: { strokes: Stroke[] }, line: string, back: boolean, alpha: number) {
  "worklet";
  const p = Skia.Paint();
  p.setAntiAlias(true);
  p.setStyle(PaintStyle.Stroke);
  p.setStrokeWidth(WIRE_LINE);
  p.setStrokeJoin(StrokeJoin.Round);
  for (const s of b.strokes) {
    if (s.back !== back || s.a < 0.004) continue;
    p.setColor(color(line));
    p.setAlphaf(s.a * alpha);
    const path = Skia.Path.Make();
    path.moveTo(s.pts[0], s.pts[1]);
    for (let i = 2; i < s.pts.length; i += 2) path.lineTo(s.pts[i], s.pts[i + 1]);
    canvas.drawPath(path, p);
  }
}

/** A globe being born, over its pages: the connections' bright tips, your point of light, and the light's one pass (clipped to the globe). */
function drawBirth(canvas: SkCanvas, f: Frame, m: GModel) {
  "worklet";
  const b = f.birth;
  if (!b) return;
  const theme = m.ink;
  const p = Skia.Paint();
  p.setAntiAlias(true);
  for (let i = 0; i < b.heads.length; i += 3) {
    const a = b.heads[i + 2] * f.alpha;
    if (a < 0.01) continue;
    p.setColor(color(theme.light[1]));
    p.setAlphaf(a * 0.3);
    canvas.drawCircle(b.heads[i], b.heads[i + 1], HEAD * 2.4, p);
    p.setColor(color(theme.strong));
    p.setAlphaf(a);
    canvas.drawCircle(b.heads[i], b.heads[i + 1], HEAD, p);
  }
  if (b.spark) {
    const { x, y, reach, a } = b.spark;
    const g = Skia.Paint();
    g.setAntiAlias(true);
    g.setAlphaf(f.alpha);
    g.setShader(
      Skia.Shader.MakeRadialGradient(
        { x, y },
        reach,
        [color(withA("#FFFFFF", a)), color(withA(theme.youHalo, 0.85 * a)), color(withA(theme.youHalo, 0.25 * a)), color(withA(theme.youHalo, 0))],
        [0, 0.18, 0.5, 1],
        TileMode.Clamp,
      ),
    );
    canvas.drawCircle(x, y, reach, g);
  }
  if (b.sheen >= 0) {
    // a band of Sylo Light (blue, lilac, coral) crossing the globe from its upper left, brightest across the middle
    const R = f.R;
    const pos = -1.35 * R + b.sheen * 2.7 * R;
    const half = SHEEN_BAND * R;
    const dx = Math.cos(SHEEN_ANGLE);
    const dy = Math.sin(SHEEN_ANGLE);
    const peak = (theme.scheme === "dark" ? 0.26 : 0.2) * Math.sin(Math.PI * b.sheen) * f.alpha;
    const g = Skia.Paint();
    g.setAntiAlias(true);
    g.setShader(
      Skia.Shader.MakeLinearGradient(
        { x: f.cx + dx * (pos - half), y: f.cy + dy * (pos - half) },
        { x: f.cx + dx * (pos + half), y: f.cy + dy * (pos + half) },
        [
          color(withA(theme.light[0], 0)),
          color(withA(theme.light[0], peak * 0.6)),
          color(withA(theme.light[1], peak)),
          color(withA(theme.light[2], peak * 0.6)),
          color(withA(theme.light[2], 0)),
        ],
        [0, 0.32, 0.5, 0.68, 1],
        TileMode.Clamp,
      ),
    );
    canvas.save();
    const rr = R * 1.01;
    canvas.clipRRect(Skia.RRectXY(Skia.XYWHRect(f.cx - rr, f.cy - rr, rr * 2, rr * 2), rr, rr), ClipOp.Intersect, true);
    canvas.drawRect(Skia.XYWHRect(f.cx - R * 1.02, f.cy - R * 1.02, R * 2.04, R * 2.04), g);
    canvas.restore();
  }
}

/** A kind's mark, `size` across, centred at (x, y), in the frame's fill pen (`p`). */
function drawMark(canvas: SkCanvas, p: SkPaint, path: SkPath | undefined, x: number, y: number, size: number, hex: string, a: number) {
  "worklet";
  if (!path) return;
  const s = size / 24;
  p.setStyle(PaintStyle.Fill);
  p.setColor(color(hex));
  p.setAlphaf(a);
  canvas.save();
  canvas.translate(x - 12 * s, y - 12 * s);
  canvas.scale(s, s);
  canvas.drawPath(path, p);
  canvas.restore();
}

/** The light's head runs once along the link (blue at you, lilac, coral at the page) over a faint track. */
function drawLight(canvas: SkCanvas, pts: readonly number[], t: number, colors: [string, string, string], alpha: number) {
  "worklet";
  const seg: number[] = [];
  let L = 0;
  for (let i = 2; i < pts.length; i += 2) {
    const x1 = pts[i - 2];
    const y1 = pts[i - 1];
    const x2 = pts[i];
    const y2 = pts[i + 1];
    if (Number.isNaN(x1) || Number.isNaN(x2)) continue;
    const l = Math.hypot(x2 - x1, y2 - y1);
    seg.push(x1, y1, x2, y2, L, l);
    L += l;
  }
  if (L < 8 || seg.length === 0) return;
  const track = Math.min(1, t / 0.25) * Math.min(1, (1 - t) / 0.3);
  const tp = Skia.Paint();
  tp.setAntiAlias(true);
  tp.setStyle(PaintStyle.Stroke);
  tp.setStrokeWidth(1);
  tp.setColor(color(colors[1]));
  tp.setAlphaf(0.22 * track * alpha);
  const trackPath = Skia.Path.Make();
  for (let i = 0; i < seg.length; i += 6) {
    trackPath.moveTo(seg[i], seg[i + 1]);
    trackPath.lineTo(seg[i + 2], seg[i + 3]);
  }
  canvas.drawPath(trackPath, tp);
  const head = Math.min(48, L * 0.5);
  const end = t * (L + head);
  const start = end - head;
  const hp = Skia.Paint();
  hp.setAntiAlias(true);
  hp.setStyle(PaintStyle.Stroke);
  hp.setStrokeWidth(2.5);
  hp.setStrokeCap(StrokeCap.Round);
  hp.setAlphaf(Math.min(1, t / 0.2) * Math.min(1, (1 - t) / 0.25) * alpha);
  hp.setShader(
    Skia.Shader.MakeLinearGradient(
      { x: seg[0], y: seg[1] },
      { x: seg[seg.length - 4], y: seg[seg.length - 3] },
      [color(colors[0]), color(colors[1]), color(colors[2])],
      [0, 0.5, 1],
      TileMode.Clamp,
    ),
  );
  const path = Skia.Path.Make();
  let pen = false;
  for (let i = 0; i < seg.length; i += 6) {
    const l0 = seg[i + 4];
    const l = seg[i + 5];
    const a = Math.max(start, l0);
    const b = Math.min(end, l0 + l);
    if (b <= a) {
      pen = false;
      continue;
    }
    const k1 = (a - l0) / l;
    const k2 = (b - l0) / l;
    const x1 = seg[i] + (seg[i + 2] - seg[i]) * k1;
    const y1 = seg[i + 1] + (seg[i + 3] - seg[i + 1]) * k1;
    if (!pen) path.moveTo(x1, y1);
    path.lineTo(seg[i] + (seg[i + 2] - seg[i]) * k2, seg[i + 1] + (seg[i + 3] - seg[i + 1]) * k2);
    pen = true;
  }
  canvas.drawPath(path, hp);
}

/**
 * The paints a frame draws its pages with, made once a frame and shared by every page (each use sets what it needs: style, width,
 * colour), never a handful of new ones per page per frame: a world of sixty pages made some four hundred paints a frame, each a native
 * object the UI thread's collector has to clear while the globe turns.
 */
type Pens = { p: SkPaint; text: SkPaint; halo: SkPaint; image: SkPaint; shadow: SkPaint };

function pensOf(): Pens {
  "worklet";
  const p = Skia.Paint();
  p.setAntiAlias(true);
  const text = Skia.Paint();
  text.setAntiAlias(true);
  const halo = Skia.Paint();
  halo.setAntiAlias(true);
  halo.setStyle(PaintStyle.Stroke);
  halo.setStrokeWidth(3);
  halo.setStrokeJoin(StrokeJoin.Round);
  const image = Skia.Paint();
  // the card's shadow: a blurred rounded rect (a mask filter, which Skia caches), never an image
  // filter (an offscreen blur pass per card per frame: its first use cost 574 ms on iOS)
  const shadow = Skia.Paint();
  shadow.setAntiAlias(true);
  shadow.setMaskFilter(Skia.MaskFilter.MakeBlur(BlurStyle.Normal, 7, true));
  return { p, text, halo, image, shadow };
}

/** A picture in a disc, cropped round inside its ring. */
function drawFace(canvas: SkCanvas, ip: SkPaint, photo: SkImage, x: number, y: number, r: number, ring: number, a: number) {
  "worklet";
  canvas.save();
  // a round rect, not a circle path: an analytic clip, never a mask drawn every frame
  const rr = r - ring;
  canvas.clipRRect(Skia.RRectXY(Skia.XYWHRect(x - rr, y - rr, rr * 2, rr * 2), rr, rr), ClipOp.Intersect, true);
  const iw = photo.width();
  const ih = photo.height();
  const s = Math.max((2 * rr) / iw, (2 * rr) / ih);
  ip.setAlphaf(a);
  canvas.drawImageRect(photo, Skia.XYWHRect(0, 0, iw, ih), Skia.XYWHRect(x - (iw * s) / 2, y - (ih * s) / 2, iw * s, ih * s), ip);
  canvas.restore();
}

function drawPage(
  canvas: SkCanvas,
  pens: Pens,
  n: NodeOut,
  m: GModel,
  fonts: Fonts,
  marks: Record<string, SkPath>,
  photos: (SkImage | null)[],
  alpha: number,
  glow: Frame["glow"],
) {
  "worklet";
  const a = n.a * alpha * Math.min(1, n.z / 0.12);
  if (a < 0.01) return;
  const pg = m.pages[n.i];
  const theme = m.ink;
  const { x, y, r } = n;
  const p = pens.p;
  const fill = (hex: string, alphaK: number, rad: number) => {
    p.setStyle(PaintStyle.Fill);
    ink(p, hex, a * alphaK);
    canvas.drawCircle(x, y, rad, p);
  };
  const photo = pg.photo !== null ? photos[pg.photo] : null;
  if (pg.you) {
    // you: white on your blue, in a glow of it that breathes, and a ring that leaves you on each breath
    const reach = r * (GLOW_REACH + GLOW_SWELL * glow.breath);
    // the web's two-radius gradient (r × 0.8 → reach) as stops along one radius
    const k0 = (r * 0.8) / reach;
    const core = color(withA(theme.youHalo, 0.34 + 0.2 * glow.breath));
    const bloom = Skia.Paint();
    bloom.setAntiAlias(true);
    bloom.setAlphaf(a);
    bloom.setShader(
      Skia.Shader.MakeRadialGradient(
        { x, y },
        reach,
        [core, core, color(withA(theme.youHalo, 0.12 + 0.08 * glow.breath)), color(withA(theme.youHalo, 0))],
        [0, k0, k0 + (1 - k0) * 0.4, 1],
        TileMode.Clamp,
      ),
    );
    canvas.drawCircle(x, y, reach, bloom);
    if (glow.ring >= 0) {
      const out = 1 - (1 - glow.ring) * (1 - glow.ring);
      p.setStyle(PaintStyle.Stroke);
      p.setStrokeWidth(1.5);
      ink(p, theme.youHalo, a * RING_ALPHA * (1 - glow.ring) * (1 - glow.ring));
      canvas.drawCircle(x, y, r + 2 + r * RING_REACH * out, p);
    }
    fill(pg.hue, 1, r);
    if (photo) drawFace(canvas, pens.image, photo, x, y, r, 1.5, a);
    else drawMark(canvas, p, marks.person, x, y, r * 0.9, pg.onSolid, a);
  } else if (photo) {
    fill(pg.hue, 1, r);
    drawFace(canvas, pens.image, photo, x, y, r, n.strong ? Math.max(2.5, r / 8) : 1.5, a);
  } else if (pg.photo !== null) {
    // its picture is still decoding: the ringed disc it will sit in, never a stand-in initial
    fill(pg.hue, 1, r);
    fill(theme.halo, 1, r - 1.5);
  } else {
    fill(n.strong ? pg.hue : pg.tint, 1, r);
    if (!n.strong) {
      p.setStyle(PaintStyle.Stroke);
      p.setStrokeWidth(1);
      ink(p, pg.hue, a * (theme.scheme === "light" ? 0.2 : 0.25));
      canvas.drawCircle(x, y, r - 0.5, p);
    }
    const markInk = n.strong ? pg.onSolid : pg.ink;
    if (pg.kind === "person") {
      // the initial, set at INITIAL pt and scaled to the disc
      const k = (r * 0.84) / INITIAL;
      const w = fonts.initial.measureText(pg.initial).width;
      const tp = pens.text;
      ink(tp, markInk, a);
      canvas.save();
      canvas.translate(x, y);
      canvas.scale(k, k);
      canvas.drawText(pg.initial, -w / 2, INITIAL * 0.36, tp, fonts.initial);
      canvas.restore();
    } else if (marks[pg.kind]) drawMark(canvas, p, marks[pg.kind], x, y, r * 0.92, markInk, a);
  }
  if (n.strong) {
    p.setStyle(PaintStyle.Stroke);
    p.setStrokeWidth(2);
    ink(p, pg.hue, a * 0.45);
    canvas.drawCircle(x, y, r + 3.5, p);
  }

  const look = m.look;
  if (n.name > 0.01) {
    // the weight its width was measured in (model.ts)
    const font = pg.ring <= 1 ? fonts.nameStrong : fonts.name;
    const w = pg.lw;
    const size = look.label * m.text;
    const ty = n.by + size * 1.02;
    // centred in its box, which slides in at the stage's side to stay whole
    const tx = n.bx + n.bw / 2 - w / 2;
    const halo = pens.halo;
    ink(halo, theme.halo, n.name * 0.85);
    canvas.drawText(pg.label, tx, ty, halo, font);
    const tp = pens.text;
    ink(tp, theme.name, n.name);
    canvas.drawText(pg.label, tx, ty, tp, font);
  }
  if (n.card > 0.01) {
    const rr = Skia.RRectXY(Skia.XYWHRect(n.bx, n.by, n.bw, n.bh), 12, 12);
    // the card's shadow (the frame's shadow pen: its blur set once, pensOf)
    const shadow = pens.shadow;
    ink(shadow, theme.scheme === "dark" ? "#000000" : "#111217", n.card * (theme.scheme === "dark" ? 0.45 : 0.12));
    canvas.drawRRect(Skia.RRectXY(Skia.XYWHRect(n.bx, n.by + 4, n.bw, n.bh), 12, 12), shadow);
    p.setStyle(PaintStyle.Fill);
    ink(p, theme.card, n.card);
    canvas.drawRRect(rr, p);
    p.setStyle(PaintStyle.Stroke);
    p.setStrokeWidth(1);
    ink(p, theme.cardEdge, n.card);
    canvas.drawRRect(rr, p);
    const nameSize = look.cardName * m.text;
    const roleSize = look.cardRole * m.text;
    const top = n.by + CARD_PAD * 0.7;
    const tp = pens.text;
    ink(tp, theme.name, n.card);
    const nw = Math.min(pg.cw, n.bw - CARD_PAD * 2);
    canvas.save();
    canvas.clipRect(Skia.XYWHRect(n.bx + CARD_PAD, n.by, n.bw - CARD_PAD * 2, n.bh), ClipOp.Intersect, true);
    canvas.drawText(pg.label, x - nw / 2, top + nameSize * 1.05, tp, fonts.cardName);
    ink(tp, theme.role, n.card);
    const rw = Math.min(pg.rw, n.bw - CARD_PAD * 2);
    canvas.drawText(pg.role, x - rw / 2, top + nameSize * 1.3 + roleSize * 1.15, tp, fonts.cardRole);
    canvas.restore();
  }
}

function paint(canvas: SkCanvas, f: Frame, m: GModel, fonts: Fonts, marks: Record<string, SkPath>, photos: (SkImage | null)[], selT: number) {
  "worklet";
  const theme = m.ink;
  const p = Skia.Paint();
  p.setAntiAlias(true);

  // stars, bucketed by size and brightness (one call a bucket)
  const buckets: Record<string, { x: number; y: number }[]> = {};
  for (let i = 0; i < f.stars.length; i += 4) {
    const key = `${Math.round(f.stars[i + 2] * 2)}|${Math.round(Math.min(1, f.stars[i + 3] * theme.starAlpha) * 10)}`;
    (buckets[key] ??= []).push({ x: f.stars[i], y: f.stars[i + 1] });
  }
  p.setColor(color(theme.star));
  p.setStrokeCap(StrokeCap.Round);
  p.setStyle(PaintStyle.Stroke);
  for (const key of Object.keys(buckets)) {
    const [w, a] = key.split("|").map(Number);
    p.setAlphaf(a / 10);
    p.setStrokeWidth(w / 2);
    canvas.drawPoints(PointMode.Points, buckets[key], p);
  }
  p.setStyle(PaintStyle.Fill);

  // a globe being born, or a small world's sphere (./quiet): the meridians round the back, under everything on the far side
  const sphere = f.birth ?? f.sphere;
  if (sphere) drawStrokes(canvas, sphere, theme.line, true, f.alpha);

  // the far side: its dotted lines, and its pages as small faint stars of their colour
  drawDots(canvas, f, theme.line, theme.strong, true);
  for (const n of f.back) {
    const d = farDot(n);
    if (d.a < 0.01) continue;
    p.setColor(color(m.pages[n.i].hue));
    p.setAlphaf(d.a * f.alpha);
    canvas.drawCircle(n.x, n.y, d.r, p);
  }

  // the near side's meridians (a globe being born, or a small world's sphere), then its dotted lines
  if (sphere) drawStrokes(canvas, sphere, theme.line, false, f.alpha);
  drawDots(canvas, f, theme.line, theme.strong, false);

  // the picked page's own links, in its colour fading into each neighbour's, their dots flowing out of it
  const k = Math.min(1, selT);
  for (const l of f.kin) {
    if (!l.dots.length) continue;
    const a = m.pages[l.from];
    const b = m.pages[l.to];
    let A: NodeOut | null = null;
    let B: NodeOut | null = null;
    for (const n of f.front) {
      if (n.i === l.from) A = n;
      if (n.i === l.to) B = n;
    }
    for (const n of f.back) {
      if (n.i === l.from) A = n;
      if (n.i === l.to) B = n;
    }
    if (!A || !B) continue;
    const s = Skia.Paint();
    s.setAntiAlias(true);
    s.setStyle(PaintStyle.Stroke);
    s.setStrokeCap(StrokeCap.Round);
    s.setStrokeWidth(KIN_DOT);
    s.setAlphaf(f.alpha);
    s.setShader(
      Skia.Shader.MakeLinearGradient(
        { x: A.x, y: A.y },
        { x: B.x, y: B.y },
        [color(withA(a.hue, 0.95 * k)), color(withA(b.you ? theme.strong : b.hue, 0.8 * k))],
        null,
        TileMode.Clamp,
      ),
    );
    canvas.drawPoints(PointMode.Points, pointsOf(l.dots), s);
  }

  // pages, nearest last (your glow under you), with the frame's one set of pens
  const pens = pensOf();
  for (const n of f.front) drawPage(canvas, pens, n, m, fonts, marks, photos, f.alpha, f.glow);

  if (f.light) drawLight(canvas, f.light.pts, f.light.t, theme.light, f.alpha);

  // a globe being born: the tips of the connections being drawn, your point of light, the light's one pass across it
  if (f.birth) drawBirth(canvas, f, m);

  // zoomed past the stage's top or foot: the globe fades into the page there
  if (f.edge > 0.01) {
    for (const [y0, y1] of [
      [0, EDGE],
      [f.h, f.h - EDGE],
    ]) {
      const e = Skia.Paint();
      e.setAlphaf(f.edge);
      e.setShader(Skia.Shader.MakeLinearGradient({ x: 0, y: y0 }, { x: 0, y: y1 }, [color(theme.space), color(withA(theme.space, 0))], null, TileMode.Clamp));
      canvas.drawRect(Skia.XYWHRect(0, Math.min(y0, y1), f.w, EDGE), e);
    }
  }
}
