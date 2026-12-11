// The hook itself, run: a few lines of React's hooks stand in for a renderer (none is installed), so what the hook does over time, with the clock in hand,
// is what is asserted, not what its source says.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const react = vi.hoisted(() => {
  const state = {
    slots: [] as unknown[],
    cursor: 0,
    dirty: false,
    effects: [] as { deps: readonly unknown[] | undefined; cleanup: unknown }[],
    queued: [] as (() => void)[],
  };
  const same = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) =>
    a !== undefined && b !== undefined && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  return {
    state,
    useRef: <T>(init: T) => {
      const at = state.cursor++;
      if (!(at in state.slots)) state.slots[at] = { current: init };
      return state.slots[at] as { current: T };
    },
    useState: <T>(init: T) => {
      const at = state.cursor++;
      if (!(at in state.slots)) state.slots[at] = init;
      const set = (next: T | ((was: T) => T)) => {
        const value = typeof next === "function" ? (next as (was: T) => T)(state.slots[at] as T) : next;
        if (!Object.is(value, state.slots[at])) {
          state.slots[at] = value;
          state.dirty = true;
        }
      };
      return [state.slots[at] as T, set] as const;
    },
    useCallback: <T>(fn: T, deps: readonly unknown[]) => {
      const at = state.cursor++;
      const held = state.slots[at] as { fn: T; deps: readonly unknown[] } | undefined;
      if (held !== undefined && same(held.deps, deps)) return held.fn;
      state.slots[at] = { fn, deps };
      return fn;
    },
    useEffect: (fn: () => unknown, deps?: readonly unknown[]) => {
      const at = state.cursor++;
      const held = state.effects[at];
      if (held !== undefined && same(held.deps, deps)) return;
      state.queued.push(() => {
        if (typeof held?.cleanup === "function") held.cleanup();
        state.effects[at] = { deps, cleanup: fn() };
      });
    },
  };
});

vi.mock("react", async (original) => {
  const real = await original<typeof import("react")>();
  const hooks = { useRef: react.useRef, useState: react.useState, useCallback: react.useCallback, useEffect: react.useEffect };
  return { ...real, ...hooks, default: { ...real, ...hooks } };
});

import { CHAIN_AFTER_MS, RETRY_AFTER_MS, useEarlier } from "./useEarlier";

type Opts = Parameters<typeof useEarlier>[1];
const ids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `row-${from + i}` }));

