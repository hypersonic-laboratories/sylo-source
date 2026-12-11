import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadingPlace } from "./place-keeper";
import type { PlaceEvent, PlaceHandle, PlaceKeeperOptions } from "./usePlaceKeeper";

// The hook run as Chat runs it, with React and React Native stood in for and a fake list: D7 of the reading place (owner-fontscale-4), a text size
// changing while a reply streams under a reader who follows the end, with the keyboard up. The list is a handle that records what the keeper asks of it.

const world = vi.hoisted(() => ({
  epoch: 0,
  refs: [] as { current: unknown }[],
  at: 0,
  effects: [] as { deps?: unknown[]; cleanup?: () => void }[],
  fx: 0,
}));

vi.mock("react", () => ({
  useRef: (init: unknown) => {
    const i = world.at++;
    world.refs[i] ??= { current: init };
    return world.refs[i];
  },
  useLayoutEffect: (fn: () => undefined | (() => void), deps?: unknown[]) => runEffect(fn, deps),
  useEffect: (fn: () => undefined | (() => void), deps?: unknown[]) => runEffect(fn, deps),
}));
function runEffect(fn: () => undefined | (() => void), deps?: unknown[]): void {
  const i = world.fx++;
  const before = world.effects[i];
  if (before && deps && before.deps && deps.length === before.deps.length && deps.every((d, k) => Object.is(d, before.deps?.[k]))) return;
  const cleanup = fn();
  world.effects[i] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
}
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("@/design/useReducedMotion", () => ({ useScreenFocused: () => true }));
vi.mock("../useLayoutKey", () => ({ useLayoutKey: () => world.epoch }));

import { usePlaceKeeper } from "./usePlaceKeeper";

const END: ReadingPlace = { kind: "end" };

type Fake = PlaceHandle & {
  place: ReadingPlace | null;
  held: ReadingPlace | null;
  holds: ReadingPlace[];
  /** For each hold the keeper asked: whether it said the layout itself changed (the place then keeps its line in the row, not its px). */
  relayouts: boolean[];
  emit: (event: PlaceEvent, detail?: number) => void;
  cleared: number;
  /** What the keeper asked of the list, in order: a scroll in flight is ended before a place is read or held. */
  calls: string[];
};

function fakeList(): Fake {
  const listeners = new Set<(e: PlaceEvent, detail?: number) => void>();
  const list: Fake = {
    place: null,
    held: null,
    holds: [],
    relayouts: [],
    cleared: 0,
    calls: [],
    getPlace: () => {
      list.calls.push("getPlace");
      return list.place;
    },
    supersedeScroll: () => {
      list.calls.push("supersedeScroll");
    },
    holdPlace: (p, options) => {
      list.calls.push("holdPlace");
      list.held = p;
      list.holds.push(p);
      list.relayouts.push(options?.relayout === true);
    },
    releasePlace: () => {
      list.held = null;
    },
    listenPlace: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    clearCaches: () => {
      list.cleared++;
    },
    emit: (e, detail) => {
      for (const l of [...listeners]) l(e, detail);
    },
  };
  return list;
}

