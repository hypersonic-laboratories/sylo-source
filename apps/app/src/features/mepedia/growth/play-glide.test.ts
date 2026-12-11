/**
 * Play on the growth timeline draws the screen once a day it crosses (the pages and words as they stood), but the playhead, the rail it has filled and the
 * bars it has passed glide on between those draws, at the play's own speed, on the animation side: a month's play moved them in ~11 px jumps eight times a
 * second, a week's in ~50 px jumps. Paused, scrubbed or ended, they stand exactly where the cursor is.
 *
 * The hook and the timeline run here in a real React root. Reanimated is stood in by values that follow the display's clock, and react-native's views are
 * kept so the playhead's place can be read on any frame.
 */
import { createElement, type ReactNode, useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../../../fx/test-hook-root";

type Live = { __live: () => Record<string, unknown> };
const kept = vi.hoisted(() => ({ views: [] as { style: unknown; onLayout?: (e: unknown) => void }[], clock: { now: 0 } }));

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const View = (p: { style?: unknown; onLayout?: (e: unknown) => void; children?: ReactNode }) => {
    kept.views.push({ style: p.style, onLayout: p.onLayout });
    return h("view", null, p.children);
  };
  return { View, StyleSheet: { create: <T>(s: T) => s, hairlineWidth: 1 } };
});
vi.mock("react-native-reanimated", async () => {
  const { createElement: h, useRef } = await import("react");
  const View = (p: { style?: unknown; children?: ReactNode }) => {
    kept.views.push({ style: p.style });
    return h("view", null, p.children);
  };
  type Timing = { timing: true; to: number; duration: number };
  const value = (init: number) => {
    let held = init;
    let run: { from: number; to: number; at: number; ms: number } | null = null;
    const get = () => (run ? run.from + (run.to - run.from) * Math.min(1, run.ms <= 0 ? 1 : (kept.clock.now - run.at) / run.ms) : held);
    return {
      get,
      set: (v: number | Timing) => {
        if (typeof v === "object") run = { from: get(), to: v.to, at: kept.clock.now, ms: v.duration };
        else {
          run = null;
          held = v;
        }
      },
      stop: () => {
        held = get();
        run = null;
      },
    };
  };
  return {
    default: { View, createAnimatedComponent: <C>(c: C) => c },
    useSharedValue: (init: number) => {
      const r = useRef<ReturnType<typeof value> | null>(null);
      if (!r.current) r.current = value(init);
      return r.current;
    },
    useAnimatedStyle: (fn: () => Record<string, unknown>): Live => ({ __live: fn }),
    withTiming: (to: number, cfg?: { duration?: number }) => ({ timing: true, to, duration: cfg?.duration ?? 300 }),
    cancelAnimation: (v: { stop: () => void }) => v.stop(),
    Easing: { linear: (x: number) => x },
  };
});
vi.mock("react-native-svg", () => ({ default: () => null, Rect: () => null }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("@/design", () => ({
  useTheme: () => ({
    colors: {
      accent: { subtle: "#eef", border: "#ccf", solid: "#33f", text: "#33f" },
      text: { tertiary: "#999" },
      border: { default: "#ddd" },
      bg: { sheet: "#fff" },
    },
  }),
}));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return { PressableScale: (p: { children?: ReactNode }) => h("view", null, p.children), Text: () => null };
});

const { makeFixture } = await import("../tab/fixture");
const { buildIndex, fractionOf } = await import("./aggregate");
const { useGrowth } = await import("./use-growth");
const { reachOf } = await import("./periods");
const { Timeline } = await import("./Timeline");

/** A style as drawn now: arrays flattened, the animated parts read at this frame. */
function flat(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flat));
  if (style && typeof style === "object") return "__live" in style ? (style as Live).__live() : (style as Record<string, unknown>);
  return {};
}
const tx = (s: Record<string, unknown>, key: string, none: number) => {
  for (const each of (s.transform as Record<string, number>[] | undefined) ?? []) if (key in each) return each[key];
  return none;
};
/** The latest drawn view whose own (resting) style has these values. */
const latest = (match: (s: Record<string, unknown>) => boolean) => {
  for (let i = kept.views.length - 1; i >= 0; i--) {
    const own = flat((Array.isArray(kept.views[i].style) ? kept.views[i].style : [kept.views[i].style]) as unknown[]);
    if (match(own)) return kept.views[i];
  }
  throw new Error("not drawn");
};
const W = 300;
/** Where the playhead's centre is, and where the filled rail and the passed bars end, on the timeline, in pt. */
function places() {
  const knob = flat(latest((s) => s.width === 18 && s.borderRadius === 9).style);
  const rail = flat(latest((s) => s.height === 2 && s.right === undefined && s.left === 0).style);
  const passed = flat(latest((s) => s.overflow === "hidden" && s.height === 32).style);
  const railW = (rail.width as number) ?? W;
  return {
    knob: ((knob.left as number) ?? 0) + tx(knob, "translateX", 0) + 9,
    rail: ((rail.left as number) ?? 0) + railW / 2 + tx(rail, "translateX", 0) + (tx(rail, "scaleX", 1) * railW) / 2,
    passed: ((passed.left as number) ?? 0) + tx(passed, "translateX", 0) + ((passed.width as number) ?? W),
  };
}

