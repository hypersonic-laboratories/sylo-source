// The merge that builds a Remote thread's list: a page read from further back, the newest page read again, and a reconnect after the session went on are
// all merged by line number, so the items the list is given have unique ids in ascending order and a read never takes a row off a list that shows it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, WRITE_AFTER_MS } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";

import { createFixture } from "./fixture";
import { createStamps, itemsOf } from "./items";
import { keepIndex } from "./kept";
import { foldLines } from "./model";
import type { ReadAnswer, ReadResult } from "./source";
import { forgetStartKey, landed, resetCode, useCode } from "./store";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));

const memory = (): CacheShelf => {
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
  };
};
const sealer: CacheSealer = {
  owner: "a.d1",
  seal: (_slot, plain) => plain.map((byte) => byte ^ 0x5a),
  open: (_slot, envelope) => envelope.map((byte) => byte ^ 0x5a),
};

/** Line n of a session: the person asks on the odd lines and the program answers on the even ones. */
const line = (n: number) => (n % 2 === 1 ? `you said: question ${n}` : `says: answer ${n}`);
const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => line(from + i));
const page = (from: number, to: number, extra: Partial<ReadResult> = {}): ReadResult => ({
  lines: lines(from, to),
  cursor: to,
  state: "waiting",
  more: false,
  first: from,
  earlier: from > 1,
  ...extra,
});

/** The list's items for what the thread holds now, and the numbers their ids sort by. */
function itemsFor(key: string) {
  const thread = useCode.getState().threads[key];
  const rows = foldLines(thread?.lines ?? [], { harness: "claude", working: false, from: thread?.top ?? 0 });
  const items = itemsOf(rows, { state: "waiting", stamps: createStamps(() => 0, 0, 0) });
  const ids = items.map((it) => it.id);
  // a row's id counts from where the thread opened: lower for lines read in above it
  const place = (id: string) => Number(/(-?\d+)/.exec(id)?.[1]);
  return { ids, places: ids.map(place), items };
}
const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;
const ascending = (places: readonly number[]) => places.every((p, i) => i === 0 || p > (places[i - 1] ?? Number.NEGATIVE_INFINITY));

let answer: (place: { before?: number; last?: true }) => ReadAnswer;
/** What the session says after a line: nothing, unless a test has it go on. */
let following: (after: number) => ReadResult = (after) => ({ lines: [], cursor: after, state: "waiting", more: false });
function attach() {
  const host = createFixture("big", { hold: true });
  host.readTail = (_session, place) => Promise.resolve(answer(place as { before?: number; last?: true }));
  // the session says nothing after the lines the pages hold
  host.read = (_session, after) => Promise.resolve(following(after));
  useCode.getState().attach(host);
  return host.focus ?? "";
}

let stopIndex: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  following = (after) => ({ lines: [], cursor: after, state: "waiting", more: false });
  stopIndex = keepIndex();
  openCache(sealer, memory());
});
afterEach(() => {
  resetCode();
  stopIndex();
  forgetStartKey();
  closeCache({ wipe: true });
  vi.useRealTimers();
});

describe("the list's items as pages merge", () => {
  it("are unique and ascending as pages above come in, and every row shown stays", async () => {
    answer = (place) => ("before" in place ? page(Math.max(1, (place.before ?? 1) - 10), (place.before ?? 1) - 1) : page(41, 50));
    const key = attach();
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    let seen = itemsFor(key);
    expect(seen.ids).toHaveLength(10);
    for (let pageNo = 0; pageNo < 4; pageNo += 1) {
      expect(await useCode.getState().showEarlier()).toBe(true);
      const next = itemsFor(key);
      expect(unique(next.ids)).toBe(true);
      expect(ascending(next.places)).toBe(true);
      // nothing that was shown is gone, and the new rows are all above
      expect(next.ids.slice(next.ids.length - seen.ids.length)).toEqual(seen.ids);
      seen = next;
    }
    expect(seen.ids).toHaveLength(50);
    expect(useCode.getState().threads[key]).toMatchObject({ above: 1, hasEarlier: false });
  });

  it("are unique and ascending when the session is opened again over the lines the cache painted, and the read behind them joins on", async () => {
    answer = (place) => ("before" in place ? page(Math.max(1, (place.before ?? 1) - 10), (place.before ?? 1) - 1) : page(41, 50));
    const key = attach();
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    await useCode.getState().showEarlier();
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    // left and opened again: the 20 lines the cache holds are the first frame, and the read of the newest page (the session went on by two lines) follows
    resetCode();
    answer = () => page(41, 52);
    following = (after) => ({ lines: lines(after + 1, 52), cursor: 52, state: "waiting", more: false });
    attach();
    useCode.getState().open(key);
    const painted = itemsFor(key);
    expect(painted.ids).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(20);
    const after = itemsFor(key);
    expect(unique(after.ids)).toBe(true);
    expect(ascending(after.places)).toBe(true);
    // every row painted is still there, under the same id, and the two new lines are after them
    expect(after.ids.slice(0, painted.ids.length)).toEqual(painted.ids);
    expect(after.ids).toHaveLength(22);
  });

  it("hold when the session has not grown: the read behind a painted list finds nothing after it, and the rows shown are not replaced by fewer", async () => {
    answer = (place) => ("before" in place ? page(Math.max(1, (place.before ?? 1) - 10), (place.before ?? 1) - 1) : page(31, 40));
    const key = attach();
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    await useCode.getState().showEarlier();
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    resetCode();
    // opened again: the newest page the host answers is shorter than what is held, and what follows the lines held is nothing
    answer = () => page(36, 40);
    attach();
    useCode.getState().open(key);
    const painted = itemsFor(key);
    await vi.advanceTimersByTimeAsync(20);
    const after = itemsFor(key);
    expect(after.ids).toEqual(painted.ids);
    expect(useCode.getState().threads[key]).toMatchObject({ cursor: 40, cached: undefined });
  });

  it("are unique and ascending after a reconnect: a read from the cursor adds only the lines after the last", () => {
    const thread = {
      lines: lines(1, 10),
      cursor: 10,
      more: false,
      sent: [],
      markers: [],
      loaded: true,
      asking: false,
      final: false,
      baseline: 10,
      top: 0,
      settled: true,
      loadedAt: 0,
      earlier: [],
      earlierDone: true,
      hasEarlier: false,
      paging: false,
      earlierHas: false,
      earlierTop: 0,
      tasks: [],
    } as Parameters<typeof landed>[0];
    const parse = () => undefined;
    const next = landed(thread, { lines: lines(11, 14), cursor: 14, state: "waiting", more: false }, { fromEnd: false, unfollowable: false, parse });
    expect(next.lines).toEqual(lines(1, 14));
    // a reconnect that finds nothing new leaves the lines as they are
    const same = landed(next, { lines: [], cursor: 14, state: "waiting", more: false }, { fromEnd: false, unfollowable: false, parse });
    expect(same.lines).toEqual(lines(1, 14));
    expect(same.cursor).toBe(14);
  });
});
