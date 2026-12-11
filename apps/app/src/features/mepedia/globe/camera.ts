/**
 * The globe's camera: how far it has turned (yaw about its poles, pitch toward you) and how close you
 * are (zoom), as shared values the gestures drive on the UI thread and the canvas reads every frame.
 * Nothing here re-renders React while the globe turns.
 *
 *   const camera = useGlobeCamera(reduced)
 *   camera.turnTo(page)      // bring a page front and centre (a tap, a pick from the panel)
 *   camera.rest()            // back to the resting view: you at the front, the whole globe in view
 *   camera.zoomBy(1.5)       // a button or a key, about the globe's centre
 *   camera.turnBy(0.3, 0)    // the arrow keys
 *   useCameraMoved(camera)   // React state: off the resting view (for the control that shows only then)
 *
 * Motion: a turn to a page travels on the `inOut` curve, longer for a longer way round (Google
 * Earth's fly-to: it starts gently and lands gently); zooms by button settle on `settle`; a throw
 * coasts with the hand's speed and slows on friction (releaseSpin). Reduce Motion: the camera still
 * follows your hand 1:1, but nothing coasts and a turn to a page cuts (the brief's call: no travel).
 */
import { useRef, useState } from "react";
import { cancelAnimation, type SharedValue, useAnimatedReaction, useSharedValue, withDecay, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { calmRelease, spring, tween } from "@/design";

import { frontOf, grabAt, PITCH_MAX, type V3, wrap } from "./sphere";

/** The whole globe in view; you can't back away past it (it resists, then settles back). */
export const ZOOM_MIN = 1;
/** As close as it comes: about a third of the globe across the stage. */
export const ZOOM_MAX = 3;
/** A button's or a key's zoom step. */
export const ZOOM_STEP = 1.4;
/** A coast's friction: its speed falls by this factor every ms (iOS scroll's own is 0.998). */
const FRICTION = 0.9975;
/** The fastest a throw spins it (rad/s): a hard flick still reads as a spin, not a blur. */
const SPIN_MAX = 9;
/** ms within which another key or button press adds to the last one's aim. */
const RUN = 450;

/** The first moment's turn (rad) and length (ms: the rare tier's 900 ms choreography). */
const ARRIVE_TURN = 1.15;
export const ARRIVE = 900;

/** The stage, as the camera reads it: its size, the globe's centre in it and its radius at zoom 1. */
export type GlobeFrame = { w: number; h: number; cx: number; cy: number; r0: number };

export type GlobeCamera = {
  yaw: SharedValue<number>;
  pitch: SharedValue<number>;
  zoom: SharedValue<number>;
  frame: SharedValue<GlobeFrame>;
  /** True once the globe is off its resting view (turned, tilted or zoomed), never while it's arriving. */
  moved: SharedValue<boolean>;
  /** True while the first moment plays (the globe arriving). */
  arriving: SharedValue<boolean>;
  reduced: boolean;
  /** `lift`: pt above the globe's centre to bring it to (the middle of what a card leaves in view). */
  turnTo: (v: V3, lift?: number) => void;
  /** The same, at once: a page already in the URL when Mepedia opens (nothing moves as a tab appears). */
  face: (v: V3) => void;
  /** The first moment: the globe arrives, turning in from the left and settling at rest (REVEAL ms). */
  arrive: () => void;
  rest: () => void;
  zoomBy: (factor: number) => void;
  zoomTo: (zoom: number) => void;
  turnBy: (dyaw: number, dpitch: number) => void;
  /** Stops whatever the camera is doing (a hand caught it). */
  stop: () => void;
};

export function clampZoom(z: number): number {
  "worklet";
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
}

/** A raw zoom resisting past either end, in log space (a pinch past the limit). */
export function rubberZoom(raw: number): number {
  "worklet";
  const z = Math.log(Math.max(raw, 0.01));
  const lo = Math.log(ZOOM_MIN);
  const hi = Math.log(ZOOM_MAX);
  const band = (o: number) => (o * 0.55) / (1 + 0.55 * o * 2);
  if (z < lo) return Math.exp(lo - band(lo - z));
  if (z > hi) return Math.exp(hi + band(z - hi));
  return raw;
}

/** How long a turn to a page takes (ms): longer for a longer way round. */
function travel(angle: number): number {
  return 420 + 300 * Math.min(1, angle / Math.PI);
}

export function useGlobeCamera(reduced: boolean): GlobeCamera {
  const yaw = useSharedValue(0);
  const pitch = useSharedValue(0);
  const zoom = useSharedValue(1);
  const frame = useSharedValue<GlobeFrame>({ w: 0, h: 0, cx: 0, cy: 0, r0: 0 });
  const moved = useSharedValue(false);
  const arriving = useSharedValue(false);
  // where the last key or button sent it, so a quick run of presses adds whole steps (not steps from
  // wherever the motion had got to)
  const aim = useRef({ yaw: 0, pitch: 0, zoom: 1, at: 0 });
  const recent = () => Date.now() - aim.current.at < RUN;

  useAnimatedReaction(
    () => !arriving.get() && (Math.abs(wrap(yaw.get())) > 0.004 || Math.abs(pitch.get()) > 0.004 || Math.abs(zoom.get() - 1) > 0.004),
    (off, before) => {
      if (off !== before) moved.set(off);
    },
  );

  const stop = () => {
    cancelAnimation(yaw);
    cancelAnimation(pitch);
    cancelAnimation(zoom);
    arriving.set(false);
  };

  /** Travel to (y, p, z): one curve for all three, so the globe turns and comes close as one move. */
  const go = (y: number, p: number, z: number) => {
    stop();
    if (reduced) {
      yaw.set(y);
      pitch.set(p);
      zoom.set(z);
      return;
    }
    const ms = travel(Math.hypot(y - yaw.get(), p - pitch.get()));
    yaw.set(withTiming(y, tween(ms, "inOut")));
    pitch.set(withTiming(p, tween(ms, "inOut")));
    zoom.set(withTiming(z, tween(ms, "inOut")));
  };

  return {
    yaw,
    pitch,
    zoom,
    frame,
    moved,
    arriving,
    reduced,
    stop,
    turnTo: (v, lift = 0) => {
      const R = frame.get().r0 * zoom.get();
      const k = R > 0 ? Math.min(0.6, lift / R) : 0;
      // the point lands at (0, −k) on the face: a little above the centre when a card covers the foot
      const to = k > 0 ? grabAt(v.x, v.y, v.z, 0, -k, Math.sqrt(1 - k * k), yaw.get()) : frontOf(v.x, v.y, v.z, yaw.get());
      go(to.yaw, Math.max(-PITCH_MAX, Math.min(PITCH_MAX, to.pitch)), zoom.get());
    },
    face: (v) => {
      stop();
      const to = frontOf(v.x, v.y, v.z, yaw.get());
      yaw.set(to.yaw);
      pitch.set(to.pitch);
    },
    arrive: () => {
      stop();
      if (reduced) return;
      // from a little further off, turned a third of the way round and tipped toward you, on the
      // brand's long-tailed curve: the globe arrives and settles where you are
      arriving.set(true);
      yaw.set(-ARRIVE_TURN);
      pitch.set(0.28);
      zoom.set(0.8);
      yaw.set(
        withTiming(0, tween(ARRIVE, "sylo"), () => {
          "worklet";
          arriving.set(false);
        }),
      );
      pitch.set(withTiming(0, tween(ARRIVE, "sylo")));
      zoom.set(withTiming(1, tween(ARRIVE, "sylo")));
    },
    rest: () => go(yaw.get() + wrap(-yaw.get()), 0, 1),
    zoomTo: (z) => {
      cancelAnimation(zoom);
      const to = clampZoom(z);
      aim.current = { ...aim.current, zoom: to, at: Date.now() };
      zoom.set(reduced ? to : withSpring(to, spring("settle")));
    },
    zoomBy: (factor) => {
      const from = recent() ? aim.current.zoom : zoom.get();
      cancelAnimation(zoom);
      const to = clampZoom(from * factor);
      aim.current = { yaw: recent() ? aim.current.yaw : yaw.get(), pitch: recent() ? aim.current.pitch : pitch.get(), zoom: to, at: Date.now() };
      zoom.set(reduced ? to : withSpring(to, spring("settle")));
    },
    turnBy: (dyaw, dpitch) => {
      const run = recent();
      const y = (run ? aim.current.yaw : yaw.get()) + dyaw;
      const p = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, (run ? aim.current.pitch : pitch.get()) + dpitch));
      cancelAnimation(yaw);
      cancelAnimation(pitch);
      aim.current = { yaw: y, pitch: p, zoom: run ? aim.current.zoom : zoom.get(), at: Date.now() };
      yaw.set(reduced ? y : withSpring(y, spring("settle")));
      pitch.set(reduced ? p : withSpring(p, spring("settle")));
    },
  };
}

