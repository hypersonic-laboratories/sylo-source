// The move in's last step: the window stays until the chat answers your Sylo on this computer (its chain names the computer, a channel to it
// is open, `hello` answered and the sync over), goes once it does, and says so past the bound with a way on, never an endless spinner.
import { homeStates } from "@sylo/protocol/client/home";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { thisComputer } from "../../../core/home/copy.ts";
import { MOVE_STEPS, type MoveProgress } from "./computer.ts";
import {
  chatReady,
  lateLine,
  moveEnd,
  moveShown,
  READY_WAIT_MS,
  type Readiness,
  type ReadyView,
  type ReadyWatch,
  SETTLE_MS,
  sampleReadyWatch,
  WINDOW_STEPS,
  watchReady,
} from "./ready.ts";
import { allWords, MOVING } from "./words.ts";

/** A chat whose view the test sets, telling its listeners each time. */
function chat(view: ReadyView | undefined): ReadyWatch & { set(next: ReadyView | undefined): void; readonly listening: number; readonly nudged: number } {
  let now = view;
  let nudged = 0;
  const listeners = new Set<() => void>();
  return {
    view: () => now,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    nudge: () => {
      nudged += 1;
    },
    set(next) {
      now = next;
      for (const each of [...listeners]) each();
    },
    get listening() {
      return listeners.size;
    },
    get nudged() {
      return nudged;
    },
  };
}

/** The chat on its way: a cloud connection still synced, the computer named but its channel opening, the channel open and the sync under way. */
const CLOUD: ReadyView = { isSynced: true, home: { where: "cloud", channel: "none", state: "offline" } };
const OLD_SOCKET: ReadyView = { isSynced: true, home: { where: "home", channel: "none", state: "online" } };
const OPENING: ReadyView = { isSynced: false, home: { where: "home", channel: "opening", state: "online" } };
const SYNCING: ReadyView = { isSynced: false, home: { where: "home", channel: "open", state: "online" } };
const READY: ReadyView = { isSynced: true, home: { where: "home", channel: "open", state: "online" } };

const MOVED: MoveProgress = { done: MOVE_STEPS, now: null };

describe("what ready is", () => {
  it("is the chat answering your Sylo on its computer: chain, channel, hello and the sync, all of them", () => {
    expect(chatReady(READY)).toBe(true);
    for (const view of [undefined, CLOUD, OLD_SOCKET, OPENING, SYNCING, { isSynced: true }]) expect(chatReady(view), JSON.stringify(view)).toBe(false);
  });
});

describe("the wait", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("says nothing while the chat isn't ready, then ready once it is, and stops watching", () => {
    const watch = chat(CLOUD);
    const said: string[] = [];
    watchReady(watch, (state) => said.push(state));
    for (const view of [OLD_SOCKET, OPENING, SYNCING]) watch.set(view);
    vi.advanceTimersByTime(READY_WAIT_MS - 1);
    expect(said).toEqual([]);
    watch.set(READY);
    expect(said).toEqual(["ready"]);
    expect(watch.listening).toBe(0);
    vi.advanceTimersByTime(READY_WAIT_MS);
    expect(said).toEqual(["ready"]);
  });

  it("leaves no subscription behind when the watch tells its listener as it subscribes", () => {
    const listeners = new Set<() => void>();
    const eager: ReadyWatch = {
      view: () => READY,
      subscribe: (listener) => {
        listeners.add(listener);
        listener();
        return () => listeners.delete(listener);
      },
      nudge: () => {},
    };
    const said: string[] = [];
    watchReady(eager, (state) => said.push(state));
    expect(said).toEqual(["ready"]);
    expect(listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is ready at once when the chat already answers", () => {
    const said: string[] = [];
    watchReady(chat(READY), (state) => said.push(state));
    expect(said).toEqual(["ready"]);
  });

  it("is late at the bound, once, and still ready if the chat answers after it", () => {
    const watch = chat(OPENING);
    const said: string[] = [];
    watchReady(watch, (state) => said.push(state));
    vi.advanceTimersByTime(READY_WAIT_MS - 1);
    expect(said).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(said).toEqual(["late"]);
    vi.advanceTimersByTime(READY_WAIT_MS * 3);
    expect(said).toEqual(["late"]);
    watch.set(READY);
    expect(said).toEqual(["late", "ready"]);
  });

  it("says nothing once stopped: the window gone or waiting again", () => {
    const watch = chat(OPENING);
    const said: string[] = [];
    const stop = watchReady(watch, (state) => said.push(state));
    stop();
    expect(watch.listening).toBe(0);
    watch.set(READY);
    vi.advanceTimersByTime(READY_WAIT_MS);
    expect(said).toEqual([]);
  });

  it("waits a minute and a half: past the 21 seconds a move in took on a Mac, short of stranding anyone", () => {
    expect(READY_WAIT_MS).toBe(90_000);
  });

  it("in the sample-data build, answers a moment after it is watched", () => {
    const watch = sampleReadyWatch(2000);
    const said: string[] = [];
    watchReady(watch, (state) => said.push(state));
    vi.advanceTimersByTime(1999);
    expect(said).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(said).toEqual(["ready"]);
  });
});

