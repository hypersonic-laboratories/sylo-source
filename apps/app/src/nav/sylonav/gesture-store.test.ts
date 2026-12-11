import { describe, expect, it, vi } from "vitest";

import { createGestureStore } from "./gesture-store";

function rig(first: number) {
  let strip = first;
  const refreshes: Array<() => void> = [];
  const stops = { watch: vi.fn(), later: vi.fn() };
  const store = createGestureStore(
    () => strip,
    (refresh) => {
      refreshes.push(refresh);
      return stops.watch;
    },
    (refresh) => {
      refreshes.push(refresh);
      return stops.later;
    },
  );
  return {
    store,
    stops,
    set: (v: number) => {
      strip = v;
    },
    tick: () => {
      for (const r of refreshes) r();
    },
  };
}

describe("the shared gesture strip", () => {
  it("tells every listener once when the reading changes, and not when it does not", () => {
    const { store, set, tick } = rig(0);
    const a = vi.fn();
    const b = vi.fn();
    store.subscribe(a);
    store.subscribe(b);
    tick();
    expect(a).not.toHaveBeenCalled();
    set(32);
    tick();
    tick();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(store.get()).toBe(32);
  });

  it("watches only while someone listens, and one watch serves them all", () => {
    const { store, stops } = rig(0);
    const off1 = store.subscribe(() => {});
    const off2 = store.subscribe(() => {});
    off1();
    expect(stops.watch).not.toHaveBeenCalled();
    off2();
    expect(stops.watch).toHaveBeenCalledTimes(1);
    expect(stops.later).toHaveBeenCalledTimes(1);
  });

  it("reads when the first listener arrives (the window may have its insets by then)", () => {
    const { store, set } = rig(0);
    set(24);
    const l = vi.fn();
    store.subscribe(l);
    expect(store.get()).toBe(24);
    expect(l).toHaveBeenCalledTimes(1);
  });
});