/** Renders until nothing asks for another render, running the effects after each. */
function mount(rows: () => { id: string }[], opts: () => Opts) {
  let out!: ReturnType<typeof useEarlier>;
  const render = () => {
    for (let pass = 0; pass < 30; pass += 1) {
      react.state.cursor = 0;
      react.state.dirty = false;
      // biome-ignore lint/correctness/useHookAtTopLevel: the stand-in renderer calls the hook once per pass, by design
      out = useEarlier(rows(), opts());
      const queued = react.state.queued.splice(0);
      for (const run of queued) run();
      if (!react.state.dirty && react.state.queued.length === 0) return;
    }
    throw new Error("does not settle");
  };
  render();
  return {
    get now() {
      return out;
    },
    render,
    /** Moves the clock, then draws what the timers asked to be drawn. */
    async tick(ms: number) {
      await vi.advanceTimersByTimeAsync(ms);
      render();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  react.state.slots = [];
  react.state.effects = [];
  react.state.queued = [];
  react.state.cursor = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the place kept while a page lands", () => {
  it("holds until the last of its rows is measured, then a tail, however long after the page was read that is", async () => {
    let paging = true;
    let held = false;
    const hook = mount(
      () => ids(60),
      () => ({ thread: "t", hasEarlier: true, paging, held, showEarlier: async () => true }),
    );
    expect(hook.now.keepPlace).toBe(true);
    // the page has been read; its rows are measured off screen for much longer than the tail
    paging = false;
    held = true;
    hook.render();
    await hook.tick(600);
    expect(hook.now.keepPlace).toBe(true);
    // the last of them enters: the tail starts here, not when the read ended
    held = false;
    hook.render();
    expect(hook.now.keepPlace).toBe(true);
    await hook.tick(100);
    expect(hook.now.keepPlace).toBe(true);
    await hook.tick(200);
    expect(hook.now.keepPlace).toBe(false);
  });
});

describe("asking for the page above", () => {
  const base = { thread: "t", hasEarlier: true, paging: false, held: false };

  it("a list that does not fill its viewport asks at once, and again as each page lands while it still does not fill, one in flight", async () => {
    let rows = ids(5);
    const asked: number[] = [];
    let resolve: (added: boolean) => void = () => {};
    const showEarlier = () => {
      asked.push(rows.length);
      return new Promise<boolean>((done) => {
        resolve = done;
      });
    };
    const hook = mount(
      () => rows,
      () => ({ ...base, showEarlier }),
    );
    hook.now.onVisibleIdsChange(rows.map((row) => row.id));
    expect(asked).toEqual([5]);
    // one in flight: more reports of the same rows ask for nothing
    hook.now.onVisibleIdsChange(rows.map((row) => row.id));
    expect(asked).toEqual([5]);
    // the page lands, 5 more rows, still all on screen: the next is asked for
    rows = [...ids(5, 100), ...rows];
    resolve(true);
    await hook.tick(1);
    hook.now.onVisibleIdsChange(rows.map((row) => row.id));
    await hook.tick(CHAIN_AFTER_MS + 30);
    expect(asked).toEqual([5, 10]);
    // the list now fills: only the rows near the top ask, and these are not
    resolve(true);
    rows = [...ids(80, 200), ...rows];
    await hook.tick(CHAIN_AFTER_MS + 30);
    hook.now.onVisibleIdsChange(rows.slice(-8).map((row) => row.id));
    await hook.tick(CHAIN_AFTER_MS + 30);
    expect(asked).toEqual([5, 10]);
  });

  it("keeps a page of rows read above the reader: the page above is asked for a page's rows before the first row, not two screens", async () => {
    // the first page held 30 rows; a page of 30 has entered above them
    let rows = ids(30, 30);
    const asked: number[] = [];
    const showEarlier = async () => {
      asked.push(rows.length);
      return true;
    };
    const hook = mount(
      () => rows,
      () => ({ ...base, placed: true, showEarlier }),
    );
    rows = ids(60);
    hook.render();
    await hook.tick(CHAIN_AFTER_MS + 30);
    asked.length = 0;
    // 10 rows in view from row 31: 31 rows lie above, a page's worth is 30
    hook.now.onVisibleIdsChange(ids(10, 31).map((row) => row.id));
    expect(asked).toEqual([]);
    // from row 30 it is within a page of the first row, where two screens (20 rows) would not ask yet
    hook.now.onVisibleIdsChange(ids(10, 30).map((row) => row.id));
    expect(asked).toEqual([60]);
  });

  it("a page that did not come is not asked for in a tight loop, and a read that throws never leaves the hook stuck", async () => {
    const rows = ids(5);
    let calls = 0;
    const showEarlier = async () => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      return true;
    };
    const hook = mount(
      () => rows,
      () => ({ ...base, showEarlier }),
    );
    hook.now.onVisibleIdsChange(rows.map((row) => row.id));
    await hook.tick(1);
    expect(calls).toBe(1);
    hook.now.onVisibleIdsChange(rows.map((row) => row.id));
    expect(calls).toBe(1);
    await hook.tick(RETRY_AFTER_MS + 100);
    hook.now.onVisibleIdsChange(rows.map((row) => row.id));
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("says a page that did not come while it waits, and that the reader is at the top only while the first row is in view", async () => {
    const rows = ids(5);
    let calls = 0;
    const showEarlier = async () => {
      calls += 1;
      return calls > 1;
    };
    const hook = mount(
      () => rows,
      () => ({ ...base, showEarlier }),
    );
    expect(hook.now.atTop).toBe(false);
    hook.now.onVisibleIdsChange(rows.map((row) => row.id));
    hook.render();
    expect(hook.now.atTop).toBe(true);
    await hook.tick(1);
    // the first page did not come: the top says so until the next one does
    expect(hook.now.failing).toBe(true);
    await hook.tick(RETRY_AFTER_MS + 100);
    hook.now.onVisibleIdsChange(rows.map((row) => row.id));
    await hook.tick(1);
    expect(hook.now.failing).toBe(false);
    // scrolled away from the first row, the top has nothing to say
    hook.now.onVisibleIdsChange(["row-4"]);
    hook.render();
    expect(hook.now.atTop).toBe(false);
  });
});