/** Mounts the hook against a list and returns the way to render it again (the epoch moved, a state changed). */
function mount(list: Fake, options: PlaceKeeperOptions) {
  world.refs = [];
  world.effects = [];
  world.epoch = 0;
  const handle = { current: list as PlaceHandle | null };
  const opts = { current: options as PlaceKeeperOptions | null };
  const render = () => {
    world.at = 0;
    world.fx = 0;
    return usePlaceKeeper(handle, undefined, opts);
  };
  const api = render();
  return { api, render };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a chat that follows its end is the follower's, never a hold's (D7: a text size changing while a reply streams)", () => {
  /** A send, then a reply that grows every 40 ms with the follower scrolling each time, but for one 250 ms pause in which the list sits a few px short of the end. */
  function streamWithAPause(list: Fake, api: { scrollRequest(): void }) {
    api.scrollRequest();
    for (let t = 0; t < 600; t += 40) {
      list.emit("rows");
      list.emit("scroll");
      vi.advanceTimersByTime(40);
    }
    list.place = { kind: "row", key: "reply", into: 310, before: "you", after: undefined };
    vi.advanceTimersByTime(250);
  }

  it("holds nothing while the owner says it moves the list (a pin that follows the end), and the rows are measured again", () => {
    const list = fakeList();
    const { api, render } = mount(list, { canHold: () => false });
    streamWithAPause(list, api);
    world.epoch = 1;
    render();
    expect(list.holds).toEqual([]);
    expect(list.cleared).toBe(1);
  });

  it("never holds the end, whatever was sampled while the reader was at it", () => {
    const list = fakeList();
    list.place = END;
    const { api, render } = mount(list, { canHold: () => true, ownsEnd: true });
    api.scrollRequest();
    vi.advanceTimersByTime(300);
    // the reader leaves the end by one wheel notch; the composer then collapses within the rest quiet time of the keeper
    list.place = { kind: "row", key: "reply", into: 310, before: "you", after: undefined };
    list.emit("scroll");
    vi.advanceTimersByTime(150);
    world.epoch = 1;
    render();
    list.emit("viewport");
    list.emit("viewport");
    expect(list.holds.length).toBeGreaterThan(0);
    expect(list.holds.every((held) => held.kind === "row")).toBe(true);
  });

  it("nothing is held rather than the end when the list swallowed the reader's scroll and still reads the end (pinwin-0.8 rep 6 of fix-11)", () => {
    const list = fakeList();
    list.place = END;
    const { render } = mount(list, { canHold: () => true, ownsEnd: true });
    vi.advanceTimersByTime(700);
    world.epoch = 1;
    render();
    list.emit("viewport");
    expect(list.holds).toEqual([]);
  });

  it("a scroll that is not a drag is a move of the list: the place recorded before it is not held after it (the end of a pinned list, then one wheel notch)", () => {
    const list = fakeList();
    list.place = END;
    mount(list, { canHold: () => true, ownsEnd: true });
    vi.advanceTimersByTime(700);
    const row: ReadingPlace = { kind: "row", key: "reply", into: 256, before: undefined, after: undefined };
    list.place = row;
    list.emit("scroll");
    list.emit("viewport");
    expect(list.holds).toEqual([row]);
  });

  it("a reader who scrolls a row place away (a wheel notch, a key) and whose list changes within the rest's quiet time is held where they are, not where they were (review 4, M3)", () => {
    const list = fakeList();
    const was: ReadingPlace = { kind: "row", key: "older", into: 20, before: undefined, after: "newer" };
    list.place = was;
    mount(list, { canHold: () => true });
    // at rest on a row: recorded
    vi.advanceTimersByTime(700);
    // a notch moves the list to another row (no drag, no session open: the keeper hears a plain scroll), then the composer collapses before the list is still again
    const now: ReadingPlace = { kind: "row", key: "newer", into: 4, before: "older", after: undefined };
    list.place = now;
    list.emit("scroll");
    vi.advanceTimersByTime(100);
    list.emit("viewport");
    expect(list.holds).toEqual([now]);
    expect(list.holds).not.toContainEqual(was);
  });

  it("the same notch, once the list has been still for the rest's quiet time, is recorded again and held", () => {
    const list = fakeList();
    list.place = { kind: "row", key: "older", into: 20, before: undefined, after: "newer" };
    mount(list, { canHold: () => true });
    vi.advanceTimersByTime(700);
    const now: ReadingPlace = { kind: "row", key: "newer", into: 4, before: "older", after: undefined };
    list.place = now;
    list.emit("scroll");
    vi.advanceTimersByTime(400);
    list.emit("viewport");
    expect(list.holds).toEqual([now]);
  });

  it("lets go of a session the list says was taken (a notch while the hold is on), and does not hold the place again on the next change", () => {
    const list = fakeList();
    const row: ReadingPlace = { kind: "row", key: "older", into: 20, before: undefined, after: "newer" };
    list.place = row;
    mount(list, { canHold: () => true, ownsEnd: true });
    vi.advanceTimersByTime(700);
    list.emit("viewport");
    expect(list.holds).toEqual([row]);
    // the reader scrolls: the list released its hold and says so
    list.held = null;
    list.place = { kind: "row", key: "older", into: 300, before: undefined, after: "newer" };
    list.emit("taken");
    vi.advanceTimersByTime(150);
    list.emit("padding");
    expect(list.holds).toEqual([row, { kind: "row", key: "older", into: 300, before: undefined, after: "newer" }]);
  });

  it("a reader who is reading a row (not following) holds the row", () => {
    const list = fakeList();
    const row: ReadingPlace = { kind: "row", key: "older", into: 20, before: undefined, after: "newer" };
    list.place = row;
    const { render } = mount(list, { canHold: () => true });
    vi.advanceTimersByTime(700);
    world.epoch = 1;
    render();
    expect(list.holds[0]).toEqual(row);
  });

  it("a list whose owner gives no options holds the row", () => {
    const list = fakeList();
    const row: ReadingPlace = { kind: "row", key: "older", into: 20, before: undefined, after: "newer" };
    list.place = row;
    const { render } = mount(list, { canHold: () => true });
    vi.advanceTimersByTime(700);
    world.epoch = 1;
    render();
    expect(list.holds[0]).toEqual(row);
  });
});

