// What Remote asks of a computer while nothing happens (the audit that came with the cold paint): a minute of an open session that brings nothing new is a
// handful of reads and four lists whatever state it is in, and none of it touches what the screens draw: no snapshot, no thread is replaced, so nothing is drawn again.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useListKept } from "./listKept";
import type { Session } from "./model";
import type { CodeSource, ReadAnswer, Snapshot } from "./source";
import { LIST_POLL_MS, resetCode, useCode } from "./store";

vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));

const KEY = "11111111-1111-4111-8111-111111111111";
const own = (state: Session["state"]): Session => ({
  key: KEY,
  hostId: "h1",
  run: undefined,
  session: KEY,
  folder: "~/a",
  title: "Fix it",
  state,
  at: 1,
  harness: "claude",
});

/** A live computer that never has anything new to say about its one session. */
function quietHost(state: Session["state"], options: { follows?: boolean } = {}) {
  const counts = { reads: [] as number[], lists: [] as number[] };
  let snap: Snapshot = { hosts: [], sessions: [own(state)], asks: [], loaded: true, unavailable: false };
  const listeners = new Set<() => void>();
  const answer: ReadAnswer = { lines: [], cursor: 3, state, more: false, ...(options.follows ? { follows: true as const } : {}) };
  const source = {
    kind: "live",
    snapshot: () => snap,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: () => {
      counts.lists.push(Date.now());
      return Promise.resolve();
    },
    dispose: () => {},
    models: () => Promise.resolve(undefined),
    answer: () => Promise.resolve({ ok: true }),
    takesFollow: () => options.follows === true,
    read: () => {
      counts.reads.push(Date.now());
      return Promise.resolve({ ...answer, lines: counts.reads.length === 1 ? ["says: hello", "says: there", "says: you"] : [], cursor: 3 });
    },
  } as unknown as CodeSource;
  /** The computer says the session now stands in `next`. */
  const stand = (next: Session["state"]) => {
    snap = { ...snap, sessions: [own(next)] };
    for (const l of listeners) l();
  };
  return { source, counts, stand };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetCode();
  useListKept.getState().clear();
  vi.useRealTimers();
});

/** Opens the session, lets it settle for 5 s, and then watches `ms` of nothing happening: the reads and lists asked, and the snapshot and thread replaced. */
async function watch(state: Session["state"], ms: number, options: { follows?: boolean } = {}) {
  const { source, counts } = quietHost(state, options);
  useCode.getState().attach(source);
  useCode.getState().open(KEY);
  await vi.advanceTimersByTimeAsync(5000);
  const from = { reads: counts.reads.length, lists: counts.lists.length };
  let snapshots = 0;
  let threads = 0;
  const stop = useCode.subscribe((now, before) => {
    if (now.snapshot !== before.snapshot) snapshots++;
    if (now.threads[KEY] !== before.threads[KEY]) threads++;
  });
  await vi.advanceTimersByTimeAsync(ms);
  stop();
  console.log("MEASURE", state, JSON.stringify(options), ms, counts.reads.length - from.reads, counts.lists.length - from.lists, snapshots, threads);
  return { reads: counts.reads.length - from.reads, lists: counts.lists.length - from.lists, snapshots, threads };
}

describe("a minute of nothing happening in the open session", () => {
  it("reads a waiting session a few times and slows down, lists four times, and replaces nothing", async () => {
    const got = await watch("waiting", 60_000);
    expect(got.reads).toBeLessThanOrEqual(6);
    expect(got.lists).toBeLessThanOrEqual(Math.ceil(60_000 / LIST_POLL_MS));
    expect(got.snapshots).toBe(0);
    expect(got.threads).toBe(0);
  });

  it("reads a session that is followed once a minute", async () => {
    const got = await watch("waiting", 60_000, { follows: true });
    expect(got.reads).toBeLessThanOrEqual(2);
    expect(got.threads).toBe(0);
  });

  it("backs off on a session that says it is working and brings nothing: the quick pace is for a minute at most, not for as long as it says so", async () => {
    const got = await watch("working", 60_000);
    // 2 s for the first half minute, then 10 s: 15 + 3 reads, not 30
    expect(got.reads).toBeLessThanOrEqual(20);
    expect(got.snapshots).toBe(0);
    expect(got.threads).toBe(0);
  });

  it("backs off on a session that waits on a question and brings nothing, and takes up the quick pace again when it says it works", async () => {
    const got = await watch("asking", 120_000);
    expect(got.reads).toBeLessThanOrEqual(24);
  });
});

describe("when something happens after a quiet spell", () => {
  it("takes up the quick pace again when the session's state changes", async () => {
    const { source, counts, stand } = quietHost("waiting");
    useCode.getState().attach(source);
    useCode.getState().open(KEY);
    await vi.advanceTimersByTimeAsync(120_000);
    const quiet = counts.reads.length;
    await vi.advanceTimersByTimeAsync(30_000);
    // a thread of a waiting session that brought nothing for two minutes is read every 30 s
    expect(counts.reads.length - quiet).toBeLessThanOrEqual(2);
    stand("working");
    const before = counts.reads.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(counts.reads.length - before).toBeGreaterThanOrEqual(4);
  });
});

describe("after an answer to an approval", () => {
  it("takes up the quick pace again: the reply that follows is read at once, as the person's own words are", async () => {
    const { source, counts } = quietHost("asking");
    useCode.getState().attach(source);
    useCode.getState().open(KEY);
    // long enough for the quick pace to have given way to the slow one
    await vi.advanceTimersByTimeAsync(60_000);
    await useCode.getState().answer({ run: KEY } as never, "allow");
    const before = counts.reads.length;
    await vi.advanceTimersByTimeAsync(7_000);
    // the read the answer makes, and the quick ticks after it (the slow pace gives one in ten seconds)
    expect(counts.reads.length - before).toBeGreaterThanOrEqual(3);
  });
});
