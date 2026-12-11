// How soon the open thread is read again: a session the app does not call working is still followed while lines are arriving and right after a send.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MOVING_QUIET_READS,
  QUIET_READS,
  THREAD_IDLE_MS,
  THREAD_MISS_MAX_MS,
  THREAD_MISS_MS,
  THREAD_POLL_MS,
  THREAD_QUIET_MS,
  threadDelay,
  WORKING_QUIET_READS,
} from "./cadence";
import type { Session } from "./model";
import type { CodeSource, ReadResult, Snapshot } from "./source";
import { resetCode, setForeground, useCode } from "./store";
import { useWords } from "./words";

vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));

const RUN = "r0123456789abcdef";
const session = (state: Session["state"]): Session => ({
  key: RUN,
  hostId: "h1",
  run: RUN,
  session: undefined,
  folder: "~/a",
  title: "Fix it",
  state,
  at: 1,
  harness: "claude",
});

describe("the wait before the next read", () => {
  it("is quick while the session works or asks and its reads bring something, and for 15 reads in a row that bring nothing", () => {
    expect(threadDelay({ state: "working", quiet: 0, moving: false })).toBe(THREAD_POLL_MS);
    expect(threadDelay({ state: "working", quiet: WORKING_QUIET_READS - 1, moving: false })).toBe(THREAD_POLL_MS);
    expect(threadDelay({ state: "asking", quiet: WORKING_QUIET_READS - 1, moving: false })).toBe(THREAD_POLL_MS);
  });
  it("backs off to ten seconds once a session that says it works or asks has brought nothing for 15 reads", () => {
    expect(threadDelay({ state: "working", quiet: WORKING_QUIET_READS, moving: false })).toBe(THREAD_IDLE_MS);
    expect(threadDelay({ state: "asking", quiet: 1000, moving: false })).toBe(THREAD_IDLE_MS);
  });
  it("is quick for a moving thread until three reads in a row bring nothing, then ten seconds, then thirty", () => {
    for (let quiet = 0; quiet < MOVING_QUIET_READS; quiet++) expect(threadDelay({ state: "waiting", quiet, moving: true })).toBe(THREAD_POLL_MS);
    expect(threadDelay({ state: "waiting", quiet: MOVING_QUIET_READS, moving: true })).toBe(THREAD_IDLE_MS);
    expect(threadDelay({ state: "waiting", quiet: QUIET_READS - 1, moving: false })).toBe(THREAD_IDLE_MS);
    expect(threadDelay({ state: "waiting", quiet: QUIET_READS, moving: false })).toBe(THREAD_QUIET_MS);
  });
  it("is ten seconds for a thread that is not moving", () => {
    expect(threadDelay({ state: "waiting", quiet: 0, moving: false })).toBe(THREAD_IDLE_MS);
  });
  it("is a few seconds after a read that came to nothing for now, however quiet the thread was, and the usual pace once the note is said", () => {
    expect(threadDelay({ state: "waiting", quiet: QUIET_READS, moving: false, misses: 1 })).toBe(THREAD_MISS_MS);
    expect(threadDelay({ state: "waiting", quiet: QUIET_READS, moving: false, misses: 2, follows: true })).toBe(THREAD_MISS_MS);
  });
  it("backs off after the note is said, doubling with each miss up to thirty seconds, for a working session too", () => {
    expect(threadDelay({ state: "waiting", quiet: 0, moving: false, misses: 3 })).toBe(THREAD_MISS_MS * 2);
    expect(threadDelay({ state: "working", quiet: 0, moving: false, misses: 4 })).toBe(THREAD_MISS_MS * 4);
    expect(threadDelay({ state: "working", quiet: 0, moving: true, follows: true, misses: 40 })).toBe(THREAD_MISS_MAX_MS);
  });
});

