/**
 * PodPulse (phone): the pod's state as a 5×5 dot glyph, the one always-on spell. It sits beside words that say the same state (never motion alone), so it's hidden
 * from VoiceOver. The states, their maths and the web's twin are in ./pod-pulse.ts and ./PodPulse.web.tsx.
 *
 *   <PodPulse />                         // reads the presence store (PodState + offline)
 *   <PodPulse size={44} state="sealed" /> // explicit (the Pod page, the lab)
 *
 * Drawn as ONE Skia picture per tick: a single derived value records the 25 circles and one canvas shows them. (It was 25 Animated.Views, each with its own style
 * mapper reading one shared array: on a phone every tick was 25 native view updates, and the Settings page, which carries one, drew at a steady 42 fps with its
 * UI thread at 78%.) The look is unchanged: the same dot positions and opacities.
 *
 * What runs, by state (./pod-pulse.ts `keeping`):
 * - awake, working, unsealing: a frame clock (the breathe draws 10 times a second, the rest ~30; ./pod-pulse.ts `tickHz`), through the living-motion gate (Reduce Motion chosen in the app, background, screen out of focus) and `moving`.
 * - sealing: the same clock for under a second (the iris closes, the dots ease the last of the way) and then it rests on the sealed frame.
 * - sealed: NO clock. The sealed glyph is a still frame, and the heartbeat is a 600 ms animation a timer starts every 4 s.
 * - offline, unreachable: nothing runs after the 200 ms crossfade to the frame.
 * Changes crossfade: every dot eases toward its target at 0.16 a frame at 60 Hz (frame-rate free). Still frames (Reduce Motion, `moving={false}`) crossfade in 200 ms.
 *
 * Composition: View(size, hidden from a11y) > Canvas > Picture(25 circles)
 */
