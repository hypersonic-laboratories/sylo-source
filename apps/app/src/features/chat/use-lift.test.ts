// Drives the real useLift hook (the wiring Composer's Trailing uses) with a minimal hook runner in place of React, so deleting its timer fails here.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mode } from "./composer-rules";
import { LIFT_MS, RETURN_MS } from "./slot-look";

type Effect = { deps: readonly unknown[] | undefined; cleanup?: (() => void) | undefined };
const rig = vi.hoisted(() => ({
  slots: [] as unknown[],
  effects: [] as { run: () => (() => void) | undefined; deps: readonly unknown[] | undefined }[],
  index: 0,
  rerender: () => {},
}));

vi.mock("react", () => ({
  useState: (init: unknown) => {
    const i = rig.index++;
    if (!(i in rig.slots)) rig.slots[i] = init;
    const set = (v: unknown) => {
      const next = typeof v === "function" ? (v as (x: unknown) => unknown)(rig.slots[i]) : v;
      if (Object.is(next, rig.slots[i])) return;
      rig.slots[i] = next;
      rig.rerender();
    };
    return [rig.slots[i], set];
  },
  useRef: (init: unknown) => {
    const i = rig.index++;
    if (!(i in rig.slots)) rig.slots[i] = { current: init };
    return rig.slots[i];
  },
  useEffect: (run: () => (() => void) | undefined, deps?: readonly unknown[]) => {
    rig.effects[rig.index++] = { run, deps };
  },
}));

const { useLift } = await import("./use-lift");

/** Renders the hook like React does: after each render, effects whose deps changed clean up the last one and run again. */
function mount(initial: { mode: Mode; reduced: boolean }) {
  let props = initial;
  let result!: ReturnType<typeof useLift>;
  const live: Effect[] = [];
  const render = () => {
    rig.index = 0;
    rig.effects = [];
    result = useLift(props.mode, props.reduced);
    rig.effects.forEach(({ run, deps }, i) => {
      const prev = live[i];
      const same = prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, k) => Object.is(d, prev.deps?.[k]));
      if (same) return;
      if (prev && typeof prev.cleanup === "function") prev.cleanup();
      live[i] = { deps, cleanup: run() };
    });
  };
  rig.slots = [];
  rig.rerender = render;
  render();
  return {
    get lifted() {
      return result.lifted;
    },
    press: () => result.lift(),
    setMode: (mode: Mode) => {
      props = { ...props, mode };
      render();
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useLift", () => {
  it("brings the arrow back after a send that changed nothing (words held): the bug was that only a later mode change did", () => {
    const h = mount({ mode: "send", reduced: false });
    h.press();
    expect(h.lifted).toBe(true);
    vi.advanceTimersByTime(LIFT_MS - 1);
    expect(h.lifted).toBe(true);
    vi.advanceTimersByTime(1);
    expect(h.lifted).toBe(false);
  });

  it("holds a quiet send's arrow away until the return, and works out what is left when the mode changes", () => {
    const h = mount({ mode: "send", reduced: false });
    h.press();
    vi.advanceTimersByTime(50);
    h.setMode("idle");
    vi.advanceTimersByTime(RETURN_MS - 51);
    expect(h.lifted).toBe(true);
    vi.advanceTimersByTime(1);
    expect(h.lifted).toBe(false);
  });

  it("starts the clock over on a second press during the lift", () => {
    const h = mount({ mode: "send", reduced: false });
    h.press();
    vi.advanceTimersByTime(100);
    h.press();
    vi.advanceTimersByTime(LIFT_MS - 1);
    expect(h.lifted).toBe(true);
    vi.advanceTimersByTime(1);
    expect(h.lifted).toBe(false);
  });

  it("does not lift at all under Reduce Motion", () => {
    const h = mount({ mode: "send", reduced: true });
    h.press();
    expect(h.lifted).toBe(false);
  });
});
