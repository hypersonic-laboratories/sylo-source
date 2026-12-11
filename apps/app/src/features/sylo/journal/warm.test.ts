// The Journal read before Your Sylo is opened: a moment after the connection opens and takes the journal, and again each time it comes back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { JournalLink } from "./live";
import { WARM_MS, warmJournal } from "./warm";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function rig() {
  let open = false;
  let takes = false;
  const subs = new Set<() => void>();
  const chat = {
    takesJournal: false,
    getSnapshot: () => ({ isOpen: open }),
    subscribe: (l: () => void) => {
      subs.add(l);
      return () => subs.delete(l);
    },
  };
  Object.defineProperty(chat, "takesJournal", { get: () => takes });
  const loads: number[] = [];
  const deps = {
    load: () => void loads.push(Date.now()),
    after: (ms: number, run: () => void) => {
      const t = setTimeout(run, ms);
      return () => clearTimeout(t);
    },
  };
  return {
    chat: chat as unknown as JournalLink,
    deps,
    loads,
    set: (o: boolean, t: boolean) => {
      open = o;
      takes = t;
      for (const l of [...subs]) l();
    },
  };
}

describe("reading the journal before it is opened", () => {
  it("waits for the connection to be open and to take the journal, then reads a moment later", () => {
    const { chat, deps, loads, set } = rig();
    warmJournal(chat, deps);
    set(true, false);
    vi.advanceTimersByTime(WARM_MS * 2);
    expect(loads).toHaveLength(0);
    set(true, true);
    vi.advanceTimersByTime(WARM_MS - 1);
    expect(loads).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(loads).toHaveLength(1);
  });

  it("reads again when the connection comes back, not on every change of the chat", () => {
    const { chat, deps, loads, set } = rig();
    warmJournal(chat, deps);
    set(true, true);
    set(true, true);
    vi.advanceTimersByTime(WARM_MS + 1);
    set(false, true);
    set(true, true);
    vi.advanceTimersByTime(WARM_MS + 1);
    expect(loads).toHaveLength(2);
  });

  it("plans nothing once it is stopped", () => {
    const { chat, deps, loads, set } = rig();
    const stop = warmJournal(chat, deps);
    set(true, true);
    stop();
    vi.advanceTimersByTime(WARM_MS * 3);
    expect(loads).toHaveLength(0);
  });
});
