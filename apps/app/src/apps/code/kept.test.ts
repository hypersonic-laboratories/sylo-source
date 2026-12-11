// What Remote keeps of a session on this device, in the app's one sealed cache: its newest lines paint before any read and are settled by line number, the open
// session and where each was left come back after a restart, and turning Coding sessions off (or signing out) leaves none of it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, readCached, WRITE_AFTER_MS, writeCached } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";

import { createFixture } from "./fixture";
import {
  bounded,
  chosenSession,
  forgetKept,
  forgetKeptSession,
  isKeptThread,
  KEEP_CHARS,
  KEEP_LINES,
  KEEP_THREADS,
  KEPT_SLOT,
  type KeptIndex,
  keepIndex,
  keepOpen,
  keepThread,
  placeToKeep,
  readKeptThread,
  rememberedOpen,
  slotOf,
  startOf,
  useKept,
} from "./kept";
import { foldLines } from "./model";
import type { CodeSource, ReadAnswer, ReadResult } from "./source";
import { forgetStartKey, reconciled, resetCode, useCode } from "./store";
import { codeTurnedOff } from "./turnedOff";
import { WORDS_SLOT } from "./words";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));

function shelf(): CacheShelf & { readonly everything: () => string } {
  const entries = new Map<string, Uint8Array | string>();
  return {
    getBytes: (key) => {
      const value = entries.get(key);
      return value instanceof Uint8Array ? value : undefined;
    },
    setBytes: (key, value) => void entries.set(key, value),
    getText: (key) => {
      const value = entries.get(key);
      return typeof value === "string" ? value : undefined;
    },
    setText: (key, value) => void entries.set(key, value),
    remove: (key) => void entries.delete(key),
    clear: () => entries.clear(),
    everything: () => [...entries.entries()].map(([key, value]) => `${key}=${typeof value === "string" ? value : String.fromCharCode(...value)}`).join("\n"),
  };
}
/** A seal that hides what it is given, as the real ones do: a shelf's bytes read nothing of the lines. */
const sealer: CacheSealer = {
  owner: "a.d1",
  seal: (_slot, plain) => plain.map((byte) => byte ^ 0x5a),
  open: (_slot, envelope) => envelope.map((byte) => byte ^ 0x5a),
};

/** The computer the fixture's sessions are on. */
const HOST = "host-bison";
const flush = () => vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
const line = (n: number, said = "says") => `${said}: line ${n}`;
const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => line(from + i));

/** A scripted host whose `last` read answers as the test says. */
function hostAnswering(answer: () => ReadAnswer | Promise<ReadAnswer>): { readonly host: CodeSource; readonly key: string; readonly asked: unknown[] } {
  const host = createFixture("big", { hold: true });
  const key = host.focus ?? "";
  const asked: unknown[] = [];
  let newest: Promise<ReadAnswer> | undefined;
  host.readTail = (_session, place) => {
    asked.push(place);
    newest = Promise.resolve(answer());
    return newest;
  };
  // what the session says after a line is what its newest page says after it: the lines of the page past the line, and nothing more waiting when the page holds them all
  host.read = async (_session, after) => {
    const page = await (newest ?? Promise.resolve(answer()));
    if ("ok" in page) return page;
    return { ...page, lines: page.lines.slice(Math.max(0, after - ((page.first ?? 1) - 1))), more: false, first: undefined, earlier: undefined };
  };
  return { host, key, asked };
}
const page = (from: number, to: number, extra: Partial<ReadResult> = {}): ReadResult => ({
  lines: lines(from, to),
  cursor: to,
  state: "waiting",
  more: false,
  first: from,
  earlier: from > 1,
  ...extra,
});

let where: ReturnType<typeof shelf>;
let stopIndex: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  where = shelf();
  stopIndex = keepIndex();
  openCache(sealer, where);
});
afterEach(() => {
  resetCode();
  forgetStartKey();
  stopIndex();
  closeCache({ wipe: true });
  vi.useRealTimers();
});

/** Keeps `to` lines of a session through a first read, as a visit would, and gives its key. */
async function visit(from: number, to: number): Promise<string> {
  const { host, key } = hostAnswering(() => page(from, to));
  useCode.getState().attach(host);
  useCode.getState().open(key);
  await vi.advanceTimersByTimeAsync(20);
  await flush();
  resetCode();
  return key;
}

