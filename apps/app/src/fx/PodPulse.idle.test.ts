/**
 * PodPulse (phone) draws one Skia picture and runs a frame clock only for the states that move (PodPulse.native.tsx, pod-pulse.ts `keeping`). It used to be 25
 * Animated.Views with a style mapper each, ticking at 30 fps in every state, sealed included: on Settings, which carries one, that was a steady 42 fps and a
 * UI thread at 78%.
 *
 * The component runs here with Reanimated and Skia stood in by recorders; the frame worklet is a plain function, so it runs as it does on the UI thread.
 */
import { createElement } from "react";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../test-support/file-path";
import { BEAT_EVERY, BEAT_MS, BREATHE_FROM, beatLift, CODE, keeping, N, SEALING_REST, STILL_FADE, stillFrame, targets, tickHz } from "./pod-pulse";
import { hookRoot } from "./test-hook-root";

type Frame = { cb: (info: { timeSincePreviousFrame: number | null }) => void; autostart: boolean; setActive: ReturnType<typeof vi.fn> };
const rec = vi.hoisted(() => ({ frames: [] as unknown[], timings: [] as unknown[][], living: true, pod: "awake" as string, offline: false }));

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  return { View: (p: object) => h("view", p) };
});
vi.mock("@shopify/react-native-skia", async () => {
  const { createElement: h } = await import("react");
  return { Canvas: (p: object) => h("canvas", p), Picture: (p: object) => h("picture", p), Skia: {} };
});
vi.mock("react-native-worklets", () => ({ scheduleOnRN: (fn: (...a: unknown[]) => void, ...a: unknown[]) => fn(...a) }));
vi.mock("react-native-reanimated", async () => {
  const { useRef } = await import("react");
  return {
    Easing: { linear: "linear" },
    ReduceMotion: { Never: "never" },
    cancelAnimation: () => undefined,
    useSharedValue: <T>(init: T) => {
      const r = useRef<{ v: T; get: () => T; set: (x: T) => void } | null>(null);
      if (!r.current) {
        const o = { v: init, get: () => o.v, set: (x: T) => void (o.v = x) };
        r.current = o;
      }
      return r.current;
    },
    // the picture is only read by Skia; the recorder is not stood in, so it is never run
    useDerivedValue: () => ({ get: () => null }),
    withTiming: (...a: unknown[]) => {
      rec.timings.push(a);
      return a[0];
    },
    useFrameCallback: (cb: Frame["cb"], autostart = true) => {
      const r = useRef<Frame | null>(null);
      if (!r.current) {
        r.current = { cb, autostart, setActive: vi.fn() };
        rec.frames.push(r.current);
      }
      r.current.cb = cb;
      return r.current;
    },
  };
});
vi.mock("@/design", () => ({
  useLivingMotion: (moving = true) => moving && rec.living,
  useTheme: () => ({ colors: { text: { primary: "#000000" }, status: { dangerSolid: "#ff0000" } } }),
}));
vi.mock("@/presence", () => ({
  usePresence: (sel: (s: unknown) => unknown) => sel({ snapshot: { podState: rec.pod, isOffline: rec.offline } }),
}));

// the ticks that draw are counted where each one asks the maths for its frame
const ticks = vi.hoisted(() => ({ n: 0 }));
vi.mock("./pod-pulse", async (actual) => {
  const real = await actual<typeof import("./pod-pulse")>();
  return {
    ...real,
    targets: (...a: Parameters<typeof real.targets>) => {
      ticks.n += 1;
      real.targets(...a);
    },
  };
});

const { PodPulse } = await import("./PodPulse.native");

const mount = (props: object = {}) => {
  const root = hookRoot();
  root.render(createElement(PodPulse, props));
  return root;
};
const frame = () => rec.frames[rec.frames.length - 1] as Frame;
const activations = (f: Frame) => f.setActive.mock.calls.map((c) => c[0]);

