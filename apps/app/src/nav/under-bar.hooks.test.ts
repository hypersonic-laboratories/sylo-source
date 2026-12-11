import { beforeEach, describe, expect, it, vi } from "vitest";

// The bar's hooks run as the app runs them, with React stood in for by a minimal hook runtime (refs, callbacks, effects with deps, ids), react-native-reanimated and
// react-native-worklets by their plain-JS meaning (a shared value is a box whose writes run the reactions on it, a scroll handler is its function, scheduleOnRN calls
// the function, at once or, when the test says so, later: the worklets' scheduler shares no queue with Fabric's events), and the screen's focus by a switch the test throws. What the tests read is the bar's own store: what the tab's NavGlass would read.

const rt = vi.hoisted(() => {
  type Slot = { deps?: readonly unknown[]; value?: unknown; cleanup?: () => void };
  type Reaction = { run: () => void };
  const world = {
    slots: [] as Slot[],
    at: 0,
    queue: [] as (() => void)[],
    focused: true,
    reactions: [] as Reaction[],
    later: false,
    mail: [] as (() => void)[],
    os: "android",
    // what the two contexts hold: the tab of a TabStack, and the key a page app gives its own screens
    tab: "things" as string | null,
    key: null as string | null,
  };
  const same = (a?: readonly unknown[], b?: readonly unknown[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const slot = (): Slot => {
    const i = world.at++;
    world.slots[i] ??= {};
    return world.slots[i];
  };
  return {
    world,
    same,
    slot,
    useRef: (init: unknown) => {
      const s = slot();
      s.value ??= { current: init };
      return s.value;
    },
    useCallback: (fn: unknown, deps: readonly unknown[]) => {
      const s = slot();
      if (!same(s.deps, deps)) {
        s.deps = deps;
        s.value = fn;
      }
      return s.value;
    },
    useEffect: (fn: () => undefined | (() => void), deps: readonly unknown[]) => {
      const s = slot();
      if (same(s.deps, deps)) return;
      s.deps = deps;
      world.queue.push(() => {
        s.cleanup?.();
        s.cleanup = fn() ?? undefined;
      });
    },
    useId: () => "owner",
    use: (context: { page?: boolean }) => (context.page ? world.key : world.tab),
    // a write runs every reaction, the way the UI thread's mapper runs the ones that read the value
    useSharedValue: (init: unknown) => {
      const s = slot();
      if (!s.value) {
        let v = init;
        s.value = {
          get value() {
            return v;
          },
          set value(next: unknown) {
            v = next;
            for (const r of world.reactions.slice()) r.run();
          },
        };
      }
      return s.value;
    },
    useAnimatedReaction: (prepare: () => unknown, react: (now: unknown, before: unknown) => void) => {
      const s = slot();
      if (!s.value) {
        let before: unknown = null;
        const r = {
          run: () => {
            const now = (s.value as { prepare: typeof prepare }).prepare();
            (s.value as { react: typeof react }).react(now, before);
            before = now;
          },
        };
        s.value = { prepare, react };
        world.reactions.push(r);
        r.run();
      } else s.value = { prepare, react };
    },
  };
});

vi.mock("react", () => ({ useRef: rt.useRef, useCallback: rt.useCallback, useEffect: rt.useEffect, useId: rt.useId, use: rt.use }));
vi.mock("react-native-reanimated", () => ({
  useSharedValue: rt.useSharedValue,
  useAnimatedReaction: rt.useAnimatedReaction,
  // the handler is its own onScroll worklet
  useAnimatedScrollHandler: (h: { onScroll: unknown }) => h.onScroll,
}));
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: (fn: (...a: unknown[]) => void, ...args: unknown[]) => (rt.world.later ? rt.world.mail.push(() => fn(...args)) : fn(...args)),
}));
vi.mock("@/design/useReducedMotion", () => ({ useScreenFocused: () => rt.world.focused }));
vi.mock("./tabs", () => ({ TabContext: {}, BarKeyContext: { page: true } }));
// the platform the hook runs on: Android is the one with a bar that reads the claims
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return rt.world.os;
    },
  },
}));

import { useBarMeasure, useBarReport } from "./under-bar";
import { underBar, useBarClaims } from "./under-bar-state";
import { useScrollEdge } from "./useScrollEdge";

