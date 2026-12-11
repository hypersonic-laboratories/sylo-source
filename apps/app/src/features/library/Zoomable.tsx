/**
 * Zoomable: a photo you can look into. Pinch to zoom about your fingers (1× to 4×), double tap to go
 * to 2.5× where you tapped (and back), drag to look around once zoomed. At 1× a drag scrolls the page
 * as ever (the pan only turns on once you've zoomed in, as Mepedia's map on the phone).
 *
 *   <Zoomable width={w} height={h} corner={14}><Image … /></Zoomable>
 *
 * - The picture never leaves its frame: zoomed, it's clipped to the frame and its edges stop at the
 *   frame's (a rubber band past them, settling back when you let go).
 * - Past 4× or under 1× it resists and settles back on `settle` when you let go.
 * - The web: a double click toggles, a trackpad pinch (ctrl + wheel) zooms about the pointer, a drag
 *   pans once zoomed.
 * - Reduce Motion: your fingers still move it 1:1 (that's your hand, not animation); a double tap and
 *   a settle-back change at once, without travel.
 * - VoiceOver: the picture is one image with its label; zoom is a look, not information.
 *
 * - `overlay` (the lightbox, Sylo RS's way of looking at a picture): one click or tap on the picture zooms about the point, and one more takes it back (a second
 *   at once is the same gesture, so a double tap stays zoomed in); one beside the picture, with it fitted whole, is a tap on the backdrop (`onBackdrop`); the
 *   wheel zooms about the pointer, up to 6×.
 *
 * Dev: `zoom` starts it zoomed to that scale about the middle (`/drive/photo-pepper?zoom=2`).
 */