describe("a change heard before the list has been still since the app scrolled it (D8: a size change in the middle of a reply, keyboard down)", () => {
  const row: ReadingPlace = { kind: "row", key: "older", into: 30, before: undefined, after: "newer" };

  /** The app scrolled the list (a send), and a reply keeps it moving: every scroll event pushes the rest timer back, so the place is never read again. */
  function replyKeepsScrolling(list: Fake, api: { scrollRequest(): void }) {
    api.scrollRequest();
    for (let t = 0; t < 400; t += 40) {
      list.emit("scroll");
      vi.advanceTimersByTime(40);
    }
  }

  it("holds the place the list is at now, not nothing (a session that held nothing left a blank transcript)", () => {
    const list = fakeList();
    const { api, render } = mount(list, { canHold: () => true });
    replyKeepsScrolling(list, api);
    list.place = row;
    world.epoch = 1;
    render();
    expect(list.holds).toEqual([row]);
    expect(list.cleared).toBe(1);
  });

  it("the place it read is held through the whole session, and a later reading of the list does not replace it", () => {
    const list = fakeList();
    const { api, render } = mount(list, { canHold: () => true });
    replyKeepsScrolling(list, api);
    list.place = row;
    world.epoch = 1;
    render();
    list.place = { kind: "row", key: "wreckage", into: 900 };
    list.emit("padding");
    list.emit("viewport");
    expect(list.holds.every((held) => held === row)).toBe(true);
    expect(list.held).toEqual(row);
  });

  it("a list that cannot say where it is (not laid out yet) holds nothing", () => {
    const list = fakeList();
    const { api, render } = mount(list, { canHold: () => true });
    replyKeepsScrolling(list, api);
    list.place = null;
    world.epoch = 1;
    render();
    expect(list.holds).toEqual([]);
  });

  it("a place sampled at rest is still the one held (the read of the list is the last resort)", () => {
    const list = fakeList();
    list.place = row;
    const { render } = mount(list, { canHold: () => true });
    vi.advanceTimersByTime(700);
    list.place = { kind: "row", key: "moved-since", into: 1 };
    world.epoch = 1;
    render();
    expect(list.holds).toEqual([row]);
  });
});

describe("the layout changes while the owner's own mover has the list (D8: a send's spring, and a text size heard in its window)", () => {
  it("ends the mover when the owner can, and then holds the place the list reads: nothing held left the list to the spring and its own correction", () => {
    const list = fakeList();
    list.place = { kind: "row", key: "reply", into: 40, before: undefined, after: undefined };
    let moving = true;
    const { render } = mount(list, {
      canHold: () => !moving,
      takeOver: () => {
        moving = false;
      },
    });
    world.epoch = 1;
    render();
    expect(moving).toBe(false);
    expect(list.holds).toEqual([{ kind: "row", key: "reply", into: 40, before: undefined, after: undefined }]);
    expect(list.cleared).toBe(1);
  });

  it("asks only for a change of the layout itself: a padding or a viewport change in the window (the composer closing after a send) leaves the mover be", () => {
    const list = fakeList();
    let taken = 0;
    mount(list, {
      canHold: () => false,
      takeOver: () => {
        taken++;
      },
    });
    list.emit("padding");
    list.emit("viewport");
    list.emit("header");
    expect(taken).toBe(0);
    expect(list.holds).toEqual([]);
  });

  it("a mover that cannot end (the keyboard's ride) still holds nothing, and the rows are measured again", () => {
    const list = fakeList();
    const { render } = mount(list, { canHold: () => false, takeOver: () => {} });
    world.epoch = 1;
    render();
    expect(list.holds).toEqual([]);
    expect(list.cleared).toBe(1);
  });

  it("an owner with no takeOver is as before", () => {
    const list = fakeList();
    const { render } = mount(list, { canHold: () => false });
    world.epoch = 1;
    render();
    expect(list.holds).toEqual([]);
  });
});

