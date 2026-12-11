/**
 * What a streamed chunk costs the web's layout: StreamingText reads where a block's words end (./textEnd) to place the chunk's veil and move the cover.
 * Read inside the commit that adds the words, each read made the browser lay the page out there and then (a forced layout per chunk, about 20 a second
 * while a reply streams); read once the browser has laid the words out itself (a ResizeObserver's first report, before that frame paints) it costs nothing.
 * Here: the real block in a headless React root (./test-hook-root), the reads counted by where they happen, the browser's layout a fake observer's report.
 */
import { createElement, type ReactNode, type Ref, useEffect, useImperativeHandle, useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "./test-hook-root";

/** An element of the page, as the browser hands a view's ref to the app. */
class FakeElement {}
/** The browser's resize observers: `layout()` is the browser laying the page out, after which each reports what it watches. */
const observers = new Set<FakeObserver>();
class FakeObserver {
  watched = new Set<FakeElement>();
  readonly report: (entries: { target: FakeElement }[], observer: FakeObserver) => void;
  constructor(report: (entries: { target: FakeElement }[], observer: FakeObserver) => void) {
    this.report = report;
    observers.add(this);
  }
  observe(el: FakeElement) {
    this.watched.add(el);
  }
  unobserve(el: FakeElement) {
    this.watched.delete(el);
  }
  disconnect() {
    this.watched.clear();
  }
}
function layout() {
  for (const o of observers)
    if (o.watched.size)
      o.report(
        [...o.watched].map((target) => ({ target })),
        o,
      );
}

const reads = { inCommit: 0, after: 0, at: [] as number[] };
let committing = false;
const counted = () => {
  if (committing) reads.inCommit++;
  else reads.after++;
};
vi.mock("./textEnd", () => ({
  textEndNow: () => {
    counted();
    return { x: 40, y: 0, height: 20 };
  },
  textEndAt: (_refs: unknown, len: number) => {
    counted();
    reads.at.push(len);
    return { x: 20, y: 0, height: 20 };
  },
}));

const mounted = { veils: 0, gradients: 0 };
vi.mock("expo-linear-gradient", () => ({
  LinearGradient: () => {
    useEffect(() => {
      mounted.gradients++;
    }, []);
    return null;
  },
}));
// a view hands its ref the page's element, as react-native-web's does
vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  function View({ ref, children }: { ref?: Ref<unknown>; children?: ReactNode }) {
    const el = useMemo(() => new FakeElement(), []);
    useImperativeHandle(ref, () => el, [el]);
    return h("div", null, children);
  }
  return { ...web, View };
});
vi.mock("react-native-reanimated", async () => {
  const { createElement: h } = await import("react");
  // a veil is the one animated view a text block draws
  function Veil({ children }: { children?: ReactNode }) {
    useEffect(() => {
      mounted.veils++;
    }, []);
    return h("div", null, children);
  }
  const curve = () => () => 0;
  return {
    default: { View: Veil, ScrollView: Veil },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    makeMutable: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
});
vi.mock("react-native-gesture-handler", () => ({ VirtualGestureDetector: ({ children }: { children: unknown }) => children }));
vi.mock("./useSidewaysPan", () => ({ useSidewaysPan: () => ({ grouped: false, pan: null, scroller: { current: null }, farthest: { set: () => {} } }) }));
vi.mock("../ui/useFontScale", () => ({ useFontScale: () => 1 }));
vi.mock("../design/useReducedMotion", () => ({ useReducedMotion: () => false }));
vi.mock("../design/theme", async () => {
  const { colors } = await import("../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light, isDark: false }) };
});
vi.mock("@/features/chat/ui/SourceChips", () => ({ SourceChips: () => null }));
vi.mock("@/features/chat/SidewaysScroll", () => ({ SidewaysScroll: () => null }));
vi.mock("../ui/Text", async () => {
  const { createElement: h } = await import("react");
  return { Text: ({ children }: { children?: ReactNode }) => h("span", null, children) };
});
vi.mock("./ListMarker", () => ({ ListMarker: () => null }));
vi.mock("../core/links/new-tab", () => ({ isDeadWebLink: () => false, notePointerDown: () => {}, pressWasDrag: () => false }));
vi.mock("../core/links/open-url", () => ({ openPage: () => {}, openSystem: () => {} }));

import { StreamingText } from "./StreamingText";

const FIRST = "Alpha beta gamma delta ";
const SECOND = "Alpha beta gamma delta epsilon zeta eta ";
const THIRD = "Alpha beta gamma delta epsilon zeta eta theta iota ";
const reply = (text: string) => createElement(StreamingText, { text, streaming: true, updatedAt: Date.now(), veil: "#ffffff" });

let root: HookRoot;
const commit = (text: string) => {
  committing = true;
  try {
    root.render(reply(text));
  } finally {
    committing = false;
  }
};
/** The browser lays the page out and its observers report; what they set is drawn in that frame. */
const laidOut = () => {
  layout();
  root.flush();
};

beforeEach(() => {
  Reflect.set(globalThis, "Element", FakeElement);
  Reflect.set(globalThis, "HTMLElement", FakeElement);
  Reflect.set(globalThis, "ResizeObserver", FakeObserver);
  root = hookRoot();
  commit(FIRST);
  laidOut();
  Object.assign(reads, { inCommit: 0, after: 0, at: [] });
  Object.assign(mounted, { veils: 0, gradients: 0 });
});
afterEach(() => {
  // the observers stay, as a page's do: the one the reads go through is made once for the page
  root.unmount();
  for (const name of ["Element", "HTMLElement", "ResizeObserver"]) Reflect.deleteProperty(globalThis, name);
});

describe("a streamed chunk reads the layout only once the browser has laid it out (web)", () => {
  // breaks if the block measures where its words end in its layout effect again: each read there forces a layout of the page
  it("reads nothing of the layout in the commit that adds the words", () => {
    commit(SECOND);
    expect(reads.inCommit).toBe(0);
  });

  it("reads where the new words end and where the shown ones ended once laid out, and gives the chunk its veil", () => {
    commit(SECOND);
    laidOut();
    expect(reads.after).toBe(2);
    // the veil starts where the words already on screen end: the first commit's 23 characters (its words and the space after them)
    expect(reads.at).toEqual([23]);
    expect(mounted.veils).toBe(1);
  });

  it("two chunks committed before one layout are read once, the veil starting where the shown words ended", () => {
    commit(SECOND);
    commit(THIRD);
    laidOut();
    expect(reads.inCommit).toBe(0);
    expect(reads.after).toBe(2);
    expect(reads.at).toEqual([23]);
    expect(mounted.veils).toBe(1);
  });

  // breaks if a block cut back before the read (a retry, a reset) still veils from where its longer text ended
  it("a block cut back before it is laid out draws no veil from its old end", () => {
    commit(SECOND);
    commit("Alpha ");
    laidOut();
    expect(mounted.veils).toBe(0);
  });

  // breaks if a read the browser held back (a page in the background lays nothing out) still veils what came meanwhile: back in front, it shows at once
  it("words laid out long after their commit show at once, with no veil", () => {
    commit(SECOND);
    const later = Date.now() + 1000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      laidOut();
    } finally {
      clock.mockRestore();
    }
    expect(mounted.veils).toBe(0);
    // the cover still follows the words' end, so they show
    expect(reads.after).toBe(1);
  });

  // breaks if the web's veil lip is expo-linear-gradient's view again: on the web it measures itself through onLayout (a read in a timer) to aim its angle
  it("draws the veil's soft lip without a view that measures itself", () => {
    commit(SECOND);
    laidOut();
    expect(mounted.veils).toBe(1);
    expect(mounted.gradients).toBe(0);
  });
});
