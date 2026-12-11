/**
 * Globe (web): Mepedia's globe drawn into one 2D canvas, the same scene the phone's Skia canvas paints
 * (scene.ts), with the web's own hands: a pointer drag turns it (the point you grabbed stays under
 * the pointer), a throw coasts and slows, two fingers pinch, the wheel zooms about the pointer where
 * the globe is the page (pages mode; elsewhere only a pinch, ctrl + wheel, does, and the page keeps
 * its scroll), Safari's trackpad pinch too, a double click flies in to the point, and the keys turn
 * and zoom it while focus is on it.
 *
 * Why a 2D canvas: no download (CanvasKit is 2.9 MB, never on a first paint), the browser's
 * own crisp text, and a few hundred shapes a frame are nothing to it: it holds 60 fps in Chrome and
 * Safari where SVG nodes re-laid per frame (LifeMap) dropped frames on every pick. While Mepedia is
 * the page you see (the ambient gate: in front, motion allowed) it draws every frame, for the lines'
 * flowing dots and your glow; otherwise only when something changed (the camera, a pick, a hover,
 * the size), so a still globe costs nothing.
 *
 * Nothing draws until the stage has a real size: a hidden tab lays out at 0 × 0, and the globe never
 * projects from that (or animates from it) when the tab comes back.
 */