/** Runs a hook the way React would: again, in place, with its effects after each render, and its cleanups when it unmounts. */
function mount<T>(hook: () => T) {
  const render = () => {
    rt.world.at = 0;
    const out = hook();
    for (const run of rt.world.queue.splice(0)) run();
    return out;
  };
  return {
    render,
    unmount: () => {
      for (const s of rt.world.slots) s.cleanup?.();
    },
  };
}

const mine = () => useBarClaims.getState().claims.things?.owner;
const reads = () => underBar(useBarClaims.getState().claims, "things");

beforeEach(() => {
  rt.world.slots = [];
  rt.world.queue = [];
  rt.world.reactions = [];
  rt.world.later = false;
  rt.world.mail = [];
  rt.world.focused = true;
  rt.world.os = "android";
  rt.world.tab = "things";
  rt.world.key = null;
  useBarClaims.setState({ claims: {} });
});

describe("useBarReport: a page app's claim", () => {
  it("lands under the app's own key when its screens have no TabStack, and under the tab's when they do", () => {
    // Remote and the Hub are page apps: no tab around their screens, so before the key a claim there said nothing and the bar kept its live blur
    rt.world.tab = null;
    rt.world.key = "remote";
    const page = mount(useBarReport);
    page.render()(false);
    expect(useBarClaims.getState().claims.remote?.owner).toBe(false);
    expect(underBar(useBarClaims.getState().claims, "remote")).toBe(false);
    page.unmount();
    expect(useBarClaims.getState().claims.remote?.owner).toBeUndefined();

    rt.world.slots = [];
    rt.world.tab = "things";
    rt.world.key = "remote";
    mount(useBarReport).render()(false);
    expect(mine()).toBe(false);
    expect(useBarClaims.getState().claims.remote?.owner).toBeUndefined();
  });

  it("says nothing with neither, so the bar's blur stays on", () => {
    rt.world.tab = null;
    mount(useBarReport).render()(false);
    expect(useBarClaims.getState().claims).toEqual({});
  });
});

describe("useBarReport: a claim counts only while its screen is in front", () => {
  it("drops the claim when the screen loses focus, and sends the last value again when it is back, even one reported while it was covered", () => {
    const page = mount(useBarReport);
    let report = page.render();
    report(false);
    expect(mine()).toBe(false);
    expect(reads()).toBe(false);

    // a sheet opens over it: its claim is gone, the tab is unknown, the blur is on
    rt.world.focused = false;
    report = page.render();
    expect(mine()).toBeUndefined();
    expect(reads()).toBe(true);

    // it reports while covered (its list loaded more): remembered, not claimed
    report(true);
    expect(mine()).toBeUndefined();
    expect(reads()).toBe(true);

    // back in front: the last value is sent again
    rt.world.focused = true;
    page.render();
    expect(mine()).toBe(true);
    expect(reads()).toBe(true);

    // covered again, with no new report: the value it said last comes back, unchanged
    report(false);
    rt.world.focused = false;
    page.render();
    expect(mine()).toBeUndefined();
    rt.world.focused = true;
    page.render();
    expect(mine()).toBe(false);
    expect(reads()).toBe(false);
  });

  it("says nothing for a screen that is covered when it first reports, and lets its claim go when it unmounts", () => {
    rt.world.focused = false;
    const page = mount(useBarReport);
    const report = page.render();
    report(false);
    expect(mine()).toBeUndefined();
    rt.world.focused = true;
    page.render();
    expect(mine()).toBe(false);
    page.unmount();
    expect(mine()).toBeUndefined();
  });

  it("says nothing once its surface has unmounted, whatever channel the report comes through (a UI-thread answer still in the mail at unmount)", () => {
    rt.world.later = true;
    const page = mount(useBarMeasure);
    const bar = page.render();
    bar.onLayout({ nativeEvent: { layout: { height: 800 } } });
    bar.onContentSizeChange(0, 3000); // under: the answer is mailed, not yet delivered
    expect(rt.world.mail.length).toBe(1);
    page.unmount();
    for (const deliver of rt.world.mail.splice(0)) deliver();
    expect(useBarClaims.getState().claims.things ?? {}).toEqual({});
    expect(reads()).toBe(true); // the tab has no claim: unknown, which counts as content
  });

  it("and a surface whose effects were replayed (StrictMode) still reports", () => {
    const page = mount(useBarReport);
    const report = page.render();
    report(true);
    for (const s of rt.world.slots)
      if (s.cleanup) {
        s.cleanup();
        s.cleanup = undefined;
        s.deps = undefined;
      }
    expect(mine()).toBeUndefined();
    page.render();
    report(false);
    expect(mine()).toBe(false);
  });

  it("does not write the shared store again for a value it has already said", () => {
    const page = mount(useBarReport);
    const report = page.render();
    let writes = 0;
    const off = useBarClaims.subscribe(() => writes++);
    report(true);
    report(true);
    report(true);
    expect(writes).toBe(1);
    report(false);
    expect(writes).toBe(2);
    off();
  });
});

