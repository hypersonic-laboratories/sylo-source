// A live thread over a host that is read by cursor: it follows what the host writes, ends gap-free after a read that failed or a reconnect, never adds a
// line twice, rests when the app is behind, and stops asking once the session has ended.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { THREAD_MISS_MAX_MS, THREAD_MISS_MS } from "./cadence";
import type { Session } from "./model";
import { DELIVERED, TO } from "./row-fixtures";
import type { CodeSource, ReadAnswer, ReadResult, Snapshot } from "./source";
import { LIST_POLL_MS, resetCode, setForeground, THREAD_POLL_MS, useCode } from "./store";
import { bounded, isKeptWords, KEEP_ITEMS, KEEP_RUNS, type RunWords, useWords } from "./words";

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

/** A host with `lines` written so far, read two at a time after a cursor, as the wire's reads are. */
function host(initial: number) {
  const written: string[] = Array.from({ length: initial }, (_, i) => `says: line ${i}`);
  let state: Session["state"] = "working";
  const after: number[] = [];
  const hold = { fail: false, late: undefined as ((r: ReadResult) => void) | undefined };
  const snapshot = (): Snapshot => ({ hosts: [], sessions: [session(state)], asks: [], loaded: true, unavailable: false });
  const source: CodeSource = {
    kind: "live",
    snapshot,
    subscribe: () => () => {},
    refresh: () => Promise.resolve(),
    models: () => Promise.resolve(undefined),
    read: (_s, cursor) => {
      after.push(cursor);
      if (hold.fail) return Promise.resolve({ ok: false, code: "no_answer" });
      const lines = written.slice(cursor, cursor + 2);
      const next = cursor + lines.length;
      return Promise.resolve({ lines, cursor: next, state, more: next < written.length });
    },
    send: () => Promise.resolve({ ok: true }),
    start: () => Promise.resolve({ ok: true }),
    interrupt: () => Promise.resolve({ ok: true }),
    answer: () => Promise.resolve({ ok: true }),
    file: () => Promise.resolve({ ok: false, code: "not_found" }),
    dispose: () => {},
  };
  return {
    source,
    written,
    after,
    hold,
    end: () => {
      state = "ended";
    },
  };
}

const thread = () => useCode.getState().threads[RUN];

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetCode();
  useWords.getState().clear();
  setForeground(undefined);
  vi.useRealTimers();
});

describe("a live thread", () => {
  it("reads from the start and follows the host line by line, with none twice and none missing", async () => {
    const h = host(5);
    useCode.getState().attach(h.source);
    useCode.getState().open(RUN);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()?.lines).toEqual(h.written);
    h.written.push("says: late 1", "says: late 2", "says: late 3");
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS);
    expect(thread()?.lines).toEqual(h.written);
    expect(h.after).toEqual([0, 2, 4, 5, 7]);
  });

  it("goes on from its cursor after a read that failed, and says so once it has failed three times in a row", async () => {
    const h = host(3);
    useCode.getState().attach(h.source);
    useCode.getState().open(RUN);
    await vi.advanceTimersByTimeAsync(10);
    h.hold.fail = true;
    h.written.push("says: while away");
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS);
    expect(thread()?.refusal).toBeUndefined();
    await vi.advanceTimersByTimeAsync(THREAD_MISS_MS * 2);
    expect(thread()?.refusal).toMatchObject({ code: "no_answer" });
    expect(thread()?.lines).toHaveLength(3);
    h.hold.fail = false;
    // After the third miss the wait backs off, so the next read comes within the cap rather than within a poll.
    await vi.advanceTimersByTimeAsync(THREAD_MISS_MAX_MS);
    expect(thread()).toMatchObject({ refusal: undefined, lines: h.written });
  });

  it("starts again from nothing when the app is reopened, and ends with the same lines", async () => {
    const h = host(7);
    useCode.getState().attach(h.source);
    useCode.getState().open(RUN);
    await vi.advanceTimersByTimeAsync(10);
    const before = thread()?.lines;
    resetCode();
    useCode.getState().attach(h.source);
    expect(thread()).toBeUndefined();
    useCode.getState().open(RUN);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()?.lines).toEqual(before);
  });

  it("stops asking once the session has ended and its last line was read", async () => {
    const h = host(2);
    useCode.getState().attach(h.source);
    useCode.getState().open(RUN);
    await vi.advanceTimersByTimeAsync(10);
    h.end();
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS);
    expect(thread()?.final).toBe(true);
    const reads = h.after.length;
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS * 10);
    expect(h.after).toHaveLength(reads);
  });

  it("rests while the app is behind and reads at once when it is back", async () => {
    const h = host(2);
    let active = false;
    let back: () => void = () => {};
    setForeground({
      active: () => active,
      onActive: (listener) => {
        back = listener;
        return () => {};
      },
    });
    useCode.getState().attach(h.source);
    useCode.getState().open(RUN);
    await vi.advanceTimersByTimeAsync(10);
    const reads = h.after.length;
    h.written.push("says: while behind");
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS * 4);
    expect(h.after).toHaveLength(reads);
    active = true;
    back();
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()?.lines).toEqual(h.written);
  });

  it("drops an answer that comes after the source was swapped", async () => {
    const h = host(2);
    let release: ((r: ReadResult) => void) | undefined;
    const slow: CodeSource = { ...h.source, read: () => new Promise<ReadAnswer>((resolve) => (release = resolve)) };
    useCode.getState().attach(slow);
    useCode.getState().open(RUN);
    await vi.advanceTimersByTimeAsync(10);
    resetCode();
    useCode.getState().attach(h.source);
    release?.({ lines: ["says: from the old source"], cursor: 1, state: "working", more: false });
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()?.lines ?? []).not.toContain("says: from the old source");
  });
});

