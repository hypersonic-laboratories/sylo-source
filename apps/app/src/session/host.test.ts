// The host (./host.ts) is React's hook rules and nothing more: the body that moved out of SessionBridge runs on it, so its order and its cleanups must be React's.
import { describe, expect, it } from "vitest";
import { createHost, Slot } from "./host.ts";

describe("runs memo, effect, state, ref and external as React does", () => {
  it("keeps a memo while its dependencies are the same by Object.is, and makes it again when one changes", () => {
    let made = 0;
    let dep = 1;
    const host = createHost((h) => {
      h.memo(() => ++made, [dep, Number.NaN]);
    });
    host.run();
    host.run();
    expect(made).toBe(1);
    dep = 2;
    host.run();
    expect(made).toBe(2);
  });

  it("runs effects in order after the body, cleans a changed one before it runs again, and cleans up in reverse on dispose", () => {
    const log: string[] = [];
    let dep = 1;
    const host = createHost((h) => {
      log.push("body");
      h.effect(() => {
        log.push(`a${dep}`);
        return () => log.push(`-a${dep}`);
      }, [dep]);
      h.effect(() => {
        log.push("b");
        return () => log.push("-b");
      }, []);
      h.effect(() => void log.push("c"));
    });
    host.run();
    expect(log).toEqual(["body", "a1", "b", "c"]);
    log.length = 0;
    dep = 2;
    host.run();
    // the cleanups of what changes first (a, and c which has no deps), then the effects
    expect(log).toEqual(["body", "-a2", "a2", "c"]);
    log.length = 0;
    host.dispose();
    expect(log).toEqual(["-b", "-a2"]);
  });

  it("re-runs the body until a state set from the body or an effect settles, and a set from outside runs once on flush", () => {
    const seen: number[] = [];
    let set: (next: number | ((was: number) => number)) => void = () => undefined;
    const host = createHost((h) => {
      const [value, setValue] = h.state(0);
      set = setValue;
      seen.push(value);
      if (value < 3) setValue(value + 1);
      h.effect(() => {
        if (value === 3) setValue((was) => was + 10);
      }, [value]);
    });
    host.run();
    expect(seen).toEqual([0, 1, 2, 3, 13]);
    set(20);
    set((was) => was + 1);
    expect(seen.at(-1)).toBe(13);
    host.flush();
    expect(seen.slice(-1)).toEqual([21]);
  });

  it("gives a ref and a callback the identity React does, and an external the value it reads, subscribed once and following the store", () => {
    const slot = new Slot(1);
    const values: number[] = [];
    const refs: object[] = [];
    const callbacks: unknown[] = [];
    let subscribers = 0;
    const subscribe = (listener: () => void) => {
      subscribers += 1;
      const off = slot.subscribe(listener);
      return () => {
        subscribers -= 1;
        off();
      };
    };
    let dep = 0;
    const host = createHost((h) => {
      values.push(h.external(subscribe, slot.get));
      refs.push(h.ref({}));
      callbacks.push(h.callback(() => dep, [dep]));
    });
    host.run();
    host.run();
    expect(refs[0]).toBe(refs[1]);
    expect(callbacks[0]).toBe(callbacks[1]);
    dep = 1;
    host.run();
    expect(callbacks[2]).not.toBe(callbacks[0]);
    expect(subscribers).toBe(1);
    slot.set(2);
    host.flush();
    expect(values.at(-1)).toBe(2);
    host.dispose();
    expect(subscribers).toBe(0);
  });

  it("ignores a set after dispose and runs nothing for it", async () => {
    let runs = 0;
    let set: (next: number) => void = () => undefined;
    const host = createHost((h) => {
      runs += 1;
      set = h.state(0)[1];
    });
    host.run();
    host.dispose();
    set(5);
    await Promise.resolve();
    expect(runs).toBe(1);
    expect(host.isDisposed).toBe(true);
  });

  it("runs once in a microtask for a set from outside, however many sets", async () => {
    let runs = 0;
    let set: (next: number) => void = () => undefined;
    const host = createHost((h) => {
      runs += 1;
      set = h.state(0)[1];
    });
    host.run();
    set(1);
    set(2);
    await Promise.resolve();
    expect(runs).toBe(2);
  });

  it("throws when a body never settles", () => {
    const host = createHost((h) => {
      const [value, setValue] = h.state(0);
      setValue(value + 1);
    });
    expect(() => host.run()).toThrow(/did not settle/);
  });
});

describe("throws when a run calls different cells", () => {
  it("names the cell that moved", () => {
    let more = false;
    const host = createHost((h) => {
      h.memo(() => 1, []);
      if (more) h.ref(0);
      h.effect(() => undefined, []);
    });
    host.run();
    more = true;
    expect(() => host.run()).toThrow(/a run called ref where the first called effect/);
  });

  it("throws when a run calls fewer", () => {
    let fewer = false;
    const host = createHost((h) => {
      h.memo(() => 1, []);
      if (!fewer) h.ref(0);
    });
    host.run();
    fewer = true;
    expect(() => host.run()).toThrow(/cells/);
  });
});
