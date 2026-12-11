/**
 * The frost's frame clock is asleep unless something moves (Fog.native.tsx). It used to start awake and tick for as long as the fog was mounted: on the Emergency Kit
 * card that is a worklet on the UI thread every frame, whether or not the frost was in front, lifted, or in a tab nobody was looking at.
 *
 * The component runs here with Reanimated, Skia and the gesture handler stood in by recorders; the worklets are plain functions, so the frame callback and the touch
 * handler run as they do on the UI thread, in order.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fogHasWork, fogRestStep, fogWakeStep } from "./fog-gate";
import { hookRoot } from "./test-hook-root";

type Frame = { cb: (info: { timestamp: number }) => void; autostart: boolean; setActive: ReturnType<typeof vi.fn> };
const rec = vi.hoisted(() => ({
  frames: [] as unknown[],
  pan: null as null | { onBegin: (e: { x: number; y: number }) => void; onUpdate: (e: { x: number; y: number }) => void },
  ambient: false,
  svs: [] as { v: unknown; get: () => unknown; set: (x: never) => void }[],
}));

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  return { View: (p: object) => h("view", p) };
});
vi.mock("@shopify/react-native-skia", async () => {
  const { createElement: h } = await import("react");
  const comp = (name: string) => (p: object) => h(name, p);
  const path = { addRRect() {}, addCircle() {} };
  return {
    BlurMask: comp("BlurMask"),
    Canvas: comp("Canvas"),
    Fill: comp("Fill"),
    Group: comp("Group"),
    Path: comp("Path"),
    Rect: comp("Rect"),
    Shader: comp("Shader"),
    LinearGradient: comp("LinearGradient"),
    vec: (x: number, y: number) => ({ x, y }),
    Skia: { RuntimeEffect: { Make: () => ({}) }, Path: { Make: () => path }, RRectXY: () => ({}), XYWHRect: () => ({}) },
  };
});
vi.mock("react-native-gesture-handler", async () => {
  const { createElement: h } = await import("react");
  return {
    GestureDetector: (p: { children: unknown }) => h("detector", null, p.children as never),
    usePanGesture: (cfg: NonNullable<typeof rec.pan>) => {
      rec.pan = cfg;
      return {};
    },
  };
});
vi.mock("react-native-worklets", () => ({ scheduleOnRN: (fn: (...a: unknown[]) => void, ...a: unknown[]) => fn(...a) }));
vi.mock("react-native-reanimated", async () => {
  const { createElement: h, useRef } = await import("react");
  const sv = <T>(init: T) => {
    const r = useRef<{ v: T; get: () => T; set: (x: T) => void } | null>(null);
    if (!r.current) {
      const o = { v: init, get: () => o.v, set: (x: T) => void (o.v = x) };
      r.current = o;
      rec.svs.push(o as never);
    }
    return r.current;
  };
  return {
    default: { View: (p: object) => h("aview", p) },
    useSharedValue: sv,
    useDerivedValue: (fn: () => unknown) => ({ get: fn }),
    useAnimatedReaction: () => undefined,
    useAnimatedStyle: () => ({}),
    withDelay: (_d: number, x: unknown) => x,
    withTiming: (x: unknown) => x,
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
vi.mock("../design/color", () => ({ hexToRgb: () => [0, 0, 0] }));
vi.mock("../design/motion", () => ({ duration: { crossfade: 200, quick: 150 }, ease: { out: 0, sylo: 0 }, ms: (v: number) => v }));
vi.mock("../design/theme", () => ({ useTheme: () => ({ isDark: false, light: {} }) }));
vi.mock("../design/useReducedMotion", () => ({ useAmbientMotion: (moving = true) => moving && rec.ambient, useReducedMotion: () => false }));

(globalThis as { __DEV__?: boolean }).__DEV__ = false;
const { Fog } = await import("./Fog.native");

const props = { width: 300, height: 200, base: "#ffffff", mist: "#888888" };
const mount = (extra: object = {}) => {
  const root = hookRoot();
  root.render(createElement(Fog, { ...props, ...extra }));
  return root;
};
const frame = () => rec.frames[rec.frames.length - 1] as Frame;
const activations = (f: Frame) => f.setActive.mock.calls.map((c) => c[0]);

beforeEach(() => {
  rec.frames = [];
  rec.pan = null;
  rec.svs = [];
  rec.ambient = false;
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => vi.useRealTimers());

describe("Fog's frame clock", () => {
  it("is created asleep, and a mounted fog with nothing to move never wakes it", () => {
    const root = mount();
    expect(frame().autostart).toBe(false);
    expect(activations(frame())).not.toContain(true);
    root.unmount();
  });

  it("wakes for the drift when the ambient gate is open and the frost is in front", () => {
    rec.ambient = true;
    const root = mount();
    expect(activations(frame())).toContain(true);
    root.unmount();
  });

  it("does not wake for the drift of a lifted fog (the words are showing)", () => {
    rec.ambient = true;
    const root = mount({ revealed: true });
    expect(activations(frame())).not.toContain(true);
    root.unmount();
  });

  it("sleeps again once the drift is not wanted and nothing is clear", () => {
    rec.ambient = true;
    const root = mount();
    expect(activations(frame())).toEqual([true]);
    // the gate closes (the tab loses focus): the next frame finds nothing to do and puts the clock to sleep
    rec.ambient = false;
    root.render(createElement(Fog, props));
    frame().cb({ timestamp: 1000 });
    expect(activations(frame()).at(-1)).toBe(false);
    root.unmount();
  });

  it("a touch wakes it, the wiped patch keeps it running until it has refogged, then it sleeps", () => {
    const root = mount();
    rec.pan?.onBegin({ x: 40, y: 40 });
    expect(activations(frame())).toEqual([true]);
    // a frame inside the patch's life: still work
    vi.setSystemTime(1_700_000_001_000);
    frame().cb({ timestamp: 1000 });
    expect(activations(frame())).toEqual([true]);
    // past hold + refog (3.9 s): pruned, nothing is clear, and the clock sleeps
    vi.setSystemTime(1_700_000_005_000);
    frame().cb({ timestamp: 5000 });
    frame().cb({ timestamp: 5016 });
    expect(activations(frame()).at(-1)).toBe(false);
    root.unmount();
  });
});

describe("a deactivate the drift refuses", () => {
  // the shared values in the order Fog makes them: now, t, lastDrift, pts, visible, lift, driftOn, awake
  const DRIFT_ON = 6;
  const AWAKE = 7;
  it("leaves the clock marked awake, so a later drift-off can still put it to sleep", () => {
    rec.ambient = true;
    const root = mount();
    // the UI thread's frame ran before it saw the drift turn on: it finds no work, rests, and tells the JS thread to deactivate
    rec.svs[DRIFT_ON].set(false as never);
    frame().cb({ timestamp: 1000 });
    // the JS thread refuses (the drift wants the clock) and the clock is awake after all
    expect(activations(frame())).toEqual([true]);
    expect(rec.svs[AWAKE].get()).toBe(1);
    // the drift ends: the next frame finds nothing to do and the clock sleeps (it would run for good if `awake` had been left at 0)
    rec.ambient = false;
    root.render(createElement(Fog, props));
    frame().cb({ timestamp: 2000 });
    expect(activations(frame()).at(-1)).toBe(false);
    root.unmount();
  });
});

describe("the clock's protocol (fog-gate)", () => {
  it("has work for a patch, a clear path still being published, or the drift", () => {
    expect(fogHasWork(false, false, false)).toBe(false);
    expect(fogHasWork(true, false, false)).toBe(true);
    expect(fogHasWork(false, true, false)).toBe(true);
    expect(fogHasWork(false, false, true)).toBe(true);
  });
  it("wakes once and rests once, and a sleeping clock tells no one it rested", () => {
    expect(fogWakeStep(0)).toEqual({ awake: 1, tell: true });
    expect(fogWakeStep(1)).toEqual({ awake: 1, tell: false });
    expect(fogRestStep(1, false)).toEqual({ awake: 0, tell: true });
    expect(fogRestStep(1, true)).toEqual({ awake: 1, tell: false });
    expect(fogRestStep(0, false)).toEqual({ awake: 0, tell: false });
  });
});