describe("a scroll the app has in flight when the layout itself changes (D8)", () => {
  it("is ended before a place is read or held, so the hold applies to a list that is not parked behind it", () => {
    const list = fakeList();
    list.place = { kind: "row", key: "reply", into: 40, before: undefined, after: undefined };
    const { render } = mount(list, { canHold: () => true });
    world.epoch = 1;
    render();
    expect(list.calls.indexOf("supersedeScroll")).toBe(0);
    expect(list.calls.indexOf("supersedeScroll")).toBeLessThan(list.calls.indexOf("getPlace"));
    expect(list.calls.indexOf("supersedeScroll")).toBeLessThan(list.calls.indexOf("holdPlace"));
  });

  it("is ended too when the owner moves the list itself and nothing is held (the send's window, the keyboard's ride)", () => {
    const list = fakeList();
    const { render } = mount(list, { canHold: () => false });
    world.epoch = 1;
    render();
    expect(list.calls).toContain("supersedeScroll");
    expect(list.holds).toEqual([]);
  });

  it("is left alone by a change that is not the layout itself (a padding, a viewport, a header, rows): the app still means it", () => {
    const list = fakeList();
    mount(list, { canHold: () => true });
    for (const event of ["padding", "viewport", "header", "rows"] as const) list.emit(event);
    expect(list.calls).not.toContain("supersedeScroll");
  });

  it("is ended once per change of the epoch", () => {
    const list = fakeList();
    const { render } = mount(list, { canHold: () => true });
    world.epoch = 1;
    render();
    world.epoch = 2;
    render();
    expect(list.calls.filter((c) => c === "supersedeScroll")).toHaveLength(2);
  });
});

describe("a reader who flicked the list away (the list is still moving under a fling when a padding changes)", () => {
  const row: ReadingPlace = { kind: "row", key: "older", into: 30, before: undefined, after: undefined };

  it("is not taken back: nothing is held from a place read while the person still has the list", () => {
    const list = fakeList();
    mount(list, { canHold: () => true });
    // the list was at the end (the hold of a size change put it there); the person flicks it away
    list.place = END;
    list.emit("dragbegin");
    list.emit("dragend");
    list.emit("momentum");
    vi.advanceTimersByTime(150);
    // a padding changes (the composer) while the fling is on: the place a read gives now is the stale one of the hold
    list.emit("padding");
    expect(list.holds).toEqual([]);
  });

  it("is not taken back after a pause under the finger: the list is not at rest while a finger is on it", () => {
    const list = fakeList();
    mount(list, { canHold: () => true });
    list.place = END;
    list.emit("dragbegin");
    // the finger rests on the list for longer than the list is still before it counts as at rest: no scroll event comes
    vi.advanceTimersByTime(600);
    list.place = row;
    list.emit("dragend");
    list.emit("momentum");
    vi.advanceTimersByTime(150);
    list.emit("padding");
    expect(list.holds).toEqual([]);
  });

  it("holds again once the list has been still: the next change reads the place of the list where the person left it", () => {
    const list = fakeList();
    mount(list, { canHold: () => true });
    list.emit("dragbegin");
    list.emit("dragend");
    list.emit("momentum");
    vi.advanceTimersByTime(250);
    // no rest place could be read when the list came to rest (the list could not say): the change reads it now
    list.place = row;
    list.emit("padding");
    expect(list.holds).toEqual([row]);
  });

  it("still re-measures the rows when a change of the layout itself comes under a finger, and holds nothing", () => {
    const list = fakeList();
    const { render } = mount(list, { canHold: () => true });
    list.emit("dragbegin");
    world.epoch = 1;
    render();
    expect(list.holds).toEqual([]);
    expect(list.cleared).toBe(1);
  });

  it.each(["api", "event"] as const)(
    "an app scroll (a send), by the app's request or by the list's event (%s), is not the person: a change after it still reads the place now",
    (how) => {
      const list = fakeList();
      const { api } = mount(list, { canHold: () => true });
      list.emit("dragbegin");
      if (how === "api") api.scrollRequest();
      else list.emit("scrollrequest");
      list.place = { kind: "row", key: "reply", into: 12, before: undefined, after: undefined };
      list.emit("padding");
      expect(list.holds).toEqual([{ kind: "row", key: "reply", into: 12, before: undefined, after: undefined }]);
    },
  );
});