describe("a worklet scroller (Mepedia's page) reads its current position, not the one at its last flip", () => {
  const VIEWPORT = 800;
  const event = (y: number, content: number) => ({ contentOffset: { y }, layoutMeasurement: { height: VIEWPORT }, contentSize: { height: content } });
  const sizes = (edge: ReturnType<typeof useScrollEdge>, content: number) => {
    edge.onLayout({ nativeEvent: { layout: { height: VIEWPORT } } });
    edge.onContentSizeChange(0, content);
  };

  it("scroll to the end, back to the top, then shrink: under, because the page is at the top with its content still below", () => {
    const page = mount(useScrollEdge);
    const edge = page.render();
    const scroll = edge.worklet as unknown as (e: ReturnType<typeof event>) => void;
    sizes(edge, 3000);
    expect(reads()).toBe(true);
    // to the end: it flips to clear; back up: it flips to under; on to the top: no flip, so the handler sends nothing more
    for (const y of [1000, 2200]) scroll(event(y, 3000));
    expect(reads()).toBe(false);
    for (const y of [2198, 1500, 600, 0]) scroll(event(y, 3000));
    expect(reads()).toBe(true);
    // a fact is removed: the content shrinks. At the top there are still 2,100 px under the bar
    edge.onContentSizeChange(0, 2900);
    expect(reads()).toBe(true);
    // and a viewport that grows (rotation, split screen) likewise
    edge.onLayout({ nativeEvent: { layout: { height: 1000 } } });
    expect(reads()).toBe(true);
  });

  it("a size change that moves the answer is the answer the handler then compares with: the next scroll that agrees with the old one still corrects it", () => {
    const page = mount(useScrollEdge);
    const edge = page.render();
    const scroll = edge.worklet as unknown as (e: ReturnType<typeof event>) => void;
    sizes(edge, 1000);
    scroll(event(200, 1000)); // at the end of a short page: clear
    expect(reads()).toBe(false);
    edge.onContentSizeChange(0, 1600); // the page grows while it sits at its end: under
    expect(reads()).toBe(true);
    scroll(event(800, 1600)); // scrolls to the new end: clear. The handler's last answer was "clear" too, and must not take that for "nothing to say"
    expect(reads()).toBe(false);
    edge.onContentSizeChange(0, 1000); // back to a short page: clear
    expect(reads()).toBe(false);
    scroll(event(0, 1000)); // scrolled up: 200 px of it is below the fold, under the bar
    expect(reads()).toBe(true);
  });

  it("a size change before any scroll reads the page as it is, and the first scroll still reaches JS", () => {
    const page = mount(useScrollEdge);
    const edge = page.render();
    const scroll = edge.worklet as unknown as (e: ReturnType<typeof event>) => void;
    sizes(edge, 3000);
    expect(reads()).toBe(true); // at the top of a long page
    scroll(event(2200, 3000));
    expect(reads()).toBe(false);
    edge.onContentSizeChange(0, 3400); // grows at the end
    expect(reads()).toBe(true);
  });
});

describe("a JS scroller keeps its own offset", () => {
  it("reads a size change with the offset of its last scroll event", () => {
    const page = mount(useBarMeasure);
    const bar = page.render();
    const e = (y: number) => ({ nativeEvent: { contentOffset: { y } } });
    bar.onLayout({ nativeEvent: { layout: { height: 800 } } });
    bar.onContentSizeChange(0, 2400);
    expect(reads()).toBe(true);
    bar.onScroll(e(1600));
    expect(reads()).toBe(false);
    bar.onContentSizeChange(0, 3200);
    expect(reads()).toBe(true);
    bar.onScroll(e(2400));
    expect(reads()).toBe(false);
    bar.onScroll(e(0));
    bar.onContentSizeChange(0, 3100);
    expect(reads()).toBe(true);
  });
});