describe("a session's lines in the cache", () => {
  it("are written, sealed, a moment after the first read, and nowhere in the clear", async () => {
    const key = await visit(11, 20);
    const kept = readKeptThread(key, HOST);
    expect(kept?.lines).toEqual(lines(11, 20));
    expect(kept).toMatchObject({ above: 11, earlier: true, cursor: 20 });
    // the shelf holds envelopes: not a word of the lines, nor the session's id
    expect(where.everything()).not.toContain("line 15");
    expect(where.everything()).not.toContain(key);
  });

  it("paint in the frame the session opens in, before any read has answered", async () => {
    const key = await visit(11, 20);
    let answer: (value: ReadAnswer) => void = () => {};
    const slow = hostAnswering(() => new Promise<ReadAnswer>((resolve) => (answer = resolve)) as unknown as ReadAnswer);
    useCode.getState().attach(slow.host);
    useCode.getState().open(slow.key);
    // the read has been asked and is still on its way
    expect(slow.asked).toEqual([{ last: true }]);
    const thread = useCode.getState().threads[key];
    expect(thread?.lines).toEqual(lines(11, 20));
    expect(thread).toMatchObject({ loaded: true, asking: false, settled: true, cached: true, above: 11, cursor: 20 });
    answer(page(11, 20));
    await vi.advanceTimersByTimeAsync(20);
    expect(useCode.getState().threads[key]?.cached).toBeUndefined();
  });

  it("keep which lines your Sylo sent, so the cache paints them as its words and not as the person's", async () => {
    const from = { app: "chat", by: "sylo", seq: 4 } as const;
    const { host, key } = hostAnswering(() => page(11, 20, { bySylo: [{ at: 3, from }, { at: 5 }] }));
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    await flush();
    resetCode();
    expect(readKeptThread(key, HOST)?.sylo).toEqual([{ line: 3, from }, { line: 5 }]);
    // painted: the marks are on the thread before any read answers, with the lines they belong to
    let answer: (value: ReadAnswer) => void = () => {};
    const slow = hostAnswering(() => new Promise<ReadAnswer>((resolve) => (answer = resolve)) as unknown as ReadAnswer);
    useCode.getState().attach(slow.host);
    useCode.getState().open(slow.key);
    const thread = useCode.getState().threads[key];
    expect(thread?.cached).toBe(true);
    expect(thread?.syloSaid).toEqual([{ line: 3, from }, { line: 5 }]);
    const rows = foldLines(thread?.lines ?? [], { harness: "claude", working: false, from: thread?.top ?? 0, bySylo: thread?.syloSaid ?? [] });
    expect(rows.length).toBeGreaterThan(0);
    answer(page(11, 20));
    await vi.advanceTimersByTimeAsync(20);
  });

  it("keep a mark only with a line the slot still holds, when the newest lines are all it takes", async () => {
    const from = { app: "chat", by: "sylo", seq: 4 } as const;
    // 650 lines: the slot keeps the newest 600, so the first 50 (and a mark on one of them) are left out
    const { host, key } = hostAnswering(() =>
      page(1, 650, {
        bySylo: [
          { at: 5, from },
          { at: 639, from },
        ],
      }),
    );
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    await flush();
    resetCode();
    const kept = readKeptThread(key, HOST);
    expect(kept?.top).toBe(50);
    expect(kept?.lines.length).toBe(KEEP_LINES);
    expect(kept?.sylo).toEqual([{ line: 639, from }]);
  });

  it("keep when the lines were said with them, and paint them from the slot before any read answers", async () => {
    // the first and the third of four lines are dated
    const { host, key } = hostAnswering(() => page(11, 14, { times: [5_000, 0, 9_000_000, 0] }));
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    await flush();
    resetCode();
    expect(readKeptThread(key, HOST)?.ats).toEqual([
      { line: 0, at: 5_000 },
      { line: 2, at: 9_000_000 },
    ]);
    let answer: (value: ReadAnswer) => void = () => {};
    const slow = hostAnswering(() => new Promise<ReadAnswer>((resolve) => (answer = resolve)) as unknown as ReadAnswer);
    useCode.getState().attach(slow.host);
    useCode.getState().open(slow.key);
    expect(useCode.getState().threads[key]?.ats).toEqual([
      { line: 0, at: 5_000 },
      { line: 2, at: 9_000_000 },
    ]);
    answer(page(11, 14));
    await vi.advanceTimersByTimeAsync(20);
  });

  it("refuse a time that is not a line with a time", () => {
    const base = { v: 2, host: "h", key: "k", lines: ["says: a"], cursor: 1, above: 1, earlier: false, at: 1 };
    expect(isKeptThread({ ...base, ats: [{ line: 0, at: 1000 }] })).toBe(true);
    expect(isKeptThread({ ...base, ats: [{ line: 0, at: 0 }] })).toBe(false);
    expect(isKeptThread({ ...base, ats: [{ line: "0", at: 1000 }] })).toBe(false);
  });

  it("refuse a mark that is not a line with a source", () => {
    const base = { v: 2, host: "h", key: "k", lines: ["says: a"], cursor: 1, above: 1, earlier: false, at: 1 };
    expect(isKeptThread({ ...base, sylo: [{ line: 0, from: { app: "chat", by: "sylo", seq: 4 } }, { line: 0 }] })).toBe(true);
    expect(isKeptThread({ ...base, sylo: [{ line: "0" }] })).toBe(false);
    expect(isKeptThread({ ...base, sylo: [{ line: 0, from: { app: "nope" } }] })).toBe(false);
  });

  it("are carried on from the host's cursor they were read to: the lines it grew by come after them, and nothing shows twice", async () => {
    const key = await visit(11, 20);
    // the session has gone on: 21 to 25 are new
    const { host, asked } = hostAnswering(() => page(16, 25));
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    const thread = useCode.getState().threads[key];
    expect(thread?.lines).toEqual(lines(11, 25));
    expect(new Set(thread?.lines).size).toBe(thread?.lines.length);
    expect(thread).toMatchObject({ above: 11, cursor: 25, hasEarlier: true, cached: undefined });
    // the newest page was asked beside it, for a session that is more than a page ahead
    expect(asked).toEqual([{ last: true }]);
  });

  it("are replaced by the newest page whole when the read after them has more waiting: no line is laid over another by a number", async () => {
    const key = await visit(11, 20);
    const { host } = hostAnswering(() => page(100, 160));
    // the lines after the painted ones are more than a page: the host says more waits
    host.read = () => Promise.resolve({ lines: lines(21, 80), cursor: 80, state: "waiting", more: true });
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    const thread = useCode.getState().threads[key];
    expect(thread?.lines).toEqual(lines(100, 160));
    expect(thread).toMatchObject({ above: 100, cursor: 160, hasEarlier: true });
  });

  it("keep the keys of the rows on screen when the first read settles them: the count a row is keyed by does not move", async () => {
    const key = await visit(11, 20);
    const keysOf = (thread: { readonly lines: readonly string[]; readonly top: number } | undefined) =>
      foldLines(thread?.lines ?? [], { harness: "claude", working: false, from: thread?.top ?? 0 }).map((row) => `${row.key}=${"text" in row ? row.text : ""}`);
    let answer: (value: ReadAnswer) => void = () => {};
    // the session has gone on: the read joins on to the painted lines and brings new ones
    const slow = hostAnswering(() => new Promise<ReadAnswer>((resolve) => (answer = resolve)) as unknown as ReadAnswer);
    useCode.getState().attach(slow.host);
    useCode.getState().open(slow.key);
    const painted = useCode.getState().threads[key];
    expect(painted).toMatchObject({ top: 0, baseline: 10, cached: true });
    const before = keysOf(painted);
    answer(page(16, 25));
    await vi.advanceTimersByTimeAsync(20);
    const settled = useCode.getState().threads[key];
    expect(settled).toMatchObject({ top: 0, baseline: 15 });
    // every row that was on screen has the key it had, with what it said
    expect(keysOf(settled).slice(0, before.length)).toEqual(before);
    expect(new Set(keysOf(settled).map((one) => one.split("=")[0])).size).toBe(settled?.lines.length);
  });

  it("are painted at the place in the key count they were kept at, so a place kept for a row still names it", async () => {
    const { host, key } = hostAnswering(() => page(11, 20));
    host.readTail = (_session, place) => Promise.resolve("before" in place ? page(5, 10, { earlier: true }) : page(11, 20));
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    // a page above came in: the first line held is 6 places below where the thread opened
    expect(await useCode.getState().showEarlier()).toBe(true);
    await flush();
    const before = useCode.getState().threads[key];
    expect(before).toMatchObject({ top: -6, above: 5 });
    const keysOf = (thread: { readonly lines: readonly string[]; readonly top: number } | undefined) =>
      foldLines(thread?.lines ?? [], { harness: "claude", working: false, from: thread?.top ?? 0 }).map((row) => row.key);
    expect(readKeptThread(key, HOST)).toMatchObject({ above: 5, top: -6 });
    resetCode();
    let answer: (value: ReadAnswer) => void = () => {};
    const slow = hostAnswering(() => new Promise<ReadAnswer>((resolve) => (answer = resolve)) as unknown as ReadAnswer);
    useCode.getState().attach(slow.host);
    useCode.getState().open(slow.key);
    const painted = useCode.getState().threads[key];
    expect(painted).toMatchObject({ top: -6, baseline: 10 });
    expect(keysOf(painted)).toEqual(keysOf(before));
    answer(page(11, 20));
    await vi.advanceTimersByTimeAsync(20);
    expect(keysOf(useCode.getState().threads[key])).toEqual(keysOf(before));
  });

  it("are settled by the newest page alone: it takes their place whole, whatever it begins at", () => {
    const held = { lines: lines(11, 20), above: 11, hasEarlier: true };
    // the host's numbers are raw lines, so no page can be laid over the lines held by one: even a page that begins right after them stands alone
    expect(reconciled(held, page(21, 25))).toMatchObject({ lines: lines(21, 25), above: 21, hasEarlier: true, joined: false });
    expect(reconciled(held, page(5, 25))).toMatchObject({ lines: lines(5, 25), above: 5, hasEarlier: true });
    expect(reconciled(held, page(40, 45))).toMatchObject({ lines: lines(40, 45), above: 40 });
    expect(reconciled(held, page(11, 18)).lines).toEqual(lines(11, 18));
  });

  it("stay when the read is refused, with the reason said under them, and are settled when a read comes", async () => {
    const key = await visit(11, 20);
    let refuse = true;
    // not `offline`: a thread with lines says that only once it lasts (./store.ts OFFLINE_NOTE_AFTER_MS), and a scripted host has no poll to ask again
    const { host } = hostAnswering(() => (refuse ? { ok: false, code: "not_found" } : page(11, 22)));
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    expect(useCode.getState().threads[key]).toMatchObject({ lines: lines(11, 20), loaded: true, cached: true, refusal: { code: "not_found" } });
    refuse = false;
    await useCode.getState().tryAgain();
    expect(useCode.getState().threads[key]).toMatchObject({ lines: lines(11, 22), refusal: undefined });
    expect(useCode.getState().threads[key]?.cached).toBeUndefined();
  });

  it("start over from the first line when the Mac cannot read from the end, and show nothing twice", async () => {
    const key = await visit(11, 20);
    // a Mac below the minor answers `last` with a page from the first line and no word of what is above
    const { host } = hostAnswering(() => ({ lines: lines(1, 12), cursor: 12, state: "waiting", more: false }));
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(50);
    expect(useCode.getState().threads[key]?.lines).toEqual(lines(1, 12));
  });

  it("are painted only for the session they were kept for, and not when they have gone stale", async () => {
    const key = await visit(11, 20);
    expect(readKeptThread("another-session", HOST)).toBeUndefined();
    expect(readKeptThread(key, HOST, Date.now() + 8 * 24 * 60 * 60 * 1000)).toBeUndefined();
    expect(readKeptThread(key, HOST)).toBeDefined();
  });

  it("are bounded: the newest 600 lines, within the characters a slot takes, with where they begin", () => {
    const many = Array.from({ length: 900 }, (_, i) => line(i + 1));
    const kept = bounded(many, 1, false);
    expect(kept.lines).toHaveLength(KEEP_LINES);
    // lines were left out: where the page above begins is not known (the host's numbers are raw, a count of lines is not one)
    expect(kept).toMatchObject({ above: 0, earlier: true });
    expect(kept.lines.at(-1)).toBe(line(900));
    const long = Array.from({ length: 100 }, () => "x".repeat(12_000));
    const cut = bounded(long, 5, false);
    expect(cut.lines.join("").length).toBeLessThanOrEqual(KEEP_CHARS + 12_000);
    expect(cut.lines.length).toBeLessThan(100);
    expect(cut.above).toBe(0);
    expect(bounded(many.slice(0, 5), 5, false).above).toBe(5);
    expect(isKeptThread({ v: 2, host: "h", key: "k", lines: ["a"], cursor: 1, above: 1, earlier: false, at: 1 })).toBe(true);
    // a slot of the first version may carry a count for where it begins: it is not read
    expect(isKeptThread({ v: 1, host: "h", key: "k", lines: ["a"], cursor: 1, above: 1, earlier: false, at: 1 })).toBe(false);
    expect(isKeptThread({ v: 2, host: "h", key: "k", lines: [1], cursor: 1, above: 1, earlier: false, at: 1 })).toBe(false);
  });

  it("are kept for the newest few sessions only, the oldest slot given back", async () => {
    const keys = Array.from({ length: KEEP_THREADS + 1 }, (_, i) => `session-${i}`);
    for (const key of keys) {
      useKept.getState().note(key, "host-a");
      expect(useKept.getState().threads[slotOf("host-a", key)]).toBeDefined();
      await vi.advanceTimersByTimeAsync(5);
    }
    expect(Object.keys(useKept.getState().threads)).toHaveLength(KEEP_THREADS);
    expect(useKept.getState().threads[slotOf("host-a", "session-0")]).toBeUndefined();
  });
});