import { Asset } from "expo-asset";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { useAmbientMotion, useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";

import { clampZoom, releaseSpin, rubberZoom, ZOOM_STEP } from "./camera";
import { HOVER_DOT, KIN_DOT, LINE_DOT } from "./dots";
import { GLOBE_FONT } from "./font";
import type { GlobeProps } from "./Globe.types";
import { farDot, hitAt, POINTER_SLOP, TOUCH_REACH } from "./hit";
import { stateOf, useGlobeLive } from "./live";
import { KIND_MARK } from "./marks";
import type { GModel, GPage } from "./model";
import { CARD_PAD, type Frame, frameOf, type NodeOut, type Stroke } from "./scene";
import { faceAt, grabAt, PITCH_MAX, rubberPitch, turnOf, unrot, type V3 } from "./sphere";
import { useStageMotion } from "./stage";

/** How deep the stage's edges fade (pt). */
const EDGE = 28;
/** Your glow: how far it reaches (× your radius) and how much further at the top of a breath; the ring's reach past you and its opacity as it leaves. */
const GLOW_REACH = 2.1;
const GLOW_SWELL = 0.5;
const RING_REACH = 1.6;
const RING_ALPHA = 0.5;
const FONT = GLOBE_FONT;
/** A globe being born (the native canvas's too): its meridians' width (pt), a connection's tip's radius, and the light's band (× the radius) and angle. */
const WIRE_LINE = 0.75;
const HEAD = 1.8;
const SHEEN_BAND = 0.5;
const SHEEN_ANGLE = Math.PI * 0.2;
/** pt a press may travel and still be a click, and ms it may last. */
const CLICK_SLOP = 5;
const CLICK_MS = 600;
/** How far a key turns the globe (rad) and tilts it. */
const KEY_TURN = 0.35;
const KEY_TILT = 0.25;
/** A wheel notch's zoom (a mouse's 100 is about ×1.25) and a trackpad pinch's. */
const WHEEL_ZOOM = 0.0022;
const PINCH_ZOOM = 0.012;

const CSS = `
.sylo-globe { outline: none; border-radius: 16px; }
.sylo-globe:focus-visible { box-shadow: inset 0 0 0 2px var(--sylo-globe-focus); }
`;

/** One Path2D per kind mark, made once. */
const MARKS = new Map<string, Path2D>();
function markOf(kind: string): Path2D | null {
  if (typeof Path2D === "undefined") return null;
  let p = MARKS.get(kind);
  if (!p) {
    p = new Path2D(KIND_MARK[kind as keyof typeof KIND_MARK]);
    MARKS.set(kind, p);
  }
  return p;
}

type Live = ReturnType<typeof useGlobeLive>;

export function Globe(props: GlobeProps) {
  const { model, width, height, cx, cy, r0, camera, selected, focus, hovered, reveal, focused, reduced } = props;
  const { colors } = useTheme();
  const ready = width > 0 && height > 0 && r0 > 0;
  const live = useGlobeLive({ model, selected, focus, hovered, reveal, reduced, ready, focused, camera });
  const stage = useStageMotion(cx, cy, r0, reduced);
  // the lines flow and your glow breathes only while you can see them (the ambient gate)
  const alive = useAmbientMotion(ready);
  const host = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const images = useImages(model.photos);
  // the latest of everything the loop and the handlers read (kept current after each render)
  const now = useRef({ props, live, images, ready, stage, alive });
  useEffect(() => {
    now.current = { props, live, images, ready, stage, alive };
  });
  // a change React knows about (the model, the size, a picture arriving) redraws once
  const dirty = useRef(0);
  useEffect(() => {
    dirty.current++;
  }, [model, width, height, cx, cy, r0, images.version]);

  useEffect(() => injectCSS("globe", CSS), []);
  // dev: the camera and the live state, for frame-by-frame measurement over CDP
  useEffect(() => {
    if (!__DEV__) return;
    (window as unknown as { __globe?: unknown }).__globe = { camera, live };
  }, [camera, live]);

  // the camera's own idea of the stage (only a real one: never 0 × 0)
  useEffect(() => {
    if (ready) camera.frame.set({ w: width, h: height, cx, cy, r0 });
  }, [ready, camera.frame, width, height, cx, cy, r0]);

  // ── the frame loop: draws only when something it reads has changed
  useEffect(() => {
    let raf = 0;
    let last = "";
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const n = now.current;
      if (!n.ready) return;
      const c = canvas.current;
      if (!c) return;
      const { camera: cam, model: m } = n.props;
      // the ambient clock: every frame while alive (the dots flow, your glow breathes), else still; and a globe being born, at its own
      const b = n.props.birth;
      const st = stateOf(n.live, n.alive ? performance.now() / 1000 : 0, b ? { t: b.t.get(), plan: b.plan, reduced: n.props.reduced } : null);
      const g = n.stage;
      const key = `${cam.yaw.get()}|${cam.pitch.get()}|${cam.zoom.get()}|${g.cx.get()}|${g.cy.get()}|${g.r0.get()}|${st.sel}|${st.selT}|${st.back}|${st.focusT}|${st.focus.join("")}|${st.hover}|${st.reveal}|${st.light}|${st.t}|${st.birth?.t ?? -1}|${dirty.current}`;
      if (key === last) return;
      last = key;
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      const W = Math.round(n.props.width * dpr);
      const H = Math.round(n.props.height * dpr);
      if (c.width !== W || c.height !== H) {
        c.width = W;
        c.height = H;
      }
      const ctx = c.getContext("2d");
      if (!ctx) return;
      const f = frameOf(
        m,
        {
          yaw: cam.yaw.get(),
          pitch: cam.pitch.get(),
          zoom: cam.zoom.get(),
          w: n.props.width,
          h: n.props.height,
          cx: g.cx.get(),
          cy: g.cy.get(),
          r0: g.r0.get(),
        },
        st,
      );
      lastFrame.current = f;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paint(ctx, f, m, n.images.list, st.selT, n.props.width, n.props.height);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  const lastFrame = useRef<Frame | null>(null);

  // ── hands: pointer, wheel, Safari's pinch, keys
  useEffect(() => {
    const el = canvas.current;
    const box = host.current;
    if (!el || !box) return;
    const pointers = new Map<number, { x: number; y: number }>();
    let drag: { id: number; g: V3; x0: number; y0: number; t0: number; moved: boolean; samples: { t: number; x: number; y: number }[] } | null = null;
    let pinch: { d0: number; z0: number; g: V3 } | null = null;
    let wheel: { target: number; g: V3; x: number; y: number; raf: number } | null = null;
    let hoverId: string | null = null;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const P = () => now.current.props;
    // the globe as it is drawn now (its centre and radius glide when the stage changes)
    const C = () => ({ cx: now.current.stage.cx.get(), cy: now.current.stage.cy.get() });
    const R = () => now.current.stage.r0.get() * P().camera.zoom.get();
    /** The world point under a stage point now. */
    const grabbed = (x: number, y: number): V3 => {
      const cam = P().camera;
      const [fx, fy, fz] = faceAt(x, y, C().cx, C().cy, R());
      const [gx, gy, gz] = unrot(turnOf(cam.yaw.get(), cam.pitch.get()), fx, fy, fz);
      return { x: gx, y: gy, z: gz };
    };
    /** Turn so that g sits under (x, y) at the current zoom. */
    const holdAt = (g: V3, x: number, y: number) => {
      const cam = P().camera;
      const [fx, fy, fz] = faceAt(x, y, C().cx, C().cy, R());
      const to = grabAt(g.x, g.y, g.z, fx, fy, fz, cam.yaw.get());
      cam.yaw.set(to.yaw);
      cam.pitch.set(rubberPitch(to.pitch));
    };
    // (a page's 44 pt target reaches past the rim, so the touch zone does too)
    const onGlobe = (x: number, y: number) => Math.hypot(x - C().cx, y - C().cy) <= R() + TOUCH_REACH;
    const finishReveal = (l: Live) => {
      if (l.reveal.get() < 1) l.reveal.set(1);
    };

    const down = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const at = local(e);
      // where the globe shares the page, a touch beside it scrolls the page
      if (P().sharesScroll && !onGlobe(at.x, at.y) && e.pointerType !== "mouse") return;
      pointers.set(e.pointerId, at);
      el.setPointerCapture(e.pointerId);
      P().camera.stop();
      cancelWheel();
      finishReveal(now.current.live);
      if (pointers.size === 1) {
        drag = {
          id: e.pointerId,
          g: grabbed(at.x, at.y),
          x0: at.x,
          y0: at.y,
          t0: performance.now(),
          moved: false,
          samples: [{ t: performance.now(), x: at.x, y: at.y }],
        };
        pinch = null;
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: P().camera.zoom.get(), g: grabbed(mx, my) };
        if (drag) drag.moved = true;
      }
    };
    const move = (e: PointerEvent) => {
      const at = local(e);
      if (!pointers.has(e.pointerId)) {
        // hover: the page under the pointer lifts its links; the cursor says what a press does
        if (e.pointerType !== "mouse") return;
        const f = lastFrame.current;
        const i = f ? hitAt(f, at.x, at.y, 0, POINTER_SLOP) : -1;
        const id = i >= 0 ? P().model.pages[i].id : null;
        el.style.cursor = id ? "pointer" : P().sharesScroll && !onGlobe(at.x, at.y) ? "default" : "grab";
        if (id !== hoverId) {
          hoverId = id;
          P().onHover?.(id);
        }
        return;
      }
      pointers.set(e.pointerId, at);
      if (pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        const cam = P().camera;
        cam.zoom.set(rubberZoom(pinch.z0 * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d0)));
        holdAt(pinch.g, (a.x + b.x) / 2, (a.y + b.y) / 2);
        return;
      }
      if (!drag || drag.id !== e.pointerId) return;
      if (!drag.moved && Math.hypot(at.x - drag.x0, at.y - drag.y0) < CLICK_SLOP) return;
      if (!drag.moved) el.style.cursor = "grabbing";
      drag.moved = true;
      holdAt(drag.g, at.x, at.y);
      const t = performance.now();
      drag.samples.push({ t, x: at.x, y: at.y });
      while (drag.samples.length > 2 && t - drag.samples[0].t > 100) drag.samples.shift();
    };
    const up = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      const at = local(e);
      pointers.delete(e.pointerId);
      const cam = P().camera;
      if (pinch) {
        if (pointers.size < 2) {
          const z = cam.zoom.get();
          if (clampZoom(z) !== z) cam.zoomTo(z);
          pinch = null;
          // the finger left on the glass carries on turning from where it is
          const rest = [...pointers.entries()][0];
          drag = rest ? { id: rest[0], g: grabbed(rest[1].x, rest[1].y), x0: rest[1].x, y0: rest[1].y, t0: performance.now(), moved: true, samples: [] } : null;
        }
        return;
      }
      if (!drag || drag.id !== e.pointerId) return;
      const d = drag;
      drag = null;
      el.style.cursor = "grab";
      if (!d.moved && performance.now() - d.t0 < CLICK_MS) {
        const f = lastFrame.current;
        const i = f ? (e.pointerType === "mouse" ? hitAt(f, at.x, at.y, 0, POINTER_SLOP) : hitAt(f, at.x, at.y, TOUCH_REACH)) : -1;
        P().onPress(i >= 0 ? P().model.pages[i].id : null);
        return;
      }
      // a throw: the hand's last ~80 ms, as the globe's own spin
      const s = d.samples;
      const t = performance.now();
      const last = s[s.length - 1];
      const first = s.find((q) => t - q.t < 100) ?? last;
      const dt = (last.t - first.t) / 1000;
      const stale = t - last.t > 60;
      const vx = !stale && dt > 0.008 ? (last.x - first.x) / dt : 0;
      const vy = !stale && dt > 0.008 ? (last.y - first.y) / dt : 0;
      const spin = spinOf(d.g, last.x, last.y, vx, vy);
      releaseSpin(cam.yaw, cam.pitch, spin.yaw, spin.pitch, cam.reduced);
    };
    /** The globe's angular speed from the hand's (pt/s): where the held point would be a moment on. */
    const spinOf = (g: V3, x: number, y: number, vx: number, vy: number) => {
      const cam = P().camera;
      const h = 1 / 60;
      const [ax, ay, az] = faceAt(x, y, C().cx, C().cy, R());
      const [bx, by, bz] = faceAt(x + vx * h, y + vy * h, C().cx, C().cy, R());
      const a = grabAt(g.x, g.y, g.z, ax, ay, az, cam.yaw.get());
      const b = grabAt(g.x, g.y, g.z, bx, by, bz, a.yaw);
      return { yaw: (b.yaw - a.yaw) / h, pitch: (Math.max(-PITCH_MAX, Math.min(PITCH_MAX, b.pitch)) - Math.max(-PITCH_MAX, Math.min(PITCH_MAX, a.pitch))) / h };
    };
    const cancel = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (drag?.id === e.pointerId) drag = null;
      if (pointers.size < 2) pinch = null;
    };
    const leave = () => {
      if (hoverId !== null) {
        hoverId = null;
        P().onHover?.(null);
      }
    };

    // the wheel: zooms toward the point under the pointer, gliding a run of notches as one move
    const cancelWheel = () => {
      if (wheel) cancelAnimationFrame(wheel.raf);
      wheel = null;
    };
    const glide = () => {
      if (!wheel) return;
      const cam = P().camera;
      const z = cam.zoom.get();
      const next = z + (wheel.target - z) * 0.32;
      const done = Math.abs(wheel.target - next) < 0.002;
      cam.zoom.set(done ? wheel.target : next);
      holdAt(wheel.g, wheel.x, wheel.y);
      if (done) wheel = null;
      else wheel.raf = requestAnimationFrame(glide);
    };
    const onWheel = (e: WheelEvent) => {
      const pinching = e.ctrlKey;
      if (!pinching && !P().wheelZooms) return;
      e.preventDefault();
      const at = local(e);
      const cam = P().camera;
      cam.stop();
      finishReveal(now.current.live);
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const from = wheel?.target ?? cam.zoom.get();
      const target = clampZoom(from * Math.exp(-e.deltaY * unit * (pinching ? PINCH_ZOOM : WHEEL_ZOOM)));
      const g = wheel?.g ?? grabbed(at.x, at.y);
      if (pinching || cam.reduced) {
        // the fingers lead: no easing between a pinch's own small steps
        cancelWheel();
        cam.zoom.set(target);
        holdAt(g, at.x, at.y);
        return;
      }
      if (wheel) {
        wheel.target = target;
        wheel.x = at.x;
        wheel.y = at.y;
        return;
      }
      wheel = { target, g, x: at.x, y: at.y, raf: requestAnimationFrame(glide) };
    };
    let gesture: { z0: number; g: V3; x: number; y: number } | null = null;
    const gStart = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { clientX: number; clientY: number };
      const at = local(g);
      gesture = { z0: P().camera.zoom.get(), g: grabbed(at.x, at.y), x: at.x, y: at.y };
    };
    const gChange = (e: Event) => {
      e.preventDefault();
      if (!gesture) return;
      const g = e as Event & { scale: number };
      P().camera.zoom.set(rubberZoom(gesture.z0 * g.scale));
      holdAt(gesture.g, gesture.x, gesture.y);
    };
    const gEnd = () => {
      const cam = P().camera;
      const z = cam.zoom.get();
      if (clampZoom(z) !== z) cam.zoomTo(z);
      gesture = null;
    };
    const dbl = (e: MouseEvent) => {
      const at = local(e);
      const f = lastFrame.current;
      if (f && hitAt(f, at.x, at.y, 0, POINTER_SLOP) >= 0) return;
      if (P().sharesScroll && !onGlobe(at.x, at.y)) return;
      // Google Earth's double click: fly in, the point brought to the middle
      const g = grabbed(at.x, at.y);
      const cam = P().camera;
      cam.turnTo(g);
      cam.zoomTo(cam.zoom.get() >= 2.9 ? 1 : cam.zoom.get() * ZOOM_STEP);
    };
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const cam = P().camera;
      switch (e.key) {
        case "ArrowLeft":
          cam.turnBy(KEY_TURN, 0);
          break;
        case "ArrowRight":
          cam.turnBy(-KEY_TURN, 0);
          break;
        case "ArrowUp":
          cam.turnBy(0, KEY_TILT);
          break;
        case "ArrowDown":
          cam.turnBy(0, -KEY_TILT);
          break;
        case "+":
        case "=":
          cam.zoomBy(ZOOM_STEP);
          break;
        case "-":
        case "_":
          cam.zoomBy(1 / ZOOM_STEP);
          break;
        case "0":
          cam.rest();
          break;
        case "Escape":
          if (!P().onEscape) return;
          P().onEscape?.();
          break;
        default:
          return;
      }
      e.preventDefault();
    };

    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", cancel);
    el.addEventListener("pointerleave", leave);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", gStart);
    el.addEventListener("gesturechange", gChange);
    el.addEventListener("gestureend", gEnd);
    el.addEventListener("dblclick", dbl);
    box.addEventListener("keydown", key);
    return () => {
      cancelWheel();
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", cancel);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", gStart);
      el.removeEventListener("gesturechange", gChange);
      el.removeEventListener("gestureend", gEnd);
      el.removeEventListener("dblclick", dbl);
      box.removeEventListener("keydown", key);
    };
  }, []);

  return (
    <View style={{ width, height }}>
      <div
        ref={host}
        className="sylo-globe"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the globe turns with the arrow keys, so it takes focus
        tabIndex={0}
        role="img"
        aria-label={props.accessibilityLabel}
        aria-description={props.accessibilityHint}
        style={{ width, height, position: "relative", ["--sylo-globe-focus" as string]: colors.border.focus }}
      >
        <canvas
          ref={canvas}
          aria-hidden
          style={{
            width,
            height,
            display: "block",
            cursor: "grab",
            // where the globe shares the page, a vertical swipe still scrolls it on a touch screen
            touchAction: props.sharesScroll ? "pan-y" : "none",
            userSelect: "none",
            WebkitUserSelect: "none",
          }}
        />
      </div>
    </View>
  );
}

