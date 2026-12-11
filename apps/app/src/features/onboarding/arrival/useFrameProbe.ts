/**
 * Dev-only UI-thread frame probe for the Arrival script (`?perf=1`): records every frame gap over
 * 25 ms while the clock runs and logs them to the Metro console when it stops. The Simulator is not
 * a performance environment; this only tells us whether a stall is ours or the host's.
 */
import { useEffect } from "react";
import { type SharedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

function report(lines: string) {
  console.log(`[arrival perf] ${lines}`);
}

export function useFrameProbe(enabled: boolean, clock: SharedValue<number>, end: number) {
  const last = useSharedValue(-1);
  const log = useSharedValue("");
  const frames = useSharedValue(0);
  const done = useSharedValue(false);
  const cb = useFrameCallback((info) => {
    "worklet";
    if (done.get()) return;
    const t = clock.get();
    if (t <= 0) return;
    const now = info.timestamp;
    if (last.get() >= 0) {
      const gap = now - last.get();
      frames.set(frames.get() + 1);
      if (gap > 25) log.set(`${log.get()} [t=${Math.round(t)} gap=${Math.round(gap)}ms]`);
    }
    last.set(now);
    if (t >= end) {
      done.set(true);
      scheduleOnRN(report, `${frames.get()} frames; hitches:${log.get() || " none"}`);
    }
  }, false);
  useEffect(() => {
    cb.setActive(enabled);
  }, [cb, enabled]);
}