/** The cache's slots on the shelf (`s:<n>`: the index's own, and each session's), counted without opening them. */
const slotsOnShelf = () =>
  where
    .everything()
    .split("\n")
    .filter((entry) => /^s:\d+=/.test(entry)).length;
const factsOf = (n: number) => ({ lines: lines(1, 3 + n), cursor: 3 + n, above: 1, top: 0, hasEarlier: false, loaded: true, settled: true });

describe("the slots of lines on the shelf", () => {
  const keepMany = async (count: number) => {
    const keys = Array.from({ length: count }, (_, i) => `session-${i}`);
    for (const [n, key] of keys.entries()) {
      useCode.setState((s) => ({ threads: { ...s.threads, [key]: factsOf(n) as never } }));
      keepThread(useCode, key, "host-a");
      // a change a moment later is written
      useCode.setState((s) => ({ threads: { ...s.threads, [key]: factsOf(n + 1) as never } }));
      await flush();
    }
    return keys;
  };

  it("give back the slot of a session the index lets go of, and turning Coding sessions off leaves none", async () => {
    const keys = await keepMany(KEEP_THREADS + 3);
    const held = keys.filter((key) => readCached(slotOf("host-a", key), isKeptThread) !== undefined);
    // the newest few are on the shelf, the rest are gone from it as from the index: nothing of an evicted session stays
    expect(held).toEqual(keys.slice(3));
    expect(slotsOnShelf()).toBe(KEEP_THREADS + 1);
    forgetKept();
    expect(slotsOnShelf()).toBe(0);
    for (const key of keys) expect(readCached(slotOf("host-a", key), isKeptThread)).toBeUndefined();
  });

  it("are not written again by what was waiting when Coding sessions was turned off", async () => {
    await keepMany(2);
    useKept.getState().setOpen("session-1");
    useKept.getState().setPlace("session-1", { id: "row-3", offset: 0, last: "row-9" });
    forgetKept();
    await flush();
    expect(readCached(KEPT_SLOT, (value): value is unknown => value !== undefined)).toBeUndefined();
    expect(slotsOnShelf()).toBe(0);
  });

  it("are painted for the computer the session is on, and for no other that has the same id", async () => {
    const key = await visit(11, 20);
    let answer: (value: ReadAnswer) => void = () => {};
    const { host } = hostAnswering(() => new Promise<ReadAnswer>((resolve) => (answer = resolve)) as unknown as ReadAnswer);
    useCode.getState().attach(host);
    // the list puts this session on another computer
    useCode.setState((s) => ({
      snapshot: { ...s.snapshot, sessions: s.snapshot.sessions.map((one) => (one.key === key ? { ...one, hostId: "host-other" } : one)) },
    }));
    useCode.getState().open(key);
    expect(useCode.getState().threads[key]?.lines ?? []).toEqual([]);
    answer(page(11, 20));
    await vi.advanceTimersByTimeAsync(20);
  });
});

