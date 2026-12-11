// How far along the collection is: the celebration's pack line and total (from the book without the card's stickers to the book with
// them), the book's counts moving from what this device last showed, dormant stickers never counted, secrets counted as the shelf says,
// and stored counts read back safely.
import { describe, expect, test } from "vitest";

import { type BuildHas, bookView } from "./book";
import { PRETEND_OFFERED, pretendBook } from "./pretend";
import {
  bookProgress,
  celebrationProgress,
  climbing,
  fillOf,
  PROGRESS_STACK_SCALE,
  progressStacks,
  readSeenCounts,
  sameCounts,
  seenCountsOf,
} from "./progress";
import type { EarnedSticker, StickersBook } from "./source";

const ALL: BuildHas = { connectors: true, autonomy: true, wallet: true, computerUse: true };
const NOW = new Date(2026, 9, 14, 12).getTime();
const some = () => pretendBook("some", NOW, () => true).book;
const earned = (id: string, i: number): EarnedSticker => ({ id, at: NOW + i, seen: false, species: "fox" });

describe("the celebration's progress", () => {
  test("one sticker: its pack from before to after, and the total, both of what the book shows", () => {
    const book = some();
    const p = celebrationProgress({ ...book, earned: [...book.earned, earned("mem-house-rules", 1)] }, ["mem-house-rules"], "mem-house-rules", ALL);
    const view = bookView(book, new Set(), ALL);
    const memory = view.shelves.find((shelf) => shelf.pack === "memory")!;
    const had = memory.slots.filter((slot) => slot.state === "earned").length;
    expect(p?.pack).toMatchObject({ pack: "memory", from: had, to: had + 1, of: memory.slots.length });
    // the pack is named as one: "Memory pack: 3 of 10", never a bare "in Memory"
    expect(p?.pack?.line).toBe(`Memory pack: ${had + 1} of ${memory.slots.length}`);
    expect(p?.total).toMatchObject({ from: view.collected, to: view.collected + 1, of: view.total });
    expect(p?.total.line).toBe(`${view.collected + 1} of ${view.total} stickers collected`);
    expect(p?.spoken).toBe(`${p?.pack?.line}. ${p?.total.line}.`);
  });

  test("a sticker the book hasn't heard of yet (a dev trigger) counts as just earned", () => {
    const book = some();
    const p = celebrationProgress(book, ["day-routine"], "day-routine", ALL);
    expect(p?.total.to).toBe(p!.total.from + 1);
    expect(p?.pack?.to).toBe(p!.pack!.from + 1);
  });

  test("the total never counts a dormant sticker, and the same total the book's header shows", () => {
    const book = some();
    const p = celebrationProgress(book, ["mem-house-rules"], "mem-house-rules", ALL)!;
    expect(p.total.of).toBe(bookView(book, new Set(), ALL).total);
    // the pretend pod offers 12 of the 14 awarded (purchase and calendar are dormant, never in the total), and the book keeps the five
    // retired stickers it earned in place: 12 + 5
    expect(p.total.of).toBe(PRETEND_OFFERED.length + 5);
    expect(p.total.of).toBe(17);
  });

  test("the fan and the summary: the total alone", () => {
    const book = some();
    const p = celebrationProgress(book, ["mem-house-rules", "day-sent", "beat-three"], null, ALL)!;
    expect(p.pack).toBeUndefined();
    expect(p.total.to - p.total.from).toBe(3);
    expect(p.spoken).toBe(`${p.total.line}.`);
  });

  test("a retired sticker's shelf counts only what was earned there: nothing is offered on it, so no slot waits", () => {
    const book = some();
    const p = celebrationProgress(book, ["sec-night-owl"], "sec-night-owl", ALL)!;
    expect(p.pack).toMatchObject({ pack: "secret", from: 0, to: 1, of: 1 });
    expect(p.pack?.line).toBe("Secret pack: 1 of 1");
  });

  test("an id this app doesn't know: the total only", () => {
    const p = celebrationProgress(some(), ["from-the-future"], "from-the-future", ALL)!;
    expect(p.pack).toBeUndefined();
    expect(p.total.to).toBe(p.total.from + 1);
  });

  test("before the book reaches this device: nothing (a count not known is never shown)", () => {
    const notYet: StickersBook = { ready: false, earned: [], offered: [], introduced: false };
    expect(celebrationProgress(notYet, ["mem-house-rules"], "mem-house-rules", ALL)).toBeUndefined();
  });
});