/** The pictures, loaded once per model; `version` bumps as each arrives (one redraw). */
function useImages(files: readonly (number | string)[]): { list: (HTMLImageElement | null)[]; version: number } {
  const key = files.map(faceKey).join(",");
  // keyed by the set they were loaded for, so a new set never shows the last one's pictures
  const [got, setGot] = useState<{ key: string; list: (HTMLImageElement | null)[]; version: number }>({ key: "", list: [], version: 0 });
  useEffect(() => {
    let alive = true;
    files.forEach((file, i) => {
      const img = new window.Image();
      img.decoding = "async";
      img.onload = () => {
        if (!alive) return;
        setGot((g) => {
          const list = g.key === key ? g.list.slice() : files.map(() => null);
          list[i] = img;
          return { key, list, version: g.version + 1 };
        });
      };
      img.src = typeof file === "string" ? file : Asset.fromModule(file).uri;
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return got.key === key ? got : NO_IMAGES;
}
/** A face's identity in a set's key: a data address by its length and ends (a picture changed is a new set), a module by its number. */
function faceKey(file: number | string): string {
  return typeof file === "string" ? `${file.length}:${file.slice(64, 96)}:${file.slice(-32)}` : String(file);
}

/** A picture in a disc: cropped round inside the ring, filling it. */
function face(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, r: number, ring: number) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r - ring, 0, Math.PI * 2);
  ctx.clip();
  const s = Math.max((2 * (r - ring)) / img.width, (2 * (r - ring)) / img.height);
  ctx.drawImage(img, x - (img.width * s) / 2, y - (img.height * s) / 2, img.width * s, img.height * s);
  ctx.restore();
}

const NO_IMAGES = { list: [] as (HTMLImageElement | null)[], version: 0 };

// ───────────────────────────────────────────── painting

function rgba(hex: string, a: number): string {
  if (!hex.startsWith("#")) return hex;
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;
}

function paint(ctx: CanvasRenderingContext2D, f: Frame, m: GModel, imgs: (HTMLImageElement | null)[], selT: number, w: number, h: number) {
  const ink = m.ink;
  ctx.clearRect(0, 0, w, h);
  ctx.globalAlpha = 1;

  // stars
  ctx.fillStyle = ink.star;
  for (let i = 0; i < f.stars.length; i += 4) {
    const s = f.stars[i + 2];
    ctx.globalAlpha = f.stars[i + 3] * ink.starAlpha;
    if (s < 1.1) ctx.fillRect(f.stars[i] - s / 2, f.stars[i + 1] - s / 2, s, s);
    else {
      ctx.beginPath();
      ctx.arc(f.stars[i], f.stars[i + 1], s / 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = f.alpha;

  // a globe being born, or a small world's sphere (./quiet): the meridians round the back, under everything on the far side
  const sphere = f.birth ?? f.sphere;
  if (sphere) drawStrokes(ctx, sphere, ink.line, true, f.alpha);

  // the far side: its dotted lines, and its pages as small faint stars of their colour
  drawDots(ctx, f, ink.line, ink.strong, true);
  for (const n of f.back) {
    const d = farDot(n);
    if (d.a < 0.01) continue;
    ctx.globalAlpha = d.a * f.alpha;
    ctx.fillStyle = m.pages[n.i].hue;
    circle(ctx, n.x, n.y, d.r);
  }

  // the near side's meridians (a globe being born, or a small world's sphere), then its dotted lines
  if (sphere) drawStrokes(ctx, sphere, ink.line, false, f.alpha);
  drawDots(ctx, f, ink.line, ink.strong, false);

  // the picked page's own links, in its colour fading into each neighbour's, their dots flowing out of it
  const k = Math.min(1, selT);
  for (const l of f.kin) {
    if (!l.dots.length) continue;
    const a = m.pages[l.from];
    const b = m.pages[l.to];
    const A = f.front.find((n) => n.i === l.from) ?? f.back.find((n) => n.i === l.from);
    const B = f.front.find((n) => n.i === l.to) ?? f.back.find((n) => n.i === l.to);
    if (!A || !B) continue;
    const g = ctx.createLinearGradient(A.x, A.y, B.x, B.y);
    g.addColorStop(0, rgba(a.hue, 0.95 * k));
    g.addColorStop(1, rgba(b.you ? ink.strong : b.hue, 0.8 * k));
    ctx.fillStyle = g;
    ctx.globalAlpha = f.alpha;
    dotPath(ctx, l.dots, KIN_DOT / 2);
    ctx.fill();
  }

  // pages, nearest last (your glow under you)
  for (const n of f.front) drawPage(ctx, n, m.pages[n.i], m, imgs, f.alpha, f.glow);

  // the light: one pass from you to the page you picked
  if (f.light) drawLight(ctx, f.light.pts, f.light.t, ink.light, f.alpha);

  // a globe being born: the tips of the connections being drawn, your point of light, the light's one pass across it
  if (f.birth) drawBirth(ctx, f, m);

  // zoomed past the stage's top or foot: the globe fades into the page there
  if (f.edge > 0.01) {
    ctx.globalAlpha = f.edge;
    for (const [y0, y1] of [
      [0, EDGE],
      [h, h - EDGE],
    ]) {
      const g = ctx.createLinearGradient(0, y0, 0, y1);
      g.addColorStop(0, ink.space);
      g.addColorStop(1, rgba(ink.space, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, Math.min(y0, y1), w, EDGE);
    }
  }
  ctx.globalAlpha = 1;
}

/** One side's dotted lines (a fill per run of alike dots). */
function drawDots(ctx: CanvasRenderingContext2D, f: Frame, line: string, strong: string, back: boolean) {
  for (const r of f.dots) {
    if (r.back !== back || r.pts.length === 0) continue;
    ctx.globalAlpha = r.a * f.alpha;
    ctx.fillStyle = r.kind === "hover" ? strong : line;
    dotPath(ctx, r.pts, (r.kind === "hover" ? HOVER_DOT : LINE_DOT) / 2);
    ctx.fill();
  }
}

/** A globe being born, or a small world's sphere: one side's meridians, a hairline each run. */
function drawStrokes(ctx: CanvasRenderingContext2D, b: { strokes: Stroke[] }, line: string, back: boolean, alpha: number) {
  ctx.strokeStyle = line;
  ctx.lineWidth = WIRE_LINE;
  ctx.lineJoin = "round";
  for (const s of b.strokes) {
    if (s.back !== back || s.a < 0.004) continue;
    ctx.globalAlpha = s.a * alpha;
    ctx.beginPath();
    ctx.moveTo(s.pts[0], s.pts[1]);
    for (let i = 2; i < s.pts.length; i += 2) ctx.lineTo(s.pts[i], s.pts[i + 1]);
    ctx.stroke();
  }
}

/** A globe being born, over its pages: the connections' bright tips, your point of light, and the light's one pass (clipped to the globe). */
function drawBirth(ctx: CanvasRenderingContext2D, f: Frame, m: GModel) {
  const b = f.birth;
  if (!b) return;
  const ink = m.ink;
  for (let i = 0; i < b.heads.length; i += 3) {
    const a = b.heads[i + 2] * f.alpha;
    if (a < 0.01) continue;
    ctx.globalAlpha = a * 0.3;
    ctx.fillStyle = ink.light[1];
    circle(ctx, b.heads[i], b.heads[i + 1], HEAD * 2.4);
    ctx.globalAlpha = a;
    ctx.fillStyle = ink.strong;
    circle(ctx, b.heads[i], b.heads[i + 1], HEAD);
  }
  if (b.spark) {
    const { x, y, reach, a } = b.spark;
    const g = ctx.createRadialGradient(x, y, 0, x, y, reach);
    g.addColorStop(0, rgba("#FFFFFF", a));
    g.addColorStop(0.18, rgba(ink.youHalo, 0.85 * a));
    g.addColorStop(0.5, rgba(ink.youHalo, 0.25 * a));
    g.addColorStop(1, rgba(ink.youHalo, 0));
    ctx.globalAlpha = f.alpha;
    ctx.fillStyle = g;
    circle(ctx, x, y, reach);
  }
  if (b.sheen >= 0) {
    // a band of Sylo Light (blue, lilac, coral) crossing the globe from its upper left, brightest across the middle
    const R = f.R;
    const pos = -1.35 * R + b.sheen * 2.7 * R;
    const half = SHEEN_BAND * R;
    const dx = Math.cos(SHEEN_ANGLE);
    const dy = Math.sin(SHEEN_ANGLE);
    const peak = (ink.scheme === "dark" ? 0.26 : 0.2) * Math.sin(Math.PI * b.sheen) * f.alpha;
    const g = ctx.createLinearGradient(f.cx + dx * (pos - half), f.cy + dy * (pos - half), f.cx + dx * (pos + half), f.cy + dy * (pos + half));
    g.addColorStop(0, rgba(ink.light[0], 0));
    g.addColorStop(0.32, rgba(ink.light[0], peak * 0.6));
    g.addColorStop(0.5, rgba(ink.light[1], peak));
    g.addColorStop(0.68, rgba(ink.light[2], peak * 0.6));
    g.addColorStop(1, rgba(ink.light[2], 0));
    ctx.save();
    ctx.beginPath();
    ctx.arc(f.cx, f.cy, R * 1.01, 0, Math.PI * 2);
    ctx.clip();
    ctx.globalAlpha = 1;
    ctx.fillStyle = g;
    ctx.fillRect(f.cx - R * 1.02, f.cy - R * 1.02, R * 2.04, R * 2.04);
    ctx.restore();
  }
}

/** Round dots of radius `rad` at x, y pairs, as one path. */
function dotPath(ctx: CanvasRenderingContext2D, pts: readonly number[], rad: number) {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i += 2) {
    ctx.moveTo(pts[i] + rad, pts[i + 1]);
    ctx.arc(pts[i], pts[i + 1], rad, 0, Math.PI * 2);
  }
}

function drawPage(ctx: CanvasRenderingContext2D, n: NodeOut, p: GPage, m: GModel, imgs: (HTMLImageElement | null)[], alpha: number, glow: Frame["glow"]) {
  const a = n.a * alpha * Math.min(1, n.z / 0.12);
  if (a < 0.01) return;
  const ink = m.ink;
  const { x, y, r } = n;
  ctx.globalAlpha = a;
  if (p.you) {
    // you: white on your blue, in a glow of it that breathes, and a ring that leaves you on each breath
    const reach = r * (GLOW_REACH + GLOW_SWELL * glow.breath);
    const bloom = ctx.createRadialGradient(x, y, r * 0.8, x, y, reach);
    bloom.addColorStop(0, rgba(ink.youHalo, 0.34 + 0.2 * glow.breath));
    bloom.addColorStop(0.4, rgba(ink.youHalo, 0.12 + 0.08 * glow.breath));
    bloom.addColorStop(1, rgba(ink.youHalo, 0));
    ctx.fillStyle = bloom;
    circle(ctx, x, y, reach);
    if (glow.ring >= 0) {
      const out = 1 - (1 - glow.ring) * (1 - glow.ring);
      ctx.globalAlpha = a * RING_ALPHA * (1 - glow.ring) * (1 - glow.ring);
      ctx.strokeStyle = ink.youHalo;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, r + 2 + r * RING_REACH * out, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = a;
    }
    ctx.fillStyle = p.hue;
    circle(ctx, x, y, r);
    if (p.photo !== null && imgs[p.photo]) face(ctx, imgs[p.photo]!, x, y, r, 1.5);
    else mark(ctx, "person", x, y, r * 0.9, p.onSolid);
  } else if (p.photo !== null && imgs[p.photo]) {
    ctx.fillStyle = p.hue;
    circle(ctx, x, y, r);
    face(ctx, imgs[p.photo]!, x, y, r, n.strong ? Math.max(2.5, r / 8) : 1.5);
  } else if (p.photo !== null) {
    // its picture is still decoding: the ringed disc it will sit in, never a stand-in initial
    ctx.fillStyle = p.hue;
    circle(ctx, x, y, r);
    ctx.fillStyle = ink.halo;
    circle(ctx, x, y, r - 1.5);
  } else {
    ctx.fillStyle = n.strong ? p.hue : p.tint;
    circle(ctx, x, y, r);
    if (!n.strong) {
      // a hairline in the hue keeps a pale disc's edge on the space and the lines
      ctx.strokeStyle = rgba(p.hue, ink.scheme === "light" ? 0.2 : 0.25);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x, y, r - 0.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    const markInk = n.strong ? p.onSolid : p.ink;
    if (p.kind === "person") {
      ctx.fillStyle = markInk;
      ctx.font = `600 ${Math.round(r * 0.84)}px ${FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(p.initial, x, y + r * 0.04);
    } else mark(ctx, p.kind, x, y, r * 0.92, markInk);
  }
  if (n.strong) {
    // the pick: a ring of its colour round the disc
    ctx.strokeStyle = rgba(p.hue, 0.45);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, r + 3.5, 0, Math.PI * 2);
    ctx.stroke();
  }

  // its name, or (close in) its card
  const look = m.look;
  if (n.name > 0.01) {
    ctx.globalAlpha = n.name;
    const size = look.label * m.text;
    ctx.font = `${p.ring <= 1 ? look.strong : 400} ${size}px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    const ty = n.by + size * 1.02;
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = rgba(ink.halo, 0.85);
    ctx.strokeText(p.label, n.bx + n.bw / 2, ty);
    ctx.fillStyle = ink.name;
    ctx.fillText(p.label, n.bx + n.bw / 2, ty);
  }
  if (n.card > 0.01) drawCard(ctx, n, p, m);
}

function drawCard(ctx: CanvasRenderingContext2D, n: NodeOut, p: GPage, m: GModel) {
  const ink = m.ink;
  const look = m.look;
  ctx.globalAlpha = n.card;
  ctx.save();
  ctx.shadowColor = ink.scheme === "dark" ? "rgba(0,0,0,0.45)" : "rgba(17,18,23,0.12)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = ink.card;
  ctx.beginPath();
  ctx.roundRect(n.bx, n.by, n.bw, n.bh, 12);
  ctx.fill();
  ctx.restore();
  ctx.globalAlpha = n.card;
  ctx.strokeStyle = ink.cardEdge;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(n.bx + 0.5, n.by + 0.5, n.bw - 1, n.bh - 1, 12);
  ctx.stroke();
  const nameSize = look.cardName * m.text;
  const roleSize = look.cardRole * m.text;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = ink.name;
  ctx.font = `600 ${nameSize}px ${FONT}`;
  const top = n.by + CARD_PAD * 0.7;
  ctx.fillText(fit(ctx, p.label, n.bw - CARD_PAD * 2), n.x, top + nameSize * 1.05);
  ctx.fillStyle = ink.role;
  ctx.font = `400 ${roleSize}px ${FONT}`;
  ctx.fillText(fit(ctx, p.role, n.bw - CARD_PAD * 2), n.x, top + nameSize * 1.3 + roleSize * 1.15);
}

/** A string cut to fit `max` px with an ellipsis. */
function fit(ctx: CanvasRenderingContext2D, s: string, max: number): string {
  if (ctx.measureText(s).width <= max) return s;
  let t = s;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/** A kind's mark, `size` across, centred at (x, y). */
function mark(ctx: CanvasRenderingContext2D, kind: string, x: number, y: number, size: number, color: string) {
  const path = markOf(kind);
  if (!path) return;
  const s = size / 24;
  ctx.save();
  ctx.translate(x - 12 * s, y - 12 * s);
  ctx.scale(s, s);
  ctx.fillStyle = color;
  ctx.fill(path);
  ctx.restore();
}

/** The light's head runs once along the link (blue at you, lilac, coral at the page) over a faint track. */
function drawLight(ctx: CanvasRenderingContext2D, pts: readonly number[], t: number, colors: [string, string, string], alpha: number) {
  // the path's length, skipping hidden stretches
  const seg: { x1: number; y1: number; x2: number; y2: number; l0: number; l: number }[] = [];
  let L = 0;
  for (let i = 2; i < pts.length; i += 2) {
    const x1 = pts[i - 2];
    const y1 = pts[i - 1];
    const x2 = pts[i];
    const y2 = pts[i + 1];
    if (Number.isNaN(x1) || Number.isNaN(x2)) continue;
    const l = Math.hypot(x2 - x1, y2 - y1);
    seg.push({ x1, y1, x2, y2, l0: L, l });
    L += l;
  }
  if (L < 8 || seg.length === 0) return;
  const track = Math.min(1, t / 0.25) * Math.min(1, (1 - t) / 0.3);
  ctx.globalAlpha = 0.22 * track * alpha;
  ctx.strokeStyle = colors[1];
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const s of seg) {
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
  }
  ctx.stroke();
  const head = Math.min(48, L * 0.5);
  const end = t * (L + head);
  const start = end - head;
  const g = ctx.createLinearGradient(seg[0].x1, seg[0].y1, seg[seg.length - 1].x2, seg[seg.length - 1].y2);
  g.addColorStop(0, colors[0]);
  g.addColorStop(0.5, colors[1]);
  g.addColorStop(1, colors[2]);
  ctx.globalAlpha = Math.min(1, t / 0.2) * Math.min(1, (1 - t) / 0.25) * alpha;
  ctx.strokeStyle = g;
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  let pen = false;
  for (const s of seg) {
    const a = Math.max(start, s.l0);
    const b = Math.min(end, s.l0 + s.l);
    if (b <= a) {
      pen = false;
      continue;
    }
    const k1 = (a - s.l0) / s.l;
    const k2 = (b - s.l0) / s.l;
    const ax = s.x1 + (s.x2 - s.x1) * k1;
    const ay = s.y1 + (s.y2 - s.y1) * k1;
    if (!pen) ctx.moveTo(ax, ay);
    ctx.lineTo(s.x1 + (s.x2 - s.x1) * k2, s.y1 + (s.y2 - s.y1) * k2);
    pen = true;
  }
  ctx.stroke();
  ctx.lineCap = "butt";
}