/** A live host whose session says it is idle however much is written, read two lines at a time. */
function host(initial: number) {
  const written: string[] = Array.from({ length: initial }, (_, i) => `says: line ${i}`);
  const reads: number[] = [];
  const snapshot = (): Snapshot => ({ hosts: [], sessions: [session("waiting")], asks: [], loaded: true, unavailable: false });
  const source: CodeSource = {
    kind: "live",
    snapshot,
    subscribe: () => () => {},
    refresh: () => Promise.resolve(),
    models: () => Promise.resolve(undefined),
    read: (_s, cursor) => {
      reads.push(Date.now());
      const lines = written.slice(cursor, cursor + 2);
      const next = cursor + lines.length;
      return Promise.resolve<ReadResult>({ lines, cursor: next, state: "waiting", more: next < written.length });
    },
    send: () => Promise.resolve({ ok: true }),
    start: () => Promise.resolve({ ok: true }),
    interrupt: () => Promise.resolve({ ok: true }),
    answer: () => Promise.resolve({ ok: true }),
    file: () => Promise.resolve({ ok: false, code: "not_found" }),
    dispose: () => {},
  };
  return { source, written, reads };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetCode();
  useWords.getState().clear();
  setForeground(undefined);
  vi.useRealTimers();
});

async function opened(h: ReturnType<typeof host>) {
  useCode.getState().attach(h.source);
  useCode.getState().open(RUN);
  await vi.advanceTimersByTimeAsync(10);
}

describe("an open thread of a session the app does not call working", () => {
  it("is read again at the quick pace after a read that brought a line, and is back to ten seconds after three quiet reads", async () => {
    const h = host(2);
    await opened(h);
    await vi.advanceTimersByTimeAsync(THREAD_IDLE_MS);
    h.written.push("says: first new line");
    await vi.advanceTimersByTimeAsync(THREAD_IDLE_MS); // the slow tick that brings it
    expect(useCode.getState().threads[RUN]?.lines).toContain("says: first new line");
    // lines keep coming a few seconds apart: each one is seen within the quick pace
    h.written.push("says: second new line");
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS);
    expect(useCode.getState().threads[RUN]?.lines).toContain("says: second new line");
    // then nothing: three quiet reads at the quick pace, and the fourth waits ten seconds
    const before = h.reads.length;
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS * MOVING_QUIET_READS);
    expect(h.reads.length - before).toBe(MOVING_QUIET_READS);
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS * 4);
    expect(h.reads.length - before).toBe(MOVING_QUIET_READS);
    await vi.advanceTimersByTimeAsync(THREAD_IDLE_MS);
    expect(h.reads.length - before).toBe(MOVING_QUIET_READS + 1);
  });

  it("opens and sits quiet at the slow pace: the opening read does not make the thread moving", async () => {
    const h = host(3);
    await opened(h);
    const before = h.reads.length;
    await vi.advanceTimersByTimeAsync(THREAD_IDLE_MS * 3);
    expect(h.reads.length - before).toBeLessThanOrEqual(3);
  });

  it("is read at once when the host takes the person's words, then at the quick pace", async () => {
    const h = host(2);
    await opened(h);
    await vi.advanceTimersByTimeAsync(THREAD_IDLE_MS * 4); // quiet: slow pace
    const before = h.reads.length;
    h.written.push("you said: more");
    await useCode.getState().send("more");
    await vi.advanceTimersByTimeAsync(1);
    expect(h.reads.length - before).toBe(1);
    h.written.push("says: the reply");
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS);
    expect(useCode.getState().threads[RUN]?.lines).toContain("says: the reply");
    expect(h.reads.length - before).toBe(2);
  });

  it("is read at the quick pace after words the host took even when the first read finds nothing and the reply lands two seconds later", async () => {
    const h = host(2);
    await opened(h);
    await vi.advanceTimersByTimeAsync(THREAD_IDLE_MS * 4); // quiet: slow pace
    const before = h.reads.length;
    await useCode.getState().send("more"); // taken; the transcript has not written them yet
    await vi.advanceTimersByTimeAsync(1);
    expect(h.reads.length - before).toBe(1); // the first read is quiet
    h.written.push("says: the reply");
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS);
    expect(useCode.getState().threads[RUN]?.lines).toContain("says: the reply");
    expect(h.reads.length - before).toBe(2);
  });

  it("is not read while the app is in the background", async () => {
    const h = host(2);
    let active = true;
    setForeground({ active: () => active, onActive: () => () => {} });
    await opened(h);
    h.written.push("says: new");
    await vi.advanceTimersByTimeAsync(THREAD_IDLE_MS);
    active = false;
    h.written.push("says: while behind");
    const before = h.reads.length;
    await vi.advanceTimersByTimeAsync(THREAD_IDLE_MS * 4);
    expect(h.reads.length).toBe(before);
  });
});