describe("a session the index gave back", () => {
  it("is kept again when it is opened in the same run, and then is the newest", async () => {
    const first = await visit(11, 20);
    // eight others are opened after it: the index gives it back, its slot leaves the shelf
    for (let n = 0; n < KEEP_THREADS; n += 1) {
      useKept.getState().note(`other-${n}`, HOST);
      await vi.advanceTimersByTimeAsync(5);
    }
    expect(readKeptThread(first, HOST)).toBeUndefined();
    // it is opened again: read, kept, and the newest
    const { host } = hostAnswering(() => page(11, 20));
    useCode.getState().attach(host);
    useCode.getState().open(first);
    await vi.advanceTimersByTimeAsync(20);
    await flush();
    expect(readKeptThread(first, HOST)).toBeDefined();
    expect(Object.keys(useKept.getState().threads)).toHaveLength(KEEP_THREADS);
    expect(useKept.getState().threads[slotOf(HOST, first)]).toBeDefined();
  });
});

describe("where a session's list starts", () => {
  const row = (id: string) => ({ id });
  const rows = [row("a"), row("b"), row("c"), row("d")];
  it("names the row by its id as well as its index, so the list finds it again when rows are added above", () => {
    expect(startOf({ id: "b", offset: -10, last: "d" }, rows)).toEqual({ id: "b", index: 1, offset: -10, fresh: false });
  });

  it("is nothing for a first open, a session left at its end, or a row the session no longer has", () => {
    expect(startOf(undefined, rows)).toBeUndefined();
    expect(startOf({ id: "gone", offset: 0, last: "d" }, rows)).toBeUndefined();
    useKept.getState().setPlace("s1", { id: "b", offset: 0, last: "d" });
    useKept.getState().setPlace("s1", null);
    expect(startOf(useKept.getState().places.s1, rows)).toBeUndefined();
  });
});