import { type ComponentRef, type ReactNode, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from "react-native-gesture-handler";
import Animated, { cancelAnimation, type SharedValue, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { rubberband, spring, useReducedMotion } from "@/design";

import { type PinchState, pinchStart, pinchStep, wheelTail } from "./zoomMath";

const MIN = 1;
const MAX = 4;
const DOUBLE = 2.5;
/** The overlay's furthest, and the time in which a second tap is the first one's again. */
const OVERLAY_MAX = 6;
const SAME_TAP_MS = 320;

/** The lightbox's way of looking: see `Zoomable`. `picture` is where the picture lies in the frame once fitted whole, unknown until it has loaded. */
export type Overlay = { picture: { x: number; y: number; width: number; height: number } | undefined; onBackdrop: () => void };

export function Zoomable({
  width,
  height,
  corner,
  zoom,
  children,
  label,
  onZoomed,
  overlay,
  pinchLive,
}: {
  width: number;
  height: number;
  corner: number;
  zoom?: number;
  children: ReactNode;
  label: string;
  /** Told when the picture goes from fitting its frame to zoomed in, and back: a pager around it holds still while it is zoomed. */
  onZoomed?: (zoomed: boolean) => void;
  overlay?: Overlay;
  /**
   * A flag the owner of the pager shares with this picture: true from the pinch's first activation to its last finger lifting. The pager's own one-finger pull (down to
   * close) must not take the finger a pinch leaves behind: from fit the picture is not "zoomed" until the pinch ends, so that pull was still enabled and carried the whole
   * picture with the lone finger, then let it spring back on release (the jump after a zoom).
   */
  pinchLive?: SharedValue<boolean>;
}) {
  const max = overlay ? OVERLAY_MAX : MAX;
  const reduced = useReducedMotion();
  // dev `zoom`: it starts zoomed (a still for a shot)
  const start0 = __DEV__ && zoom && zoom > 1 ? Math.min(MAX, zoom) : 1;
  const s = useSharedValue(start0);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const grip = useSharedValue<PinchState>({ live: false, base: 1, from: { s: 1, x: 0, y: 0, fx: 0, fy: 0 } });
  const ownPinching = useSharedValue(false);
  const pinching = pinchLive ?? ownPinching;
  // React state, never a shared value: a gesture's `enabled` must be state (RNGH 3.2.1, the brief)
  const [zoomed, setZoomed] = useState(start0 > 1);
  const hw = width / 2;
  const hh = height / 2;
  useEffect(() => {
    onZoomed?.(zoomed);
  }, [zoomed, onZoomed]);

  /** How far the picture may move at scale `k`: its overhang past the frame on each side. */
  const limit = (k: number, half: number) => {
    "worklet";
    return Math.max(0, half * k - half);
  };
  const clamp = (v: number, lim: number) => {
    "worklet";
    return Math.min(lim, Math.max(-lim, v));
  };
  const soft = (v: number, lim: number, dim: number) => {
    "worklet";
    if (v > lim) return lim + rubberband(v - lim, dim);
    if (v < -lim) return -lim - rubberband(-lim - v, dim);
    return v;
  };

  /** Go to scale `k` about the frame point (px, py) from its centre, then say whether it's zoomed. */
  const goTo = (k: number, px: number, py: number) => {
    "worklet";
    const tx = clamp(px - ((px - x.get()) * k) / s.get(), limit(k, hw));
    const ty = clamp(py - ((py - y.get()) * k) / s.get(), limit(k, hh));
    if (reduced) {
      s.set(k);
      x.set(tx);
      y.set(ty);
    } else {
      s.set(withSpring(k, spring("settle")));
      x.set(withSpring(tx, spring("settle")));
      y.set(withSpring(ty, spring("settle")));
    }
    scheduleOnRN(setZoomed, k > 1.01);
  };

  /** Let go: back inside the range and the frame. */
  const settle = () => {
    "worklet";
    const k = Math.min(max, Math.max(MIN, s.get()));
    const tx = clamp(x.get(), limit(k, hw));
    const ty = clamp(y.get(), limit(k, hh));
    if (reduced) {
      s.set(k);
      x.set(tx);
      y.set(ty);
    } else {
      s.set(withSpring(k, spring("settle")));
      x.set(withSpring(tx, spring("settle")));
      y.set(withSpring(ty, spring("settle")));
    }
    scheduleOnRN(setZoomed, k > 1.01);
  };

  const pinch = usePinchGesture({
    onActivate: (e) => {
      "worklet";
      cancelAnimation(s);
      cancelAnimation(x);
      cancelAnimation(y);
      pinching.set(true);
      grip.set(pinchStart({ s: s.get(), x: x.get(), y: y.get() }, e.focalX, e.focalY, hw, hh));
    },
    onUpdate: (e) => {
      "worklet";
      const step = pinchStep(
        grip.get(),
        { s: s.get(), x: x.get(), y: y.get() },
        { scale: e.scale, focalX: e.focalX, focalY: e.focalY, pointers: e.numberOfPointers },
        hw,
        hh,
      );
      grip.set(step.st);
      // under two fingers the picture stays where it is (see pinchStep): the one left is not the pinch's centre
      if (!step.view) return;
      // past either end it resists (a rubber band in scale), so the hand always feels the limit
      const raw = step.view.s;
      const k = raw > max ? max + rubberband(raw - max, max) : raw < MIN ? MIN - rubberband(MIN - raw, MIN) : raw;
      const f = grip.get().from;
      // the point first under your fingers stays under them, wherever they go
      const px = e.focalX - hw;
      const py = e.focalY - hh;
      s.set(k);
      x.set(soft(px - ((f.fx - f.x) * k) / f.s, limit(k, hw), width));
      y.set(soft(py - ((f.fy - f.y) * k) / f.s, limit(k, hh), height));
    },
    onDeactivate: () => {
      "worklet";
      settle();
    },
    onFinalize: () => {
      "worklet";
      pinching.set(false);
    },
  });

  const start = useSharedValue({ x: 0, y: 0 });
  const pan = usePanGesture({
    enabled: zoomed,
    maxPointers: 1,
    onActivate: () => {
      "worklet";
      cancelAnimation(x);
      cancelAnimation(y);
      start.set({ x: x.get(), y: y.get() });
    },
    onUpdate: (e) => {
      "worklet";
      if (pinching.get()) return;
      const k = s.get();
      x.set(soft(start.get().x + e.translationX, limit(k, hw), width));
      y.set(soft(start.get().y + e.translationY, limit(k, hh), height));
    },
    onDeactivate: () => {
      "worklet";
      if (!pinching.get()) settle();
    },
  });

  const doubleTap = useTapGesture({
    enabled: !overlay,
    numberOfTaps: 2,
    onActivate: (e) => {
      "worklet";
      if (s.get() > 1.01) goTo(1, 0, 0);
      else goTo(DOUBLE, e.x - hw, e.y - hh);
    },
  });

  // the overlay: one tap, told by where it fell. Beside the picture (and not zoomed) it is the backdrop's; on it, it zooms in or back out
  const lastTap = useSharedValue(0);
  const tap = useTapGesture({
    enabled: !!overlay,
    numberOfTaps: 1,
    // a drag that ends where it ends is no tap: it neither takes the picture back to fit nor closes the viewer over the backdrop
    maxDistance: 10,
    onActivate: (e) => {
      "worklet";
      const lying = overlay?.picture;
      // the picture's own size is not known until it has loaded: nothing to tell a tap by yet
      if (!overlay || !lying) return;
      const zoomedIn = s.get() > 1.01;
      const on = e.x >= lying.x && e.x <= lying.x + lying.width && e.y >= lying.y && e.y <= lying.y + lying.height;
      if (!zoomedIn && !on) {
        scheduleOnRN(overlay.onBackdrop);
        return;
      }
      const now = Date.now();
      if (now - lastTap.get() < SAME_TAP_MS) return;
      lastTap.set(now);
      if (zoomedIn) goTo(1, 0, 0);
      else goTo(DOUBLE, e.x - hw, e.y - hh);
    },
  });

  const gesture = useSimultaneousGestures(pinch, pan, doubleTap, tap);

  // the web: a trackpad pinch arrives as ctrl + wheel; zoom about the pointer
  const node = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const el = node.current as unknown as HTMLElement | null;
    if (!el) return;
    let quietUntil = 0;
    const onWheel = (e: WheelEvent) => {
      // the overlay has nothing to scroll: its wheel zooms, a trackpad's pinch (ctrl) as well
      if (!e.ctrlKey && !(overlay && Math.abs(e.deltaY) >= 4)) return;
      e.preventDefault();
      // a trackpad pinch is followed by plain wheel events (the fingers lifting, then momentum): not a wheel turned on purpose, so they neither zoom nor move the picture
      const quiet = wheelTail(quietUntil, e.timeStamp, e.ctrlKey);
      quietUntil = quiet.until;
      if (quiet.swallow) return;
      const r = el.getBoundingClientRect();
      // the overlay steps by a fixed 12% a turn, as Sylo RS's does; elsewhere it follows the wheel's own distance
      const k = Math.min(max, Math.max(MIN, s.get() * (overlay ? (e.deltaY < 0 ? 1.12 : 1 / 1.12) : Math.exp(-e.deltaY / 100))));
      const px = e.clientX - r.left - hw;
      const py = e.clientY - r.top - hh;
      x.set(clamp(px - ((px - x.get()) * k) / s.get(), limit(k, hw)));
      y.set(clamp(py - ((py - y.get()) * k) / s.get(), limit(k, hh)));
      s.set(k);
      setZoomed(k > 1.01);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hw, hh, max, overlay !== undefined]);

  // the overlay sits in a pager of pictures: while it fits, a sideways swipe is the pager's, and a touch screen on the web gives it only what the element lets
  // go of. Said here and not through the detector: each handler on it writes the style as it is enabled or not (the pan, as it is zoomed), and the last write
  // wins, so the detector's own `touchAction` is `auto` again once the picture is back to fit
  const lets = overlay !== undefined;
  useEffect(() => {
    if (Platform.OS !== "web" || !lets) return;
    const el = node.current as unknown as HTMLElement | null;
    if (el) el.style.touchAction = zoomed ? "none" : "pan-x";
  }, [zoomed, lets]);

  const picture = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }, { translateY: y.get() }, { scale: s.get() }] }));

  return (
    <GestureDetector gesture={gesture}>
      <View
        ref={node}
        style={[styles.frame, { width, height, borderRadius: corner }]}
        accessible
        accessibilityRole="image"
        accessibilityLabel={label}
        {...(Platform.OS === "web" ? ({ dataSet: { zoomed: zoomed ? "1" : "0" } } as object) : null)}
      >
        <Animated.View style={[{ width, height }, picture]}>{children}</Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  frame: { overflow: "hidden", borderCurve: "continuous" },
});
