import { beforeEach, describe, expect, it } from "vitest";

import type { EarnedSticker, StickersBook, StickersSource } from "../source";
import { followStickers, unseenOf } from "./follow";
import { EMPTY_QUEUE, showIds } from "./queue";
import { finishShowing, keepShowing, setOnboarding, showNext, useCelebration } from "./store";

const earned = (id: string, at: number, seen = false, quiet = false): EarnedSticker => ({ id, at, seen, species: "fox", ...(quiet ? { quiet } : {}) });

/** A source over a book it holds, as the pod's reaches a device: what `markSeen` was told, and a way to change the book. */
function bookSource(start: StickersBook) {
  let book = start;
  const listeners = new Set<() => void>();
  const told: [string[], boolean | undefined][] = [];
  const source: StickersSource = {
    read: () => book,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    markSeen: (ids, introduced) => void told.push([[...ids], introduced]),
  };
  const set = (next: Partial<StickersBook>) => {
    book = { ...book, ...next };
    for (const fn of listeners) fn();
  };
  return { source, told, set };
}

const BOOK: StickersBook = { ready: true, earned: [], offered: [], introduced: false };

/** The host keeping the card on show: its ids, said seen. */
function keepNext(): string[] | null {
  if (!showNext()) return null;
  const { showing } = useCelebration.getState();
  keepShowing();
  finishShowing();
  return showing ? showIds(showing.show) : null;
}

beforeEach(() => useCelebration.setState({ queue: EMPTY_QUEUE, introduced: true, onboarding: false, showing: null }));

describe("the celebration following the sticker book", () => {
  it("queues only what is earned and unseen, in the look it was earned in, and nothing of a book not yet here", () => {
    expect(unseenOf({ ...BOOK, ready: false, earned: [earned("a", 1)] })).toEqual([]);
    expect(unseenOf({ ...BOOK, earned: [earned("a", 1, true), earned("b", 2), earned("c", 3, false, true)] })).toEqual([
      { id: "b", at: 2, species: "fox" },
      { id: "c", at: 3, species: "fox", quiet: true },
    ]);
  });

  it("never queues a retired sticker: it was earned before, stays in the book as it was, and is not celebrated again", () => {
    const retired = [earned("hello-named", 1), earned("tog-pinned", 2, false, true), earned("beat-three", 3), earned("sec-night-owl", 4, false, true)];
    expect(unseenOf({ ...BOOK, earned: retired })).toEqual([]);
    // among stickers still awarded, only those are queued
    expect(unseenOf({ ...BOOK, earned: [...retired, earned("day-routine", 5), earned("mem-page-one", 6, false, true)] })).toEqual([
      { id: "day-routine", at: 5, species: "fox" },
      { id: "mem-page-one", at: 6, species: "fox", quiet: true },
    ]);
  });

  it("celebrates nothing for a live book holding only retired ones unseen", () => {
    const book: StickersBook = { ...BOOK, introduced: true, earned: [earned("hello-named", 1), earned("beat-three", 2)] };
    const { source, told } = bookSource(book);
    const stop = followStickers(source);
    expect(useCelebration.getState().queue.waiting).toEqual([]);
    expect(useCelebration.getState().queue.quiet).toEqual([]);
    expect(keepNext()).toBeNull();
    expect(told).toEqual([]);
    stop();
  });

  it("takes the book's introduced, and says the introduction back to the source with what the card kept", () => {
    const { source, told, set } = bookSource({ ...BOOK, earned: [earned("hello-kept-words", 1)] });
    const stop = followStickers(source);
    setOnboarding(true);
    expect(useCelebration.getState().introduced).toBe(false);
    // the recovery words alone introduce nothing
    expect(keepNext()).toBeNull();
    set({ earned: [earned("hello-kept-words", 1), earned("hello-connected", 2)] });
    expect(keepNext()).toEqual(["hello-connected", "hello-kept-words"]);
    expect(told).toEqual([[["hello-connected", "hello-kept-words"], true]]);
    expect(useCelebration.getState().introduced).toBe(true);
    stop();
  });

  it("never takes the introduction back for a book that arrives before your Sylo heard of it; a wiped book does", () => {
    const { source, set } = bookSource({ ...BOOK, earned: [earned("hello-connected", 1)] });
    const stop = followStickers(source);
    keepNext();
    // a new sticker arrives in a book that still says false (the seen frame is on its way): not "first" again
    set({ earned: [earned("hello-connected", 1), earned("mem-noted", 2)] });
    expect(useCelebration.getState().introduced).toBe(true);
    expect(useCelebration.getState().queue.waiting.map((each) => each.id)).toEqual(["mem-noted"]);
    set({ introduced: true });
    // wiped: your Sylo says false again
    set({ introduced: false, earned: [] });
    expect(useCelebration.getState().introduced).toBe(false);
    stop();
  });

  it("stops telling the source once it stops following", () => {
    const { source, told } = bookSource({ ...BOOK, introduced: true, earned: [earned("mem-noted", 1)] });
    const stop = followStickers(source);
    stop();
    keepNext();
    expect(told).toEqual([]);
  });

  it("drops from the queue what the book says another device celebrated", () => {
    const { source, set } = bookSource({ ...BOOK, introduced: true, earned: [earned("a", 1), earned("b", 2)] });
    const stop = followStickers(source);
    set({ earned: [earned("a", 1, true), earned("b", 2)] });
    expect(keepNext()).toEqual(["b"]);
    expect(keepNext()).toBeNull();
    stop();
  });

  it("lets go of the queue when the book goes away (signed out, an older Sylo), and follows the next book's introduced afresh", () => {
    const { source, told, set } = bookSource({ ...BOOK, introduced: false, earned: [earned("hello-connected", 1)] });
    const stop = followStickers(source);
    set({ ready: false, earned: [] });
    expect(keepNext()).toBeNull();
    expect(useCelebration.getState().introduced).toBe(true);
    // the next account's book, not introduced either: said so, though the last one said the same
    set({ ready: true, introduced: false, earned: [earned("day-done", 2)] });
    expect(useCelebration.getState().introduced).toBe(false);
    expect(keepNext()).toEqual(["day-done"]);
    expect(told).toEqual([[["day-done"], true]]);
    stop();
  });

  it("past onboarding, someone not introduced meets the book as one summary, and keeping it introduces it", () => {
    const { source, told } = bookSource({ ...BOOK, earned: [earned("hello-kept-words", 1, false, true), earned("mem-noted", 2, false, true)] });
    const stop = followStickers(source);
    const { showing } = (showNext(), useCelebration.getState());
    expect(showing?.show.kind).toBe("summary");
    keepShowing();
    finishShowing();
    expect(told).toEqual([[["hello-kept-words", "mem-noted"], true]]);
    expect(useCelebration.getState().introduced).toBe(true);
    stop();
  });

  it("follows the pretend book as it follows the live one: what is kept is seen in it (the dev states)", async () => {
    const { pretendSource, loadPretend, pretendEarn } = await import("../pretend");
    loadPretend("empty", () => true);
    const stop = followStickers(pretendSource);
    setOnboarding(true);
    pretendEarn(["hello-kept-words"], "fox", 1);
    expect(keepNext()).toBeNull();
    pretendEarn(["hello-connected"], "fox", 2);
    expect(keepNext()).toEqual(["hello-connected", "hello-kept-words"]);
    expect(pretendSource.read().introduced).toBe(true);
    expect(pretendSource.read().earned.every((each) => each.seen)).toBe(true);
    stop();
  });
});