describe("the person's own words", () => {
  const FIRST = `${"Please make every screen read well in light and dark. ".repeat(3)}Then run the tests.`;

  it("shows the first message whole and each follow-up in place, and has them back after the app is reopened", async () => {
    const h = host(3);
    const source: CodeSource = { ...h.source, start: () => Promise.resolve({ ok: true, runId: RUN }) };
    useCode.getState().attach(source);
    await useCode.getState().start({ hostId: "h1", harness: "claude", folder: "~/a", text: FIRST });
    useCode.getState().open(RUN);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()?.first).toBe(FIRST);
    await useCode.getState().send("Also the sidebar");
    await useCode.getState().interrupt();
    const said = useWords.getState().runs[RUN];
    expect(said).toMatchObject({ host: "h1", first: FIRST });
    expect(said?.sent.map((m) => [m.text, m.after, m.state.kind])).toEqual([["Also the sidebar", 3, "delivered"]]);
    expect(said?.markers.map((m) => m.after)).toEqual([3]);
    // closed and reopened: the thread is empty, the words come back from this device, and the host's lines again from the start
    resetCode();
    useCode.getState().attach(source);
    expect(thread()).toBeUndefined();
    useCode.getState().open(RUN);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()).toMatchObject({ first: FIRST, lines: h.written });
    expect(thread()?.sent.map((m) => m.text)).toEqual(["Also the sidebar"]);
    expect(thread()?.markers).toHaveLength(1);
    // opening it again adds nothing twice
    useCode.getState().open(undefined);
    useCode.getState().open(RUN);
    expect(thread()?.sent).toHaveLength(1);
  });

  it("reads back what it kept, bounded to the newest runs and their newest words", () => {
    const run = (at: number, n = 1): RunWords => ({
      host: "h1",
      first: "x",
      at,
      sent: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, text: "t", after: i, to: TO, state: DELIVERED })),
      markers: [],
    });
    const many = Object.fromEntries(Array.from({ length: KEEP_RUNS + 5 }, (_, i) => [`r${i}`, run(i, KEEP_ITEMS + 10)]));
    const kept = bounded(many);
    expect(Object.keys(kept)).toHaveLength(KEEP_RUNS);
    expect(kept[`r${KEEP_RUNS + 4}`]).toBeDefined();
    expect(kept.r0).toBeUndefined();
    expect(kept[`r${KEEP_RUNS + 4}`]?.sent).toHaveLength(KEEP_ITEMS);
    const roundTrip: unknown = JSON.parse(JSON.stringify({ v: 1, runs: kept }));
    expect(isKeptWords(roundTrip)).toBe(true);
    expect(isKeptWords({ v: 1, runs: { a: { host: "h", at: 1, sent: [{ id: 1 }], markers: [] } } })).toBe(false);
  });
});

describe("how often it asks", () => {
  it("asks for the list every 15 seconds, one at a time, and a slow answer is not met by a second ask", async () => {
    const h = host(1);
    let asked = 0;
    let release: () => void = () => {};
    const source: CodeSource = {
      ...h.source,
      refresh: () => {
        asked += 1;
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    };
    useCode.getState().attach(source);
    expect(asked).toBe(1);
    // the first list is still on its way: nothing is asked again however long it takes
    await vi.advanceTimersByTimeAsync(LIST_POLL_MS * 3);
    expect(asked).toBe(1);
    release();
    await vi.advanceTimersByTimeAsync(LIST_POLL_MS - 10);
    expect(asked).toBe(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(asked).toBe(2);
  });

  it("reads a quiet thread less and less often, and a working one every two seconds", async () => {
    const h = host(2);
    useCode.getState().attach({ ...h.source, snapshot: () => ({ hosts: [], sessions: [session("waiting")], asks: [], loaded: true, unavailable: false }) });
    useCode.getState().open(RUN);
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(60_000);
    // 60 s of a session that waits: every 10 s while it is read, so six reads and the open
    expect(h.after.length).toBeLessThan(9);
    expect(h.after.length).toBeGreaterThan(5);
  });

  it("asks again soon, then less often, while your Sylo can't be reached", async () => {
    const h = host(1);
    let asked = 0;
    const source: CodeSource = {
      ...h.source,
      snapshot: () => ({ hosts: [], sessions: [], asks: [], loaded: false, unavailable: true }),
      refresh: () => {
        asked += 1;
        return Promise.resolve();
      },
    };
    useCode.getState().attach(source);
    await vi.advanceTimersByTimeAsync(5000 + 10_000 + 20_000 + 30_000);
    expect(asked).toBe(5);
  });
});