describe("a reader on a line of a tall row, through a change of the text size (a failing reader run at 2.0)", () => {
  /** The list at rest 559 px into a reply that was 590 px tall: the tail of it, with the message and the new reply just below. */
  function readerAtTheTail() {
    const list = fakeList();
    list.place = { kind: "row", key: "reply", into: 559, size: 590, before: undefined, after: "you" };
    const mounted = mount(list, { canHold: () => true });
    vi.advanceTimersByTime(1000);
    return { list, ...mounted };
  }

  it("holds the place the reader was at, with the height the row was, and says the layout itself changed so that the list keeps the line", () => {
    const { list, render } = readerAtTheTail();
    world.epoch = 1;
    render();
    expect(list.holds[0]).toEqual({ kind: "row", key: "reply", into: 559, size: 590, before: undefined, after: "you" });
    expect(list.relayouts[0]).toBe(true);
  });

  it("says so only for the layout: a row measured, a padding or a viewport in the same session hold the same place and are not a change of its height", () => {
    const { list, render } = readerAtTheTail();
    world.epoch = 1;
    render();
    list.emit("rows");
    list.emit("padding");
    list.emit("viewport");
    expect(list.relayouts).toEqual([true, false, false, false]);
  });

  it("is not asked for when nothing about the layout changed (the keyboard's room under the rows, a reply growing)", () => {
    const { list } = readerAtTheTail();
    list.emit("viewport");
    list.emit("padding");
    list.emit("rows");
    expect(list.relayouts.every((r) => !r)).toBe(true);
  });
});

describe("a shift of the list's own (it moves its offset to keep the reader's place)", () => {
  it("is handed to the owner with its size, and the keeper does nothing else with it: no hold, no read, no measuring again", () => {
    const list = fakeList();
    const shifts: number[] = [];
    // a list the keeper could hold (it may hold, and it has a place to hold): a layout cause would open a hold on it
    list.place = { kind: "row", key: "reply", into: 310, before: "you", after: undefined };
    mount(list, { ownsEnd: true, canHold: () => true, onShift: (d) => shifts.push(d) });
    vi.advanceTimersByTime(1000);
    const before = { calls: [...list.calls], holds: list.holds.length, cleared: list.cleared };
    list.emit("keepshift", -18);
    list.emit("keepshift", 4.5);
    expect(shifts).toEqual([-18, 4.5]);
    vi.advanceTimersByTime(1000);
    expect(list.calls).toEqual(before.calls);
    expect(list.holds.length).toBe(before.holds);
    expect(list.cleared).toBe(before.cleared);
  });
  it("a list that fits its window when it opens holds nothing when its rows arrive after a header change: it stays at the top", () => {
    const list = fakeList();
    list.place = END;
    mount(list, { ownsEnd: true });
    vi.advanceTimersByTime(700);
    list.emit("header");
    list.emit("data");
    list.emit("viewport");
    expect(list.holds).toEqual([]);
  });
  it("a shift with no size, or an owner that does not listen, is nothing", () => {
    const list = fakeList();
    mount(list, { ownsEnd: true });
    expect(() => {
      list.emit("keepshift", 3);
      list.emit("keepshift");
    }).not.toThrow();
  });
});
