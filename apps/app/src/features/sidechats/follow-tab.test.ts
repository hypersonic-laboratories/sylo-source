/**
 * What a sidebar draws for, by when it was shown. The phone's drawer slides on the UI thread the moment it opens, ahead of any commit from JS, so the sidebar it
 * opens with must already hold the focused tab's own list: a cold start straight into Remote mounted the sidebar before the shell had set the tab, and the open
 * drew the main sidebar and its apps list for the length of the commit (about a second in a busy build), then Remote's sessions.
 *
 * The app's tests have no component renderer, so the hook is run by a small one here: state, refs and the two kinds of effect, drawing again when a state changes
 * (React's own bail-out on the same value), and counting how often it drew.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shell = vi.hoisted(() => {
  type Slot = { kind: "state"; value: unknown } | { kind: "ref"; ref: { current: unknown } } | { kind: "effect"; deps?: unknown[]; cleanup?: unknown };
  const run = {
    slots: [] as Slot[],
    cursor: 0,
    dirty: false,
    renders: 0,
    pending: [] as (() => void)[],
    layout: [] as (() => void)[],
    after: [] as (() => void)[],
  };
  const store = { tab: null as string | null, listeners: new Set<(s: { tab: string | null }) => void>() };
  return { run, store };
});

vi.mock("react", () => {
  const { run } = shell;
  const same = (a?: unknown[], b?: unknown[]) => a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const slot = <T>(make: () => T): T => {
    if (run.cursor >= run.slots.length) run.slots.push(make() as never);
    return run.slots[run.cursor++] as T;
  };
  const useState = <T>(init: T | (() => T)) => {
    const s = slot(() => ({ kind: "state" as const, value: typeof init === "function" ? (init as () => T)() : init }));
    const set = (next: T | ((was: T) => T)) => {
      const value = typeof next === "function" ? (next as (was: T) => T)(s.value as T) : next;
      if (Object.is(value, s.value)) return;
      s.value = value;
      run.dirty = true;
    };
    return [s.value as T, set] as const;
  };
  const useRef = <T>(init: T) => slot(() => ({ kind: "ref" as const, ref: { current: init } })).ref as { current: T };
  const effect = (queue: () => (() => void)[]) => (fn: () => unknown, deps?: unknown[]) => {
    const s = slot(() => ({ kind: "effect" as const, deps: undefined as unknown[] | undefined, cleanup: undefined as unknown, fresh: true }));
    if (!s.fresh && same(s.deps, deps)) return;
    s.fresh = false;
    queue().push(() => {
      if (typeof s.cleanup === "function") s.cleanup();
      s.deps = deps;
      s.cleanup = fn();
    });
  };
  return { useState, useRef, useLayoutEffect: effect(() => run.layout), useEffect: effect(() => run.after) };
});
vi.mock("@/nav/accessory/store", () => ({
  useShell: {
    getState: () => ({ tab: shell.store.tab }),
    subscribe: (fn: (s: { tab: string | null }) => void) => {
      shell.store.listeners.add(fn);
      return () => shell.store.listeners.delete(fn);
    },
  },
}));
vi.mock("@/nav/url-tab", () => ({ currentUrlTab: () => null }));

import { followedTab, useTabWhileShown } from "./follow-tab";

/** Draws the hook for `shown`, then settles: layout effects, a draw again if they set state, and the after-paint effects. */
const mount = () => {
  const { run } = shell;
  let shown = false;
  let out: string | null = null;
  const draw = () => {
    do {
      run.dirty = false;
      run.cursor = 0;
      run.renders++;
      // biome-ignore lint/correctness/useHookAtTopLevel: this small renderer is what calls the hook, as React does
      out = useTabWhileShown(shown);
      const layout = run.layout.splice(0);
      for (const fx of layout) fx();
    } while (run.dirty);
    for (const fx of run.after.splice(0)) fx();
    if (run.dirty) draw();
  };
  draw();
  return {
    get tab() {
      return out;
    },
    show(next: boolean) {
      shown = next;
      draw();
    },
    /** Time passes (the sidebar's closing is over after `CLOSING`). */
    wait(ms: number) {
      vi.advanceTimersByTime(ms);
      if (run.dirty) draw();
    },
    /** The shell sets the focused tab. */
    focus(tab: string | null) {
      shell.store.tab = tab;
      for (const fn of [...shell.store.listeners]) fn({ tab });
      if (run.dirty) draw();
    },
  };
};

beforeEach(() => {
  const { run, store } = shell;
  run.slots = [];
  run.cursor = 0;
  run.renders = 0;
  run.layout = [];
  run.after = [];
  store.tab = null;
  store.listeners.clear();
});
afterEach(() => vi.useRealTimers());

describe("followedTab", () => {
  it("follows every switch while shown", () => {
    expect(followedTab("chat", "library", true)).toBe("library");
    expect(followedTab(null, "remote", true)).toBe("remote");
  });

  it("a closed sidebar follows a switch to or from a tab that keeps its own list", () => {
    expect(followedTab(null, "remote", false)).toBe("remote");
    expect(followedTab("chat", "remote", false)).toBe("remote");
    expect(followedTab("remote", "chat", false)).toBe("chat");
  });

  it("and holds still between tabs that share the chats' sidebar, and on the same one again", () => {
    expect(followedTab("chat", "library", false)).toBe("chat");
    expect(followedTab(null, "chat", false)).toBeNull();
    expect(followedTab("remote", "remote", false)).toBe("remote");
  });
});

describe("a closed sidebar", () => {
  it("holds Remote's tab before the drawer opens: a cold start into Remote sets the tab after the sidebar mounted", () => {
    const sidebar = mount();
    expect(sidebar.tab).toBeNull();
    sidebar.focus("remote");
    // the open has not started: the sidebar it will open with is already Remote's
    expect(sidebar.tab).toBe("remote");
    sidebar.show(true);
    expect(sidebar.tab).toBe("remote");
  });

  it("is the app's own again after a switch away and back", () => {
    const sidebar = mount();
    sidebar.focus("remote");
    sidebar.focus("chat");
    expect(sidebar.tab).toBe("chat");
    sidebar.focus("remote");
    expect(sidebar.tab).toBe("remote");
  });

  it("does not draw again on a switch between tabs that share the chats' sidebar, and draws once for one that changes it", () => {
    const sidebar = mount();
    sidebar.focus("chat");
    const base = shell.run.renders;
    for (const tab of ["library", "chat", "library", "chat"]) sidebar.focus(tab);
    expect(shell.run.renders).toBe(base);
    sidebar.focus("remote");
    expect(shell.run.renders).toBe(base + 1);
  });

  it("catches the highlighted tab up as it opens", () => {
    const sidebar = mount();
    sidebar.focus("chat");
    sidebar.focus("library");
    // the main chat's sidebar throughout: nothing was drawn for the switches
    expect(sidebar.tab).toBeNull();
    sidebar.show(true);
    expect(sidebar.tab).toBe("library");
  });
});

describe("a sidebar on screen", () => {
  it("follows every switch, and for as long as it closes", () => {
    vi.useFakeTimers();
    const sidebar = mount();
    sidebar.show(true);
    sidebar.focus("library");
    expect(sidebar.tab).toBe("library");
    sidebar.show(false);
    sidebar.focus("chat");
    expect(sidebar.tab).toBe("chat");
    sidebar.wait(1000);
    sidebar.focus("library");
    expect(sidebar.tab).toBe("chat");
  });
});