describe("the book's progress", () => {
  test("the first time: nothing moves", () => {
    const view = bookView(some(), new Set(), ALL);
    const p = bookProgress(view, null);
    expect(p.total.from).toBe(p.total.to);
    for (const count of Object.values(p.packs)) expect(count.from).toBe(count.to);
  });

  test("after a new sticker: the total and its shelf fill from what this device last showed", () => {
    const before = bookView(some(), new Set(), ALL);
    const last = seenCountsOf(before);
    const book = some();
    const after = bookView({ ...book, earned: [...book.earned, earned("day-routine", 1)] }, new Set(), ALL);
    const p = bookProgress(after, last);
    expect(p.total).toEqual({ from: before.collected, to: before.collected + 1, of: after.total });
    expect(p.packs.everyday?.to).toBe((p.packs.everyday?.from ?? 0) + 1);
    expect(p.packs.memory?.from).toBe(p.packs.memory?.to);
  });

  test("a shelf new since then fills from nothing; a count can only climb", () => {
    const view = bookView(some(), new Set(), ALL);
    const p = bookProgress(view, { total: 99, packs: { hello: 99 } });
    expect(p.total.from).toBe(p.total.to);
    expect(p.packs.hello?.from).toBe(p.packs.hello?.to);
    expect(p.packs.memory?.from).toBe(0);
    expect(climbing(-3, 2, 5)).toEqual({ from: 0, to: 2, of: 5 });
  });

  test("the newer shelf isn't remembered (it has no pack)", () => {
    const book = some();
    const view = bookView({ ...book, earned: [...book.earned, earned("from-the-future", 1)] }, new Set(), ALL);
    expect(Object.keys(seenCountsOf(view).packs)).not.toContain("newer");
  });
});

describe("stored counts", () => {
  test("read back only as this module wrote them", () => {
    expect(readSeenCounts({ total: 4, packs: { hello: 2, memory: 2 } })).toEqual({ total: 4, packs: { hello: 2, memory: 2 } });
    expect(readSeenCounts({ total: 4, packs: { hello: 2, nope: 1, memory: -1, rhythm: 1.5 } })).toEqual({ total: 4, packs: { hello: 2 } });
    for (const bad of [null, undefined, "x", 3, { total: "4", packs: {} }, { total: 4 }, { total: -1, packs: {} }]) expect(readSeenCounts(bad)).toBeNull();
  });

  test("the same counts aren't written twice", () => {
    expect(sameCounts({ total: 1, packs: { hello: 1 } }, { total: 1, packs: { hello: 1 } })).toBe(true);
    expect(sameCounts({ total: 1, packs: { hello: 1 } }, { total: 1, packs: { hello: 1, memory: 0 } })).toBe(false);
    expect(sameCounts(null, { total: 0, packs: {} })).toBe(false);
  });

  test("a bar's fill stays between empty and full", () => {
    expect(fillOf(3, 6)).toBe(0.5);
    expect(fillOf(0, 0)).toBe(0);
    expect(fillOf(9, 6)).toBe(1);
  });
});

describe("the progress row at a large text size", () => {
  test("stacks its two counts from text size 2.0, so the total is never squeezed into breaking inside a word, and keeps them beside each other below it", () => {
    expect(PROGRESS_STACK_SCALE).toBe(2);
    for (const scale of [1, 1.3, 1.5, 1.99]) expect(progressStacks(scale)).toBe(false);
    for (const scale of [2, 2.5, 3.1]) expect(progressStacks(scale)).toBe(true);
  });
});
