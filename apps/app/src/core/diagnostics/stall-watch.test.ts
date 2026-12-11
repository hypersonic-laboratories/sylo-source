// A stall of the JavaScript in the log: a timer that comes 250 ms late or more, written at most once in 10 seconds with how many there were.
import { describe, expect, it } from "vitest";
import { AppLog } from "./app-log.ts";
import { observeLongTasks, StallWatch } from "./stall-watch.ts";

function watching(options: { screen?: string; isActive?: boolean } = {}) {
  const log = new AppLog({ now: () => clock.now });
  const clock = { now: 1_000_000, active: options.isActive ?? true, tick: undefined as (() => void) | undefined, stopped: false };
  const watch = new StallWatch({
    log,
    now: () => clock.now,
    screen: () => options.screen,
    isActive: () => clock.active,
    setInterval: (tick) => {
      clock.tick = tick;
      return "handle";
    },
    clearInterval: () => {
      clock.stopped = true;
    },
  });
  /** Time passes for `ms`, then the timer comes. */
  const pass = (ms: number) => {
    clock.now += ms;
    clock.tick?.();
  };
  /** The timer comes `ms` later than it should (it ticks every second). */
  const late = (ms: number) => pass(1000 + ms);
  watch.start();
  const entries = () => log.getSnapshot().map((entry) => entry.fields);
  return { watch, log, clock, pass, late, entries };
}

describe("StallWatch", () => {
  it("writes nothing while the timer comes on time, and a slow one at 250 ms", () => {
    const t = watching({ screen: "chat" });
    t.late(0);
    t.late(249);
    expect(t.entries()).toEqual([]);
    t.late(250);
    expect(t.entries()).toEqual([{ ms: 250, count: 1, screen: "chat" }]);
    expect(t.log.getSnapshot()[0]?.level).toBe("warn");
  });

  it("leaves the screen out when it is not known", () => {
    const t = watching();
    t.late(400);
    expect(t.entries()).toEqual([{ ms: 400, count: 1 }]);
  });

  it("writes one entry in 10 seconds for a hang that repeats, then the rest, with how many, once the time has passed", () => {
    const t = watching();
    t.late(300);
    for (let index = 0; index < 5; index += 1) {
      t.late(500 + index * 100);
    }
    expect(t.entries()).toEqual([{ ms: 300, count: 1 }]);
    // the five took 8.5 s of the 10 the first write holds them for
    t.late(0);
    expect(t.entries()).toEqual([{ ms: 300, count: 1 }]);
    t.late(0);
    t.late(0);
    expect(t.entries()).toEqual([
      { ms: 900, count: 5 },
      { ms: 300, count: 1 },
    ]);
    for (let index = 0; index < 40; index += 1) {
      t.late(0);
    }
    expect(t.entries()).toHaveLength(2);
  });

  it("does not count the time the app spent in the background", () => {
    const t = watching();
    t.clock.active = false;
    t.pass(60_000);
    t.clock.active = true;
    t.watch.resume();
    t.late(0);
    expect(t.entries()).toEqual([]);
  });

  it("does not count a gap that long as a stall even when the app was never told it left the front", () => {
    const t = watching();
    t.pass(10 * 60_000);
    expect(t.entries()).toEqual([]);
    t.late(250);
    expect(t.entries()).toEqual([{ ms: 250, count: 1 }]);
  });

  it("counts a stall the browser's long task and the timer both saw once, and stops", () => {
    const t = watching();
    t.late(300);
    t.clock.now += 20;
    t.watch.note(300);
    expect(t.entries()).toEqual([{ ms: 300, count: 1 }]);
    t.watch.stop();
    expect(t.clock.stopped).toBe(true);
  });

  it("ignores a long task under the threshold", () => {
    const t = watching();
    t.watch.note(100);
    expect(t.entries()).toEqual([]);
  });
});

describe("observeLongTasks", () => {
  it("feeds the browser's long tasks to the watch where it has them", () => {
    const heard: number[] = [];
    let report: ((list: { getEntries(): { duration: number }[] }) => void) | undefined;
    let observed: unknown;
    let disconnected = false;
    class Observer {
      constructor(callback: typeof report) {
        report = callback;
      }
      observe(options: unknown) {
        observed = options;
      }
      disconnect() {
        disconnected = true;
      }
    }
    const stop = observeLongTasks((ms) => heard.push(ms), Observer);
    report?.({ getEntries: () => [{ duration: 310 }, { duration: 90 }] });
    expect(observed).toEqual({ entryTypes: ["longtask"] });
    expect(heard).toEqual([310, 90]);
    stop();
    expect(disconnected).toBe(true);
  });

  it("does nothing where there is no observer, or none that takes long tasks", () => {
    expect(() => observeLongTasks(() => undefined, undefined)()).not.toThrow();
    class Refusing {
      observe() {
        throw new TypeError("unsupported");
      }
      disconnect() {}
    }
    expect(() => observeLongTasks(() => undefined, Refusing)()).not.toThrow();
  });
});