describe("one writer per field: a late message cannot roll a newer size back", () => {
  const VIEWPORT = 800;
  const event = (y: number, content: number) => ({ contentOffset: { y }, layoutMeasurement: { height: VIEWPORT }, contentSize: { height: content } });

  it("a scroll event that was made before the page grew, and arrives after it, leaves the bar reading the grown page", () => {
    const page = mount(useScrollEdge);
    const edge = page.render();
    const scroll = edge.worklet as unknown as (e: ReturnType<typeof event>) => void;
    edge.onLayout({ nativeEvent: { layout: { height: VIEWPORT } } });
    edge.onContentSizeChange(0, 3000);
    // at the end of the page the UI thread has made this event with the old content height; the page grows (a section expands) and Fabric's content-size event is handled first
    edge.onContentSizeChange(0, 3400);
    scroll(event(2200, 3000));
    expect(reads()).toBe(true); // 3400 - 2200 - 800 left under the bar
  });

  it("the same for a JS scroller, and for a layout that came before the scroll event that carries the old viewport", () => {
    const page = mount(useBarMeasure);
    const bar = page.render();
    bar.onLayout({ nativeEvent: { layout: { height: VIEWPORT } } });
    bar.onContentSizeChange(0, 3000);
    bar.onLayout({ nativeEvent: { layout: { height: 500 } } }); // split screen: a shorter viewport
    bar.onScroll({ nativeEvent: { ...event(2200, 3000) } });
    expect(reads()).toBe(true); // 3000 - 2200 - 500 left under the bar
  });

  it("the answer reaches JS in the order the UI thread made it, whenever the messages are delivered, and only when it changes", () => {
    rt.world.later = true;
    const page = mount(useScrollEdge);
    const edge = page.render();
    const scroll = edge.worklet as unknown as (e: ReturnType<typeof event>) => void;
    let writes = 0;
    const off = useBarClaims.subscribe(() => writes++);
    edge.onLayout({ nativeEvent: { layout: { height: VIEWPORT } } });
    edge.onContentSizeChange(0, 3000); // under
    for (const y of [100, 700, 1500, 2200]) scroll(event(y, 3000)); // to the end: clear
    edge.onContentSizeChange(0, 3400); // grows at the end: under
    scroll(event(2600, 3400)); // on to the new end: clear
    edge.onContentSizeChange(0, 3600); // under again
    expect(rt.world.mail.length).toBe(5); // under, clear, under, clear, under: one message per change, none per scroll event
    for (const deliver of rt.world.mail.splice(0)) deliver();
    expect(reads()).toBe(true);
    expect(writes).toBe(5);
    off();
  });
});

describe("a scroller that replaces another starts from its own position", () => {
  it("rewind puts the bar's offset and the fade back at the top: scrolled to the end, then a new list mounts (the phone's column for the wide layout) with the content still long", () => {
    const page = mount(useScrollEdge);
    const edge = page.render();
    const scroll = edge.worklet as unknown as (e: { contentOffset: { y: number } }) => void;
    edge.onLayout({ nativeEvent: { layout: { height: 800 } } });
    edge.onContentSizeChange(0, 3000);
    scroll({ contentOffset: { y: 2200 } });
    expect(reads()).toBe(false);
    expect(edge.progress.value).toBeGreaterThan(0);
    edge.rewind(); // the new list is at y = 0, and sends no scroll event for it
    expect(reads()).toBe(true);
    expect(edge.progress.value).toBe(0);
  });
});

describe("only Android measures: iOS and web have no bar that reads it", () => {
  it("their scrollers' events write nothing and claim nothing", () => {
    rt.world.os = "ios";
    const page = mount(useScrollEdge);
    const edge = page.render();
    const scroll = edge.worklet as unknown as (e: { contentOffset: { y: number } }) => void;
    let writes = 0;
    const off = useBarClaims.subscribe(() => writes++);
    edge.onLayout({ nativeEvent: { layout: { height: 800 } } });
    edge.onContentSizeChange(0, 3000);
    edge.onScroll({ nativeEvent: { contentOffset: { y: 2200 }, contentSize: { height: 3000 }, layoutMeasurement: { height: 800 } } });
    scroll({ contentOffset: { y: 2200 } });
    edge.rewind();
    expect(writes).toBe(0);
    expect(mine()).toBeUndefined();
    off();
  });

  it("on Android the same events say it", () => {
    const page = mount(useScrollEdge);
    const edge = page.render();
    edge.onLayout({ nativeEvent: { layout: { height: 800 } } });
    edge.onContentSizeChange(0, 3000);
    expect(mine()).toBe(true);
  });
});