describe("the open session and where each was left", () => {
  it("come back after the app is closed and opened again, and a session left at its end keeps no place", async () => {
    useKept.getState().setOpen("session-b");
    useKept.getState().setPlace("session-b", { id: "row-30", offset: -42, last: "row-60" });
    useKept.getState().setPlace("session-c", { id: "row-3", offset: 0, last: "row-9" });
    // back at the end: nothing is kept
    useKept.getState().setPlace("session-c", null);
    await flush();
    // the app is closed (written first), and opened again with nothing in memory
    closeCache({ wipe: false });
    useKept.getState().reset();
    expect(useKept.getState().open).toBeUndefined();
    openCache(sealer, where);
    expect(useKept.getState().open).toBe("session-b");
    expect(useKept.getState().places["session-b"]).toMatchObject({ id: "row-30", offset: -42, last: "row-60" });
    expect(useKept.getState().places["session-c"]).toBeUndefined();
    const rows = [{ id: "row-1" }, { id: "row-30" }, { id: "row-60" }, { id: "row-61" }];
    // newer rows came since it was left
    expect(startOf(useKept.getState().places["session-b"], rows)).toEqual({ id: "row-30", index: 1, offset: -42, fresh: true });
    // a row the session no longer has, and a session left at its end, start at the end
    expect(startOf({ id: "gone", offset: 0, last: undefined }, rows)).toBeUndefined();
    expect(startOf(undefined, rows)).toBeUndefined();
  });

  it("show the session that was open when none is named, while the host still lists it, and the newest otherwise", () => {
    expect(rememberedOpen("b", ["a", "b"], true)).toBe("b");
    expect(rememberedOpen("b", [], false)).toBe("b");
    expect(rememberedOpen("b", ["a"], true)).toBeUndefined();
    expect(rememberedOpen(undefined, ["a"], true)).toBeUndefined();
  });
});