/**
 * The globe let go: it coasts at the hand's angular speed and slows on friction; a tilt past the
 * limit springs back to it. Reduce Motion: no coast, a calm settle into range. A worklet.
 */
export function releaseSpin(yaw: SharedValue<number>, pitch: SharedValue<number>, vyaw: number, vpitch: number, reduced: boolean) {
  "worklet";
  const p = pitch.get();
  const inside = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, p));
  if (reduced) {
    if (inside !== p) pitch.set(withTiming(inside, calmRelease));
    return;
  }
  const vy = Math.max(-SPIN_MAX, Math.min(SPIN_MAX, vyaw));
  const vp = Math.max(-SPIN_MAX, Math.min(SPIN_MAX, vpitch));
  if (Math.abs(vy) > 0.05) yaw.set(withDecay({ velocity: vy, deceleration: FRICTION }));
  if (inside !== p) pitch.set(withSpring(inside, spring("release", { velocity: vp })));
  else if (Math.abs(vp) > 0.05)
    pitch.set(withDecay({ velocity: vp, deceleration: FRICTION, clamp: [-PITCH_MAX, PITCH_MAX], rubberBandEffect: true, rubberBandFactor: 0.6 }));
}

/** A pinch let go: back inside the zoom range. A worklet. */
export function releaseZoom(zoom: SharedValue<number>, reduced: boolean) {
  "worklet";
  const z = zoom.get();
  const to = clampZoom(z);
  if (to === z) return;
  zoom.set(reduced ? withTiming(to, calmRelease) : withSpring(to, spring("settle")));
}

/** Whether the globe is off its resting view, as React state: for the control that shows only then. */
export function useCameraMoved(camera: Pick<GlobeCamera, "moved">): boolean {
  const [off, setOff] = useState(false);
  useAnimatedReaction(
    () => camera.moved.get(),
    (now, before) => {
      if (now !== before) scheduleOnRN(setOff, now);
    },
  );
  return off;
}