describe("the window", () => {
  const steps = (shown: ReturnType<typeof moveShown>) => Object.fromEntries(shown.steps.map(({ step, state }) => [step, state]));

  it("has one step more than the take-in, last", () => {
    expect(WINDOW_STEPS).toEqual([...MOVE_STEPS, "ready"]);
  });

  it("doesn't go while the chat isn't ready: the take-in's steps ticked, the last under way", () => {
    const shown = moveShown(MOVED, { ok: true }, "waiting");
    expect(shown.end).toBe("none");
    expect(steps(shown)).toEqual({ space: "done", keys: "done", moving: "done", checking: "done", ready: "now" });
  });

  it("goes once it is, every step ticked", () => {
    const shown = moveShown(MOVED, { ok: true }, "ready");
    expect(shown.end).toBe("go");
    expect(shown.steps.every(({ state }) => state === "done")).toBe(true);
  });

  it("past the bound says so with the last step unticked, as a step that stopped shows", () => {
    const shown = moveShown(MOVED, { ok: true }, "late");
    expect(shown.end).toBe("late");
    expect(steps(shown).ready).toBe("next");
    expect(steps(shown).checking).toBe("done");
  });

  it("never waits on the chat before the take-in answered, nor after it stopped", () => {
    const moving = moveShown({ done: ["space"], now: "keys" }, null, "ready");
    expect(moving.end).toBe("none");
    expect(steps(moving)).toEqual({ space: "done", keys: "now", moving: "next", checking: "next", ready: "next" });
    const failed = moveShown({ done: ["space", "keys"], now: "moving" }, { ok: false, code: "failed" }, "ready");
    expect(failed.end).toBe("failed");
    expect(steps(failed)).toEqual({ space: "done", keys: "done", moving: "next", checking: "next", ready: "next" });
  });
});