describe("a fresh start opens the session that was left", () => {
  const listed = ["a", "b", "c"];
  /** What the bare address (`/code`) shows: no session named, the list as the host gave it, the newest first. */
  const bare = () => chosenSession({ named: undefined, left: useKept.getState().open, listed, loaded: true, first: "a" });
  /** What a deep link (`/code/<key>`) shows and keeps: the screen's choice, then its write. */
  const link = (key: string) => {
    const shown = chosenSession({ named: key, left: useKept.getState().open, listed, loaded: true, first: "a" });
    if (shown !== undefined) keepOpen(shown);
    return shown;
  };
  /** The app killed and started again: nothing in memory, the slot read back from the shelf. No timer runs in between. */
  const restart = () => {
    closeCache({ wipe: false });
    useKept.getState().reset();
    openCache(sealer, where);
  };

  it("any session opened (a list tap, a new session) is the one the bare address shows after a restart, though the app dies before the write is due", () => {
    expect(bare()).toBe("a");
    link("b");
    // on the shelf already, with no timer having run
    expect(readCached(KEPT_SLOT, (value): value is KeptIndex => typeof value === "object")?.open).toBe("b");
    restart();
    expect(useKept.getState().open).toBe("b");
    expect(bare()).toBe("b");
  });

  it("a deep link wins over the kept session, and becomes the kept one", () => {
    link("b");
    restart();
    expect(link("c")).toBe("c");
    expect(useKept.getState().open).toBe("c");
    restart();
    expect(bare()).toBe("c");
  });

  it("falls back to the newest when the kept session is no longer listed, and shows it while the list has not come", () => {
    link("b");
    restart();
    expect(chosenSession({ named: undefined, left: "b", listed: ["a", "c"], loaded: true, first: "a" })).toBe("a");
    expect(chosenSession({ named: undefined, left: "b", listed: [], loaded: false, first: undefined })).toBe("b");
  });

  it("never writes the newest as a choice: a bare address leaves the kept session alone", () => {
    link("b");
    expect(bare()).toBe("b");
    restart();
    expect(useKept.getState().open).toBe("b");
  });
});