import { Canvas, Picture, Skia, type SkPicture } from "@shopify/react-native-skia";
import { useCallback, useEffect, useRef } from "react";
import { View } from "react-native";
import { cancelAnimation, Easing, ReduceMotion, useDerivedValue, useFrameCallback, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { useLivingMotion, useTheme } from "@/design";

import {
  BEAT_EVERY,
  BEAT_MS,
  beatLift,
  CENTRE,
  CODE,
  keeping,
  N,
  type PodPulseProps,
  SEALING_REST,
  STILL_FADE,
  stillFrame,
  targets,
  tickHz,
  usePodPulseState,
} from "./pod-pulse";

export type { PodPulseProps, PodPulseState } from "./pod-pulse";
export { usePodPulseState } from "./pod-pulse";

const asColor = (c: unknown, fallback: string) => (typeof c === "string" ? c : fallback);

export function PodPulse({ size = 15, state: stateProp, moving = true, color }: PodPulseProps) {
  const { colors } = useTheme();
  const fromStore = usePodPulseState();
  const state = stateProp ?? fromStore;
  const code = CODE[state];
  const kind = keeping(code, size);
  const gate = useLivingMotion(moving);
  const loops = gate && kind === "loop";
  const beats = gate && kind === "beat";

  // what each dot shows: from → to by p (p = 1 while the clock runs; 0 → 1 for a still crossfade)
  const from = useSharedValue<number[]>(Array.from({ length: N * N }, () => 0.62));
  const to = useSharedValue<number[]>(Array.from({ length: N * N }, () => 0.62));
  const p = useSharedValue(1);
  const codeSV = useSharedValue(code);
  const t = useSharedValue(0);
  const since = useSharedValue(0);
  const acc = useSharedValue(0);
  const beat = useSharedValue(0);
  const codeNow = useRef(code);
  codeNow.current = code;

  useEffect(() => {
    codeSV.set(code);
    since.set(0);
    if (loops) return;
    // a still frame (Reduce Motion, `moving={false}`, sealed, offline, unreachable): crossfaded in 200 ms
    const f = from.get();
    const tt = to.get();
    const k = p.get();
    from.set(f.map((v, i) => v + (tt[i] - v) * k));
    to.set(stillFrame(code));
    p.set(0);
    p.set(withTiming(1, { duration: STILL_FADE, reduceMotion: ReduceMotion.Never }));
  }, [code, loops, codeSV, since, from, to, p]);

  // JS thread: the clock stops itself once a closing iris is done (only if the glyph is still closing; a state that changed meanwhile decides for itself below)
  const sleeper = useRef<() => void>(() => {});
  const rest = useCallback(() => sleeper.current(), []);
  const frame = useFrameCallback((info) => {
    "worklet";
    const dt = Math.min(0.1, (info.timeSincePreviousFrame ?? 16) / 1000);
    // as often as the state's motion needs (./pod-pulse.ts `tickHz`): the breathe 10 a second, the orbiters and irises ~30 (every other frame at 60 Hz)
    acc.set(acc.get() + dt);
    if (acc.get() < 1 / tickHz(codeSV.get())) return;
    const step = acc.get();
    acc.set(0);
    // the phase only advances while running, so a paused glyph resumes where it stopped
    t.set(t.get() + step);
    since.set(since.get() + step);
    let c = codeSV.get();
    // sealing settles into sealed, unsealing into the breathe, once their iris has run
    if (c === 2 && since.get() > 0.6) c = 3;
    if (c === 4 && since.get() > 0.45) c = 0;
    const out: number[] = new Array(N * N);
    // sealed is a still frame here (t = 1 is past the beat); its heartbeat is the timer's
    targets(c, c === 3 ? 1 : t.get(), since.get(), out);
    // start from what's on screen (a still crossfade may be mid-way)
    const f = from.get();
    const tt = to.get();
    const k0 = p.get();
    // 0.16 a frame at 60 Hz, whatever the real frame rate
    const k = 1 - Math.pow(1 - 0.16, step * 60);
    for (let i = 0; i < N * N; i++) {
      const shown = f[i] + (tt[i] - f[i]) * k0;
      out[i] = shown + (out[i] - shown) * k;
    }
    from.set(out);
    to.set(out);
    p.set(1);
    // the iris has closed and the dots have eased onto the sealed frame: nothing is left to draw, so the clock rests (sealed is a still frame with a timer heartbeat)
    if (codeSV.get() === 2 && since.get() > SEALING_REST) scheduleOnRN(rest);
  }, false);

  sleeper.current = () => {
    if (codeNow.current === CODE.sealing) frame.setActive(false);
  };
  // why an effect: useFrameCallback reads its autostart once (README gotcha 1); the gate must toggle it live
  useEffect(() => {
    frame.setActive(loops);
  }, [loops, code, frame]);

  // sealed: the heartbeat is a 600 ms animation started by a timer, not a clock that ticks the other 3.4 s
  useEffect(() => {
    if (!beats) return;
    const go = () => {
      beat.set(0);
      beat.set(withTiming(1, { duration: BEAT_MS, easing: Easing.linear, reduceMotion: ReduceMotion.Never }));
    };
    const first = setTimeout(go, STILL_FADE);
    const every = setInterval(go, BEAT_EVERY);
    return () => {
      clearTimeout(first);
      clearInterval(every);
      cancelAnimation(beat);
      beat.set(0);
    };
  }, [beats, beat]);

  const dot = size / (N + (N - 1) * 0.55);
  const gap = dot * 0.55;
  const ink = asColor(color ?? colors.text.primary, "#000000");
  const danger = asColor(colors.status.dangerSolid, "#D92D20");
  const red = code === CODE.unreachable;

  const picture = useDerivedValue<SkPicture>(() => {
    "worklet";
    const f = from.get();
    const tt = to.get();
    const k = p.get();
    const lift = beatLift(beat.get());
    const rec = Skia.PictureRecorder();
    const canvas = rec.beginRecording(Skia.XYWHRect(0, 0, size, size));
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    const inkC = Skia.Color(ink);
    const redC = Skia.Color(danger);
    for (let i = 0; i < N * N; i++) {
      let a = f[i] + (tt[i] - f[i]) * k;
      if (i === CENTRE) a += lift;
      paint.setColor(red && i === CENTRE ? redC : inkC);
      paint.setAlphaf(Math.max(0, Math.min(1, a)));
      canvas.drawCircle((i % N) * (dot + gap) + dot / 2, Math.floor(i / N) * (dot + gap) + dot / 2, dot / 2, paint);
    }
    return rec.finishRecordingAsPicture();
  });

  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden pointerEvents="none">
      <Canvas style={{ width: size, height: size }}>
        <Picture picture={picture} />
      </Canvas>
    </View>
  );
}