const display = { queue: new Map<number, (t: number) => void>(), next: 1 };
beforeEach(() => {
  kept.views.length = 0;
  display.queue.clear();
  kept.clock.now = 1000;
  vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
    const id = display.next++;
    display.queue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => display.queue.delete(id));
  vi.spyOn(performance, "now").mockImplementation(() => kept.clock.now);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Glide = { from: number; to: number; start: number; length: number } | null;
const glideOf = (g: unknown) => (g as { glide?: Glide }).glide ?? null;

function mount(months: number, mode: "month" | "week") {
  const fx = makeFixture({ pages: 20, facts: 150, seed: 5, months, busyWeek: 1 });
  const index = buildIndex(fx.facts, fx.pages, fx.now);
  const out = { g: null as ReturnType<typeof useGrowth> | null, draws: 0, index };
  const Probe = () => {
    out.draws += 1;
    const g = useGrowth(index, { mode }, false);
    out.g = g;
    const raw = glideOf(g);
    // as the growth view hands it on: moments to places on the timeline
    const glide = useMemo(() => (raw ? { ...raw, from: fractionOf(index, raw.from), to: fractionOf(index, raw.to) } : null), [raw]);
    return createElement(Timeline, {
      bars: [1, 2, 3],
      at: fractionOf(index, g.cursor),
      band: [0, 1] as const,
      marks: [],
      playing: g.playing,
      onPlay: g.play,
      onScrub: g.scrub,
      onStep: g.step,
      valueText: "",
      ...({ glide } as object),
    });
  };
  const root = hookRoot();
  root.render(createElement(Probe));
  latest((s) => s.cursor === "pointer").onLayout?.({ nativeEvent: { layout: { width: W } } });
  root.flush();
  const frame = () => {
    kept.clock.now += 1000 / 60;
    const due = [...display.queue.values()];
    display.queue.clear();
    for (const cb of due) cb(kept.clock.now);
    root.flush();
  };
  return { out, root, frame, index };
}

describe("the growth timeline's Play", () => {
  for (const [months, mode] of [
    [1, "month"],
    [0.25, "week"],
  ] as const) {
    // the break: the playhead and its fills stood still between the day's draws and jumped a day's width (a month's ~11 px, a week's ~50 px) at each
    it(`glides the playhead and its fills at the play's speed, never jumping (${mode})`, () => {
      const { out, root, frame, index } = mount(months, mode);
      const g = () => out.g as ReturnType<typeof useGrowth>;
      g().play();
      root.flush();
      const seen: ReturnType<typeof places>[] = [];
      let frames = 0;
      while (g().playing && frames < 2000) {
        frame();
        seen.push(places());
        frames += 1;
      }
      const end = W * fractionOf(index, reachOf(g().period, index.now));
      // the whole run from the first fact, shared over the frames it took: no frame moves the playhead more than half again its share
      const share = end / frames;
      const steps = seen.slice(1, -1).map((p, i) => p.knob - seen[i].knob);
      expect(Math.max(...steps)).toBeLessThanOrEqual(share * 1.5 + 0.25);
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(-0.01);
      // the filled rail and the passed bars end under the playhead on every frame
      for (const p of seen) {
        expect(Math.abs(p.rail - p.knob)).toBeLessThan(0.01);
        expect(Math.abs(p.passed - p.knob)).toBeLessThan(0.01);
      }
      // ended: exactly at the period's end
      expect(places().knob).toBeCloseTo(end, 6);
      root.unmount();
    });
  }

  it("still draws the screen only once a day it crosses", () => {
    const { out, root, frame, index } = mount(1, "month");
    const g = () => out.g as ReturnType<typeof useGrowth>;
    const before = out.draws;
    g().play();
    root.flush();
    let frames = 0;
    while (g().playing && frames < 2000) {
      frame();
      frames += 1;
    }
    const days = Math.ceil((g().period.end - index.begin) / 86_400_000);
    expect(frames).toBeGreaterThan(days * 3);
    expect(out.draws - before).toBeLessThanOrEqual(days + 4);
    root.unmount();
  });

  it("paused, stands exactly where the cursor stands, and stays", () => {
    const { out, root, frame, index } = mount(1, "month");
    const g = () => out.g as ReturnType<typeof useGrowth>;
    g().play();
    root.flush();
    for (let i = 0; i < 100; i++) frame();
    g().play();
    root.flush();
    expect(g().playing).toBe(false);
    const at = W * fractionOf(index, g().cursor);
    expect(places().knob).toBeCloseTo(at, 6);
    for (let i = 0; i < 30; i++) frame();
    expect(places().knob).toBeCloseTo(at, 6);
    expect(places().rail).toBeCloseTo(at, 6);
    root.unmount();
  });
});