describe("turning Coding sessions off, and signing out", () => {
  const slotsAre = (key: string, kept: boolean) => {
    const named = useKept.getState().threads[key];
    expect(readKeptThread(key, HOST) !== undefined).toBe(kept);
    expect(readCached(KEPT_SLOT, (value): value is KeptIndex => typeof value === "object") !== undefined).toBe(kept);
    return named;
  };

  it("leave no Remote cache: the lines, the open session and the places are dropped from the shelf", async () => {
    const key = await visit(11, 20);
    useKept.getState().setOpen(key);
    useKept.getState().setPlace(key, { id: "row-3", offset: 0, last: "row-9" });
    await flush();
    slotsAre(key, true);
    forgetKept();
    expect(readKeptThread(key, HOST)).toBeUndefined();
    expect(readCached(slotOf(HOST, key), isKeptThread)).toBeUndefined();
    expect(readCached(KEPT_SLOT, (value): value is KeptIndex => typeof value === "object")).toBeUndefined();
    expect(useKept.getState()).toMatchObject({ open: undefined, threads: {}, places: {} });
    // and nothing is written again for what was open
    await flush();
    expect(readKeptThread(key, HOST)).toBeUndefined();
  });

  it("one session deleted: its lines, place and open key go from this device, and every other session keeps its own", async () => {
    const gone = await visit(11, 20);
    // another session of the same shelf, with its own lines
    useCode.setState((s) => ({ threads: { ...s.threads, "session-keep": factsOf(1) as never } }));
    keepThread(useCode, "session-keep", "host-a");
    useCode.setState((s) => ({ threads: { ...s.threads, "session-keep": factsOf(2) as never } }));
    useKept.getState().setOpen(gone);
    useKept.getState().setPlace(gone, { id: "row-3", offset: 0, last: "row-9" });
    useKept.getState().setPlace("session-keep", { id: "row-5", offset: 0, last: "row-9" });
    await flush();
    expect(readKeptThread(gone, HOST)).toBeDefined();
    expect(readCached(slotOf("host-a", "session-keep"), isKeptThread)).toBeDefined();
    forgetKeptSession(gone);
    expect(readKeptThread(gone, HOST)).toBeUndefined();
    expect(readCached(slotOf(HOST, gone), isKeptThread)).toBeUndefined();
    expect(useKept.getState().open).toBeUndefined();
    expect(useKept.getState().places[gone]).toBeUndefined();
    expect(useKept.getState().threads[slotOf(HOST, gone)]).toBeUndefined();
    // the other session is as it was
    expect(readCached(slotOf("host-a", "session-keep"), isKeptThread)).toBeDefined();
    expect(useKept.getState().places["session-keep"]).toMatchObject({ id: "row-5" });
    // and nothing is written back for what was forgotten
    await flush();
    expect(readKeptThread(gone, HOST)).toBeUndefined();
    expect(readCached(KEPT_SLOT, (value): value is KeptIndex => typeof value === "object")).toMatchObject({ places: { "session-keep": { id: "row-5" } } });
    // a session that was never kept is no error
    forgetKeptSession("never-kept");
  });

  it("do the same when the cache opens after the launch finds Remote off", async () => {
    const key = await visit(11, 20);
    useKept.getState().setOpen(key);
    await flush();
    closeCache({ wipe: false });
    useKept.getState().reset();
    // a launch: Remote is found off before the shelf has been opened
    forgetKept();
    openCache(sealer, where);
    expect(readKeptThread(key, HOST)).toBeUndefined();
    expect(useKept.getState().open).toBeUndefined();
    expect(where.everything()).not.toContain("remote");
  });

  it("are dropped by the turn-off the layout makes, once the record is the person's own word, and not before", async () => {
    const key = await visit(11, 20);
    useKept.getState().setOpen(key);
    useKept.getState().setPlace(key, { id: "row-3", offset: 0, last: "row-9" });
    writeCached(WORDS_SLOT, { v: 1 });
    await flush();
    expect(slotsOnShelf()).toBeGreaterThan(0);
    // "not added" on a first frame may be a guess: nothing leaves the cache
    codeTurnedOff(false, () => true);
    expect(readKeptThread(key, HOST)).toBeDefined();
    codeTurnedOff(true, () => true);
    expect(readCached(WORDS_SLOT, (value): value is unknown => value !== undefined)).toBeUndefined();
    expect(slotsOnShelf()).toBe(0);
    expect(readKeptThread(key, HOST)).toBeUndefined();
  });

  it("are kept when Remote is found on by the time the cache opens", async () => {
    const key = await visit(11, 20);
    await flush();
    closeCache({ wipe: false });
    useKept.getState().reset();
    let off = true;
    forgetKept(() => off);
    off = false;
    openCache(sealer, where);
    expect(readKeptThread(key, HOST)).toBeDefined();
  });

  it("are cancelled by Remote being turned on again before the cache opens", async () => {
    const key = await visit(11, 20);
    await flush();
    closeCache({ wipe: false });
    useKept.getState().reset();
    forgetKept();
    // on again: a session is opened and kept
    useKept.getState().note("session-new", "host-a");
    const { host } = hostAnswering(() => page(1, 3));
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    openCache(sealer, where);
    await vi.advanceTimersByTimeAsync(20);
    await flush();
    expect(readKeptThread(host.focus ?? "", HOST)).toBeDefined();
    expect(readKeptThread(key, HOST)).toBeDefined();
  });

  it("are wiped with the shelf at sign-out: nothing of the last account is held or comes back", async () => {
    const key = await visit(11, 20);
    useKept.getState().setOpen(key);
    await flush();
    closeCache({ wipe: true });
    expect(useKept.getState()).toMatchObject({ open: undefined, threads: {}, places: {} });
    expect(where.everything()).toBe("");
    openCache({ ...sealer, owner: "b.d1" }, where);
    expect(readKeptThread(key, HOST)).toBeUndefined();
    expect(useKept.getState().open).toBeUndefined();
  });
});

describe("what is kept of where a list stands", () => {
  const place = { id: "5-0", offset: -40, last: "9-0" };
  it("is the measured place while the reader is away, and the end (nothing kept) whenever they are not", () => {
    expect(placeToKeep(true, place)).toEqual(place);
    expect(placeToKeep(true, null)).toBeNull();
    // a reader who has not left the end, though the list stood short of it for a moment: the end, never an offset
    expect(placeToKeep(false, place)).toBeNull();
    expect(placeToKeep(false, null)).toBeNull();
    // nothing to say yet
    expect(placeToKeep(true, undefined)).toBeUndefined();
    expect(placeToKeep(false, undefined)).toBeUndefined();
  });
});