beforeEach(() => {
  rec.frames = [];
  rec.timings = [];
  rec.living = true;
  rec.pod = "awake";
  rec.offline = false;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("which states keep a frame clock", () => {
  it("only the ones that move", () => {
    expect(keeping(CODE.awake)).toBe("loop");
    expect(keeping(CODE.working)).toBe("loop");
    expect(keeping(CODE.sealing)).toBe("loop");
    expect(keeping(CODE.unsealing)).toBe("loop");
    expect(keeping(CODE.sealed)).toBe("beat");
    expect(keeping(CODE.offline)).toBe("still");
    expect(keeping(CODE.unreachable)).toBe("still");
  });
  it("draws each state no faster than its motion needs: the breathe's step at its rate is too small to see", () => {
    const hz = tickHz(CODE.awake);
    expect(hz).toBeLessThanOrEqual(10);
    const a: number[] = new Array(N * N);
    const b: number[] = new Array(N * N);
    let step = 0;
    for (let t = 0; t < 20; t += 1 / hz) {
      targets(CODE.awake, t, 1, a);
      targets(CODE.awake, t + 1 / hz, 1, b);
      for (let i = 0; i < N * N; i++) step = Math.max(step, Math.abs(a[i] - b[i]));
    }
    // under 1/64 of a dot's light a tick (4 of 255 levels), before the easing halves it again
    expect(step).toBeLessThan(1 / 64);
    expect(tickHz(CODE.working)).toBeGreaterThanOrEqual(30);
    expect(tickHz(CODE.sealing)).toBeGreaterThanOrEqual(30);
    expect(tickHz(CODE.unsealing)).toBeGreaterThanOrEqual(30);
  });

  it("the heartbeat a timer starts is the half sine the clock used to draw", () => {
    expect(beatLift(0)).toBe(0);
    expect(beatLift(1)).toBe(0);
    expect(beatLift(0.5)).toBeCloseTo(0.62, 5);
    // sealed rests with the centre dim, and the beat adds its light on top
    expect(stillFrame(CODE.sealed)[12]).toBeCloseTo(0.16, 5);
  });
});

describe("PodPulse's frame clock", () => {
  it("draws the breathe 10 times a second, not 30: each draw recomposites the window it sits in", () => {
    const root = mount({ size: BREATHE_FROM });
    ticks.n = 0;
    // two seconds at 60 Hz
    for (let i = 0; i < 120; i++) frame().cb({ timeSincePreviousFrame: 1000 / 60 });
    expect(ticks.n).toBeGreaterThanOrEqual(15);
    expect(ticks.n).toBeLessThanOrEqual(21);
    root.unmount();
  });

  it("keeps the orbiters at ~30 a second", () => {
    rec.pod = "working";
    const root = mount();
    ticks.n = 0;
    for (let i = 0; i < 120; i++) frame().cb({ timeSincePreviousFrame: 1000 / 60 });
    expect(ticks.n).toBeGreaterThanOrEqual(55);
    root.unmount();
  });

  it("is created asleep (the gate wakes it, not the mount)", () => {
    const root = mount();
    expect(frame().autostart).toBe(false);
    root.unmount();
  });

  it("runs for the breathe (in a glyph big enough to show it) and the orbiters", () => {
    for (const pod of ["awake", "working", "unsealing"]) {
      rec.frames = [];
      rec.pod = pod;
      const root = mount({ size: BREATHE_FROM });
      expect(activations(frame()).at(-1)).toBe(true);
      root.unmount();
    }
  });

  it("never runs for the awake breathe in a row-sized glyph: Settings' Pod row drew 10 frames a second at rest, off screen too", () => {
    for (const size of [12, 14, 16, BREATHE_FROM - 1]) {
      rec.frames = [];
      const root = mount({ size });
      expect(activations(frame())).not.toContain(true);
      root.unmount();
    }
    // the default size is a row's, and the glyph still shows its states: the orbiters run small
    rec.frames = [];
    rec.pod = "working";
    const root = mount({ size: 12 });
    expect(activations(frame()).at(-1)).toBe(true);
    root.unmount();
  });

  it("never runs for sealed: no active frame callback, only the timer", () => {
    rec.pod = "sealed";
    const root = mount();
    expect(activations(frame())).not.toContain(true);
    root.unmount();
  });

  it("never runs for offline or unreachable", () => {
    rec.offline = true;
    let root = mount();
    expect(activations(frame())).not.toContain(true);
    root.unmount();
    rec.frames = [];
    rec.offline = false;
    rec.pod = "unreachable";
    root = mount();
    expect(activations(frame())).not.toContain(true);
    root.unmount();
  });

  it("does not run while the gate is closed (Reduce Motion in the app, background, out of focus) or when told not to move", () => {
    rec.living = false;
    let root = mount();
    expect(activations(frame())).not.toContain(true);
    root.unmount();
    rec.frames = [];
    rec.living = true;
    root = mount({ moving: false });
    expect(activations(frame())).not.toContain(true);
    root.unmount();
  });

  it("a closing iris runs under a second and then puts the clock to sleep", () => {
    rec.pod = "sealing";
    const root = mount();
    expect(activations(frame())).toEqual([true]);
    // 0.1 s frames: the clock is still needed until the iris has closed and the dots have eased onto the sealed frame
    for (let i = 0; i < Math.floor(SEALING_REST * 10); i++) frame().cb({ timeSincePreviousFrame: 100 });
    expect(activations(frame())).toEqual([true]);
    frame().cb({ timeSincePreviousFrame: 100 });
    expect(activations(frame())).toEqual([true, false]);
    root.unmount();
  });
});

describe("sealed's heartbeat", () => {
  it("is a 600 ms animation a timer starts every 4 s, and nothing in between", () => {
    rec.pod = "sealed";
    const root = mount();
    const beats = () => rec.timings.filter((t) => (t[1] as { duration: number }).duration === BEAT_MS).length;
    expect(beats()).toBe(0);
    vi.advanceTimersByTime(STILL_FADE);
    expect(beats()).toBe(1);
    vi.advanceTimersByTime(BEAT_EVERY - STILL_FADE - 1);
    expect(beats()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(beats()).toBe(2);
    root.unmount();
    vi.advanceTimersByTime(BEAT_EVERY * 3);
    expect(beats()).toBe(2);
  });

  it("does not start for another state", () => {
    const root = mount();
    vi.advanceTimersByTime(BEAT_EVERY * 2);
    expect(rec.timings.filter((t) => (t[1] as { duration: number }).duration === BEAT_MS)).toHaveLength(0);
    root.unmount();
  });
});

describe("how the phone draws it", () => {
  const source = ts.sys.readFile(filePathOf(new URL("./PodPulse.native.tsx", import.meta.url))) ?? "";
  it("is one canvas and one picture, not 25 animated views", () => {
    expect(source.match(/<Canvas\b/g)).toHaveLength(1);
    expect(source.match(/<Picture\b/g)).toHaveLength(1);
    // (the header comment names the old way; the code must not use it)
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/Animated|useAnimatedStyle|<View key/);
  });
});