describe("the window's end", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The window's end on `watch`, with what it told the window. */
  function windowEnd(watch: ReadyWatch) {
    const said: Readiness[] = [];
    let settled = 0;
    const end = moveEnd(watch, {
      readiness: (state) => said.push(state),
      settle: () => {
        settled += 1;
      },
    });
    return {
      end,
      said,
      get settled() {
        return settled;
      },
    };
  }

  it("never starts the wait for a take-in that stopped, nor goes", () => {
    const watch = chat(READY);
    const window = windowEnd(watch);
    window.end.answered({ ok: false, code: "failed" });
    expect(watch.listening).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    window.end.again();
    vi.advanceTimersByTime(READY_WAIT_MS * 2);
    expect(window.said).toEqual([]);
    expect(window.settled).toBe(0);
    expect(watch.nudged).toBe(0);
  });

  it("moved in, waits while the chat isn't ready, then ticks and goes a breath after", () => {
    const watch = chat(OPENING);
    const window = windowEnd(watch);
    window.end.answered({ ok: true });
    expect(window.said).toEqual(["waiting"]);
    watch.set(SYNCING);
    vi.advanceTimersByTime(READY_WAIT_MS - 1);
    expect(window.settled).toBe(0);
    watch.set(READY);
    expect(window.said).toEqual(["waiting", "ready"]);
    vi.advanceTimersByTime(SETTLE_MS - 1);
    expect(window.settled).toBe(0);
    vi.advanceTimersByTime(1);
    expect(window.settled).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(watch.listening).toBe(0);
  });

  it("late, then ready: still ticks and goes", () => {
    const watch = chat(OPENING);
    const window = windowEnd(watch);
    window.end.answered({ ok: true });
    vi.advanceTimersByTime(READY_WAIT_MS);
    expect(window.said).toEqual(["waiting", "late"]);
    expect(window.settled).toBe(0);
    watch.set(READY);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(window.said).toEqual(["waiting", "late", "ready"]);
    expect(window.settled).toBe(1);
  });

  it("Try again asks the chat to connect now and arms exactly one new bound, however often it is pressed", () => {
    const watch = chat(OPENING);
    const window = windowEnd(watch);
    window.end.answered({ ok: true });
    vi.advanceTimersByTime(READY_WAIT_MS);
    window.end.again();
    window.end.again();
    expect(watch.nudged).toBe(2);
    expect(watch.listening).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    expect(window.said).toEqual(["waiting", "late", "waiting", "waiting"]);
    vi.advanceTimersByTime(READY_WAIT_MS - 1);
    expect(window.said.filter((state) => state === "late")).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(window.said.filter((state) => state === "late")).toHaveLength(2);
    watch.set(READY);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(window.settled).toBe(1);
  });

  it("stopped (the window gone), leaves no timer and no subscription, waiting or settling", () => {
    const waiting = chat(OPENING);
    const one = windowEnd(waiting);
    one.end.answered({ ok: true });
    one.end.stop();
    expect(waiting.listening).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const settling = chat(READY);
    const two = windowEnd(settling);
    two.end.answered({ ok: true });
    expect(two.said).toEqual(["waiting", "ready"]);
    two.end.stop();
    expect(settling.listening).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(READY_WAIT_MS * 2);
    expect(one.said).toEqual(["waiting"]);
    expect(two.settled).toBe(0);
  });
});

describe("the words", () => {
  it("name the step as the others are named, under way then done, with no new name for the place", () => {
    for (const computer of [thisComputer("mac"), thisComputer("pc")]) {
      expect(MOVING.steps(computer).ready).toEqual(["Waking your Sylo", "Your Sylo is awake"]);
    }
    expect(MOVING.anyway).toBe("Next");
  });

  it("past the bound say what the computer is still at, else that your Sylo isn't working there: never asleep or off, on the computer itself", () => {
    const mac = thisComputer("mac");
    expect(lateLine("starting", mac)).toBe("This Mac is starting your Sylo.");
    expect(lateLine("updating", mac)).toBe("This Mac is updating your Sylo.");
    expect(lateLine("updating", thisComputer("pc"))).toBe("This PC is updating your Sylo.");
    for (const state of [undefined, "online", "asleep", "failing", "offline", "leaving"] as const) {
      expect(lateLine(state, mac), state).toBe("Your Sylo isn't working on this Mac right now.");
    }
    // every state the relay can say is one of the above
    const covered: readonly string[] = ["starting", "updating", "online", "asleep", "failing", "offline", "leaving"];
    for (const state of homeStates) expect(covered, state).toContain(state);
  });

  it("are all in the copy lint's list", () => {
    const words = allWords();
    for (const line of [...MOVING.steps("this Mac").ready, MOVING.anyway]) expect(words).toContain(line);
  });
});
