/**
 * The brief's sky costs the JS thread nothing. It once set React state on every frame (a requestAnimationFrame loop, about 15 renders a second of a whole
 * SVG tree, for every brief in the thread, on screen or not); now the UI thread moves a few layers from a shared clock, and nothing re-renders on a frame.
 * Reanimated and the SVG are stood in by recorders; the frame worklet is a plain function here, so it runs as it does on the UI thread.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../../../fx/test-hook-root";

type Frame = { cb: (info: { timeSincePreviousFrame: number | null }) => void; autostart: boolean; setActive: ReturnType<typeof vi.fn> };
const rec = vi.hoisted(() => ({
  values: [] as { get: () => number }[],
  phase: (() => 0) as () => number,
  frames: [] as unknown[],
  renders: 0,
  calm: true,
  layout: null as null | ((e: unknown) => void),
  styles: 0,
}));

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  return {
    StyleSheet: { absoluteFill: {}, create: <T>(s: T) => s },
    View: (p: { onLayout?: (e: unknown) => void; children?: unknown }) => {
      if (p.onLayout) rec.layout = p.onLayout;
      return h("view", null, p.children as never);
    },
  };
});
vi.mock("react-native-svg", async () => {
  const { createElement: h } = await import("react");
  const part = () => null;
  return {
    default: (p: { children?: unknown }) => {
      rec.renders += 1;
      return h("svg", null, p.children as never);
    },
    Circle: part,
    Defs: part,
    Ellipse: part,
    G: part,
    Line: part,
    LinearGradient: part,
    Path: part,
    RadialGradient: part,
    Rect: part,
    Stop: part,
  };
});
vi.mock("react-native-reanimated", async () => {
  const { useRef, createElement: h } = await import("react");
  return {
    default: { View: (p: { children?: unknown }) => h("view", null, p.children as never) },
    useAnimatedStyle: () => {
      rec.styles += 1;
      return {};
    },
    useSharedValue: <T>(init: T) => {
      const r = useRef<{ v: T; get: () => T; set: (x: T) => void } | null>(null);
      if (!r.current) {
        const o = { v: init, get: () => o.v, set: (x: T) => void (o.v = x) };
        r.current = o;
        rec.values.push(o as never);
      }
      return r.current;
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
vi.mock("@/design", () => ({ useAmbientMotion: () => rec.calm }));

const { Sky } = await import("./UiBriefSky");

const frame = () => rec.frames[rec.frames.length - 1] as Frame;
const mount = (live: boolean, condition: "rain" | "clear" = "rain") => {
  const root = hookRoot();
  const props = { scene: { condition, night: false }, dark: false, live, fadeY: 260, glare: 0.55 };
  root.render(createElement(Sky, props));
  rec.layout?.({ nativeEvent: { layout: { width: 390, height: 600 } } });
  root.flush();
  return { root, props };
};
/** Two seconds of 60 Hz frames. */
const run = (seconds: number) => {
  for (let i = 0; i < seconds * 60; i++) frame().cb({ timeSincePreviousFrame: 1000 / 60 });
};

beforeEach(() => {
  rec.frames = [];
  rec.values = [];
  rec.phase = () => rec.values[0]?.get() ?? 0;
  rec.renders = 0;
  rec.calm = true;
  rec.layout = null;
  rec.styles = 0;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("the sky's frame clock", () => {
  it("is created asleep and woken only for the newest brief on screen while the app is calm", () => {
    const { root } = mount(true);
    expect(frame().autostart).toBe(false);
    expect(frame().setActive.mock.calls.at(-1)).toEqual([true]);
    root.unmount();
    rec.frames = [];
    rec.calm = false;
    const quiet = mount(true);
    expect(frame().setActive.mock.calls.at(-1)).toEqual([false]);
    quiet.root.unmount();
    rec.frames = [];
    rec.calm = true;
    const older = mount(false);
    expect(frame().setActive.mock.calls.at(-1)).toEqual([false]);
    older.root.unmount();
  });

  it("renders nothing after the first draw however long it runs: no state is set on a frame", () => {
    const { root } = mount(true);
    const drawn = rec.renders;
    const styled = rec.styles;
    expect(drawn).toBeGreaterThan(0);
    run(10);
    vi.advanceTimersByTime(10_000);
    root.flush();
    expect(rec.renders).toBe(drawn);
    expect(rec.styles).toBe(styled);
    root.unmount();
  });

  it("advances the clock about 30 times a second and joins its end to its start", () => {
    mount(true, "clear");
    expect(rec.phase()).toBe(0);
    run(6);
    // six of the twelve seconds of a loop
    expect(rec.phase()).toBeCloseTo(0.5, 1);
    run(6);
    // a whole loop: back at the start (1 and 0 are the same point of it)
    expect(Math.min(rec.phase(), 1 - rec.phase())).toBeLessThan(0.05);
  });

  it("is a still frame when it is not the one to move", () => {
    const { root } = mount(false);
    const drawn = rec.renders;
    run(5);
    root.flush();
    expect(rec.renders).toBe(drawn);
    root.unmount();
  });

  it("goes back to the first frame when Reduce Motion turns on, as an older brief's sky does", () => {
    const { root, props } = mount(true, "clear");
    run(3);
    expect(rec.phase()).toBeGreaterThan(0.1);
    rec.calm = false;
    // the sky is memoised and the mocked setting is not a store: a new scene object makes it render again
    root.render(createElement(Sky, { ...props, scene: { ...props.scene } }));
    root.flush();
    expect(frame().setActive.mock.calls.at(-1)).toEqual([false]);
    expect(rec.phase()).toBe(0);
    root.unmount();
  });
});
