/**
 * Dragging the call's card is the UI thread's work alone. Near the bar the card and the bar reach for each other (a liquid neck between them, the bar
 * melting into the card's material); that neck was React state, sent from the UI thread on every frame the card moved within reach, so the whole dock drew
 * again ~60 times a second while a finger held it there, and the card itself moved by its left and top, a new layout on every frame.
 *
 * The dock runs here in a real React root. Reanimated is stood in by a small reactive store: shared values notify the reactions that read them, the
 * gesture's callbacks are called by hand, and the styles the dock asks for are kept so they can be read at any place the card is in.
 */
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../../fx/test-hook-root";

type Mutable<T> = { value: T; get: () => T; set: (v: T) => void };
const rx = vi.hoisted(() => {
  const reactions = new Set<{ run: () => void }>();
  const mutable = <T>(init: T) => {
    let v = init;
    const m = {
      get value() {
        return v;
      },
      set value(x: T) {
        v = x;
        for (const r of [...reactions]) r.run();
      },
      get: () => v,
      set: (x: T) => {
        m.value = x;
      },
    };
    return m;
  };
  return {
    reactions,
    mutable,
    /** Every animated style and animated props the dock asks for, latest first by hook. */
    worklets: [] as { kind: "style" | "props"; fn: { current: () => Record<string, unknown> } }[],
    pan: null as null | Record<string, (e?: Record<string, number>) => void>,
    draws: 0,
    status: "live",
    docked: false,
  };
});

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const box = (p: { children?: ReactNode }) => h("view", null, p.children);
  return { Pressable: box, View: box, StyleSheet: { absoluteFill: {}, create: <T>(s: T) => s } };
});
vi.mock("react-native-worklets", () => ({ scheduleOnRN: (fn: (...a: unknown[]) => void, ...a: unknown[]) => fn(...a) }));
vi.mock("react-native-reanimated", async () => {
  const { createElement: h, useEffect, useRef } = await import("react");
  const box = (p: { children?: ReactNode }) => h("view", null, p.children);
  const keep = (kind: "style" | "props") => (fn: () => Record<string, unknown>) => {
    const r = useRef<{ current: () => Record<string, unknown> } | null>(null);
    if (!r.current) {
      r.current = { current: fn };
      rx.worklets.push({ kind, fn: r.current });
    }
    r.current.current = fn;
    return {};
  };
  return {
    default: { View: box, createAnimatedComponent: <C>(c: C) => c },
    makeMutable: rx.mutable,
    useSharedValue: <T>(init: T) => {
      const r = useRef<Mutable<T> | null>(null);
      if (!r.current) r.current = rx.mutable(init);
      return r.current;
    },
    useAnimatedReaction: (prepare: () => unknown, react: (now: unknown, was: unknown) => void) => {
      const r = useRef<{ run: () => void; prepare: () => unknown; react: (n: unknown, w: unknown) => void; was: unknown; busy: boolean } | null>(null);
      if (!r.current) {
        const me = {
          prepare,
          react,
          was: null as unknown,
          // as Reanimated runs one: when what it reads has changed, and never inside its own run
          busy: false,
          run: () => {
            if (me.busy) return;
            const now = me.prepare();
            if (me.was !== null && JSON.stringify(now) === JSON.stringify(me.was)) return;
            me.busy = true;
            me.react(now, me.was);
            me.busy = false;
            me.was = now;
          },
        };
        r.current = me;
        rx.reactions.add(me);
        me.run();
      }
      r.current.prepare = prepare;
      r.current.react = react;
      useEffect(() => {
        const me = r.current;
        return () => {
          if (me) rx.reactions.delete(me);
        };
      }, []);
    },
    useAnimatedStyle: keep("style"),
    useAnimatedProps: keep("props"),
    useDerivedValue: (fn: () => unknown) => ({ get: fn, value: undefined }),
    withSpring: (to: number) => to,
    withTiming: (to: number) => to,
    withDelay: (_ms: number, v: number) => v,
    cancelAnimation: () => undefined,
  };
});
vi.mock("react-native-gesture-handler", async () => {
  const { createElement: h } = await import("react");
  return {
    GestureDetector: (p: { children?: ReactNode }) => h("view", null, p.children),
    usePanGesture: (config: Record<string, (e?: Record<string, number>) => void>) => {
      rx.pan = config;
      return config;
    },
  };
});
vi.mock("react-native-svg", async () => {
  const { createElement: h } = await import("react");
  return { default: (p: { children?: ReactNode }) => h("svg", null, p.children), Path: () => null };
});
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("expo-router", () => ({ router: { push: () => undefined, navigate: () => undefined }, usePathname: () => "/chat" }));
vi.mock("@/design", () => ({
  haptic: () => undefined,
  project: (v: number) => v * 0.2,
  springs: { snap: {}, release: {} },
  useReducedMotion: () => false,
}));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/nav/sylonav/AppGlyph", () => ({ AppGlyph: () => null }));
vi.mock("@/nav/tabs", () => ({ tabFromSegments: () => null }));
vi.mock("@/nav/use-tabs", () => ({ useTabs: () => [] }));
vi.mock("@/state/onboarding", () => ({ useAgentName: () => "Sylo" }));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  const box = (p: { children?: ReactNode }) => h("view", null, p.children);
  return { PressableScale: box, Text: box };
});
vi.mock("@/ui/Glass", async () => {
  const { createElement: h } = await import("react");
  return { Glass: (p: { children?: ReactNode }) => h("view", null, p.children) };
});
vi.mock("@/ui/hit-area", () => ({ HIT_TARGET: 44 }));
vi.mock("./CallVoice", () => ({ PhoneBadge: () => null }));
vi.mock("./dock-routes", () => ({ FLOAT_ROUTES: /.*/, TAB_ROUTES: /.*/ }));
vi.mock("./useCallClock", () => ({ useCallClock: () => 84_000 }));
vi.mock("./theme", () => ({
  useCallTheme: () => ({
    surface: "#fff",
    ink: "#000",
    inkSoft: "#555",
    rule: "#ddd",
    end: "#f00",
    onEnd: "#fff",
    control: "#eee",
    isDark: false,
    shadowCard: "none",
  }),
}));
vi.mock("./model", () => ({ callCard: () => undefined, clock: () => "1:24", lastLine: () => undefined, speaking: () => null, statusOf: () => "live" }));
vi.mock("./store", () => {
  const state = {
    get status() {
      return rx.status;
    },
    clear: () => undefined,
    hangUp: () => undefined,
  };
  const useCall = Object.assign(<T>(sel: (s: typeof state) => T) => sel(state), { subscribe: () => () => undefined, getState: () => state });
  return { useCall, useCurrentCall: () => undefined };
});
// the dock's geometry and settled state, on a 390 × 844 phone with a bar to dock into; the dock's own draws are counted where it reads its geometry
const GEO = {
  canDock: true,
  dock: { x: 16, y: 760, w: 300, h: 62 },
  pill: { x: 326, y: 763, w: 56, h: 56 },
  width: 390,
  height: 844,
  minX: 12,
  maxX: 114,
  minY: 55,
  maxY: 532,
};
vi.mock("./dock", async () => {
  const { useSyncExternalStore } = await import("react");
  const listeners = new Set<() => void>();
  const store = {
    get docked() {
      return rx.docked;
    },
    menu: false,
    set: (patch: { docked?: boolean }) => {
      if (patch.docked !== undefined) rx.docked = patch.docked;
      for (const l of listeners) l();
    },
  };
  const useCallDock = <T>(sel: (s: typeof store) => T) =>
    useSyncExternalStore(
      (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      () => sel(store),
    );
  return {
    DOCK_REACH: 96,
    FLOAT_W: 264,
    FLOAT_H: 112,
    dockP: rx.mutable(1),
    floatX: rx.mutable(-1),
    floatY: rx.mutable(-1),
    navReveal: rx.mutable(1),
    useCallDock,
    useDockGeometry: () => {
      rx.draws += 1;
      return GEO;
    },
  };
});

const { CallDock } = await import("./CallDock");
const dock = await import("./dock");

/** The card floating at its home above the bar (where the dock puts a call it can't take into the bar). */
function floating() {
  rx.worklets.length = 0;
  rx.reactions.clear();
  rx.docked = false;
  const root = hookRoot();
  root.render(createElement(CallDock));
  dock.dockP.set(1);
  dock.floatX.set(GEO.maxX);
  dock.floatY.set(GEO.maxY);
  root.flush();
  return root;
}

beforeEach(() => {
  rx.draws = 0;
  rx.pan = null;
});

describe("dragging the call's card", () => {
  // the break: the neck's path went to React on every frame the card moved within reach of the bar, so the dock drew again every frame
  it("draws nothing in React while a finger holds the card near the bar for 3 s", () => {
    const root = floating();
    const pan = rx.pan as Record<string, (e?: Record<string, number>) => void>;
    pan.onBegin?.();
    pan.onActivate?.();
    root.flush();
    const before = rx.draws;
    // 3 s at 60 Hz: down toward the bar from 86 pt above it to just touching, and back up, never letting go
    for (let i = 0; i < 180; i++) {
      const k = i < 90 ? i / 90 : (180 - i) / 90;
      pan.onUpdate?.({ translationX: 4 * Math.sin(i / 9), translationY: 30 + 90 * k });
      root.flush();
    }
    expect(rx.draws - before).toBe(0);
    root.unmount();
  });

  // the break: the card moved by left and top, a layout on every frame of a drag
  it("moves the floating card by a transform, and changes no layout to move it", () => {
    const root = floating();
    const read = () => rx.worklets.filter((w) => w.kind === "style").map((w) => w.fn.current());
    dock.floatX.set(40);
    dock.floatY.set(200);
    const a = read();
    dock.floatX.set(100);
    dock.floatY.set(320);
    const b = read();
    const layout = new Set(["left", "top", "right", "bottom", "width", "height", "margin", "marginLeft", "marginTop", "borderRadius", "padding"]);
    const changed = a.flatMap((s, i) => Object.keys(s).filter((k) => JSON.stringify(s[k]) !== JSON.stringify(b[i]?.[k])));
    expect(changed.filter((k) => layout.has(k))).toEqual([]);
    expect(changed).toContain("transform");
    root.unmount();
  });

  // the break: the goo stopped being drawn when it left React (a neck that never forms, a bar that never melts)
  it("still grows the neck and melts the bar when the card is held near the bar, and shows none of it far away", () => {
    const root = floating();
    const goo = () => {
      const all = rx.worklets.map((w) => ({ kind: w.kind, v: w.fn.current() }));
      const d = all.find((w) => w.kind === "props" && "d" in w.v)?.v.d;
      const blob = all.find((w) => w.kind === "style" && Object.keys(w.v).length === 1 && "opacity" in w.v && !("transform" in w.v))?.v.opacity;
      return { d: String(d), blob: Number(blob) };
    };
    // the card's foot 30 pt above the bar: within its 96 pt reach
    dock.floatY.set(GEO.dock.y - 112 - 30);
    const near = goo();
    expect(near.d.length).toBeGreaterThan(40);
    expect(near.blob).toBeGreaterThan(0.6);
    expect(near.blob).toBeLessThan(0.7);
    dock.floatY.set(200);
    const far = goo();
    expect(far.d).toBe("M0 0");
    expect(far.blob).toBe(0);
    root.unmount();
  });
});
