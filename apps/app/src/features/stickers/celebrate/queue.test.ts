import { EVERY_STICKER } from "@sylo/protocol/client/stickers";
import { describe, expect, it } from "vitest";

import { type CelebrationQueue, collapseLadders, EMPTY_QUEUE, enqueue, forgetSeen, LADDERS, type QueuedSticker, type Show, showIds, takeNext } from "./queue";

const loud = (id: string, at = 1): QueuedSticker => ({ id, at });
const quiet = (id: string, at = 1): QueuedSticker => ({ id, at, quiet: true });

/** Plays the whole queue as the host does (take a burst's card, then the next), returning each show. */
function playAll(start: CelebrationQueue, introduced = true): Show[] {
  const shows: Show[] = [];
  let q = start;
  let intro = introduced;
  for (let next = takeNext(q, { introduced: intro }); next; next = takeNext(q, { introduced: intro })) {
    shows.push(next.show);
    q = next.queue;
    intro = true;
  }
  return shows;
}

/** The ids on a card, hero first. */
const ids = (show: Show | undefined) => (show ? showIds(show) : []);

describe("the celebration queue", () => {
  it("is empty to begin with", () => {
    expect(takeNext(EMPTY_QUEUE, { introduced: true })).toBeNull();
  });

  it("plays everything waiting as one card: the highest sticker, the rest as its fan", () => {
    const q = enqueue(EMPTY_QUEUE, [loud("link-mac", 2), loud("hello-connected", 1)]);
    const shows = playAll(q);
    expect(shows).toHaveLength(1);
    expect(shows[0]).toMatchObject({ kind: "fan", sticker: { id: "hello-connected" }, rest: [{ id: "link-mac" }], first: false });
    expect(ids(shows[0])).toEqual(["hello-connected", "link-mac"]);
  });

  it("leads with the pack that comes first (hello, connections, everyday, memory), the one earned first among equals", () => {
    const order = ["mem-page-one", "day-sent", "link-mac", "hello-connected"];
    const q = enqueue(
      EMPTY_QUEUE,
      order.map((id, i) => loud(id, i)),
    );
    const [card] = playAll(q);
    expect(card?.kind === "fan" && card.sticker.id).toBe("hello-connected");
    expect(ids(card)).toHaveLength(order.length);
    const same = enqueue(EMPTY_QUEUE, [loud("day-sent", 2), loud("day-routine", 1), loud("day-done", 3)]);
    expect(playAll(same)[0]).toMatchObject({ sticker: { id: "day-routine" } });
    // a sticker this build doesn't know leads last, and so does a retired one (its pack is no longer in the order)
    expect(playAll(enqueue(EMPTY_QUEUE, [loud("newer-one", 1), loud("mem-page-one", 2)]))[0]).toMatchObject({ sticker: { id: "mem-page-one" } });
    expect(playAll(enqueue(EMPTY_QUEUE, [loud("beat-week", 1), loud("mem-page-one", 2)]))[0]).toMatchObject({ sticker: { id: "mem-page-one" } });
  });

  it("never queues a sticker twice in a session, nor twice in one batch", () => {
    let q = enqueue(EMPTY_QUEUE, [loud("day-sent"), loud("day-sent")]);
    const first = takeNext(q, { introduced: true });
    expect(first?.show).toMatchObject({ kind: "one", sticker: { id: "day-sent" } });
    q = first?.queue ?? q;
    q = enqueue(q, [loud("day-sent")]);
    expect(takeNext(q, { introduced: true })).toBeNull();
  });

  it("queues one again when asked to (the dev triggers replay a sticker)", () => {
    let q = enqueue(EMPTY_QUEUE, [loud("day-sent")]);
    q = takeNext(q, { introduced: true })?.queue ?? q;
    q = enqueue(q, [loud("day-sent")], { again: true });
    expect(takeNext(q, { introduced: true })?.show).toMatchObject({ kind: "one", sticker: { id: "day-sent" } });
  });

  it("plays three as one card of three, and seven as one card with six behind it", () => {
    const three = enqueue(EMPTY_QUEUE, [loud("a", 1), loud("b", 2), loud("c", 3)]);
    expect(playAll(three).map((show) => show.kind)).toEqual(["fan"]);
    const seven = enqueue(
      EMPTY_QUEUE,
      ["a", "b", "c", "d", "e", "f", "g"].map((id, i) => loud(id, i)),
    );
    const shows = playAll(seven);
    expect(shows).toHaveLength(1);
    const fan = shows[0];
    expect(fan?.kind === "fan" && fan.sticker.id).toBe("a");
    expect(fan?.kind === "fan" && fan.rest.map((each) => each.id)).toEqual(["b", "c", "d", "e", "f", "g"]);
    expect(ids(fan)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
  });

  it("plays what arrives after a card as the next burst, one card again", () => {
    let q = enqueue(EMPTY_QUEUE, [loud("a", 1), loud("b", 2)]);
    q = takeNext(q, { introduced: true })?.queue ?? q;
    q = enqueue(q, [loud("c", 3), loud("d", 4)]);
    expect(playAll(q).map((show) => ids(show))).toEqual([["c", "d"]]);
  });

  it("keeps a small sticker (the first note) from calling a burst: it waits, earned and in the book, for something bigger", () => {
    let q = enqueue(EMPTY_QUEUE, [loud("mem-noted", 1)]);
    expect(takeNext(q, { introduced: true })).toBeNull();
    expect(q.waiting).toHaveLength(1);
    // the next big one takes it along, behind it
    q = enqueue(q, [loud("link-mac", 6)]);
    const card = takeNext(q, { introduced: true });
    expect(card?.show).toMatchObject({ kind: "fan", sticker: { id: "link-mac" } });
    expect(ids(card?.show)).toEqual(["link-mac", "mem-noted"]);
    expect(card?.queue.waiting).toEqual([]);
  });

  it("lets a small sticker alone wait while a bigger one alone is a burst", () => {
    expect(takeNext(enqueue(EMPTY_QUEUE, [loud("mem-noted", 1)]), { introduced: true })).toBeNull();
    expect(takeNext(enqueue(EMPTY_QUEUE, [loud("mem-page-one", 1)]), { introduced: true })?.show).toMatchObject({ kind: "one" });
  });

  it("plays small stickers on the next quiet card when nothing bigger comes", () => {
    const q = enqueue(EMPTY_QUEUE, [loud("mem-noted", 5), quiet("hello-imported", 1), quiet("link-mac", 2)]);
    const card = takeNext(q, { introduced: true });
    expect(card?.show).toMatchObject({ kind: "summary" });
    expect(ids(card?.show)).toEqual(["hello-imported", "link-mac", "mem-noted"]);
  });

  it("sums a late burst (something earned on an earlier day) up in one card", () => {
    const q = enqueue(EMPTY_QUEUE, [loud("link-mac", 1), loud("day-done", 2), loud("mem-page-one", 3)]);
    const card = takeNext(q, { introduced: true, late: true });
    expect(card?.show).toMatchObject({ kind: "summary", busy: true });
    expect(ids(card?.show)).toEqual(["link-mac", "day-done", "mem-page-one"]);
    // one sticker alone is still its own card
    expect(takeNext(enqueue(EMPTY_QUEUE, [loud("link-mac", 1)]), { introduced: true, late: true })?.show).toMatchObject({ kind: "one" });
  });

  it("sums up quiet stickers in one card, never one pop each", () => {
    const q = enqueue(
      EMPTY_QUEUE,
      ["a", "b", "c", "d", "e", "f", "g"].map((id, i) => quiet(id, i)),
    );
    const shows = playAll(q, true);
    expect(shows).toHaveLength(1);
    expect(shows[0]?.kind).toBe("summary");
    expect(shows[0] && showIds(shows[0])).toHaveLength(7);
  });

  it("never plays a summary during onboarding before the book is introduced: the quiet ones wait for the sticker that introduces it", () => {
    let q = enqueue(EMPTY_QUEUE, [quiet("a", 1), quiet("b", 2)]);
    expect(takeNext(q, { introduced: false, onboarding: true })).toBeNull();
    q = enqueue(q, [loud("hello-connected", 3)]);
    const first = takeNext(q, { introduced: false, onboarding: true });
    expect(first?.show).toMatchObject({ kind: "one", first: true, sticker: { id: "hello-connected" } });
    expect(first && showIds(first.show)).toEqual(["hello-connected", "a", "b"]);
    expect(first && takeNext(first.queue, { introduced: true })).toBeNull();
  });

  it("keeps the recovery words back until something introduces the book, however your Sylo awarded them", () => {
    let q = enqueue(EMPTY_QUEUE, [loud("hello-kept-words", 2)]);
    // on the guide before connect or import: nothing at all
    expect(takeNext(q, { introduced: false })).toBeNull();
    // connect: the introduction, with the import behind it on the same card and the words kept with it
    q = enqueue(q, [loud("hello-connected", 3), loud("hello-imported", 4)]);
    const first = takeNext(q, { introduced: false });
    expect(first?.show).toMatchObject({ kind: "fan", first: true, sticker: { id: "hello-connected" }, rest: [{ id: "hello-imported" }] });
    expect(first && showIds(first.show)).toEqual(["hello-connected", "hello-imported", "hello-kept-words"]);
    expect(first && takeNext(first.queue, { introduced: true })).toBeNull();
  });

  it("plays the recovery words like any sticker once the book is introduced (the words saved again after a wipe)", () => {
    const q = enqueue(EMPTY_QUEUE, [loud("hello-kept-words", 1)]);
    expect(takeNext(q, { introduced: true })?.show).toMatchObject({ kind: "one", first: false, sticker: { id: "hello-kept-words" } });
  });

  it("introduces the book with the first sticker after onboarding where connect and import were both skipped, the words kept with it", () => {
    const q = enqueue(EMPTY_QUEUE, [loud("hello-kept-words", 1), loud("day-routine", 2)]);
    const first = takeNext(q, { introduced: false });
    expect(first?.show).toMatchObject({ kind: "one", first: true, sticker: { id: "day-routine" } });
    expect(first && showIds(first.show)).toEqual(["day-routine", "hello-kept-words"]);
  });

  it("puts quiet stickers behind a new one in the same burst, never a card of their own beside it", () => {
    const q = enqueue(EMPTY_QUEUE, [loud("new", 9), quiet("old-1", 1), quiet("old-2", 2)]);
    const shows = playAll(q, true);
    expect(shows.map((show) => show.kind)).toEqual(["fan"]);
    expect(ids(shows[0])).toEqual(["new", "old-1", "old-2"]);
  });

  it("introduces the book during onboarding with the first loud sticker, the quiet ones kept with it", () => {
    const q = enqueue(EMPTY_QUEUE, [quiet("mem-noted", 1), quiet("hello-kept-words", 2), loud("hello-connected", 3), loud("hello-imported", 4)]);
    const first = takeNext(q, { introduced: false, onboarding: true });
    expect(first?.show).toMatchObject({ kind: "fan", first: true, sticker: { id: "hello-connected" } });
    expect(first && showIds(first.show)).toEqual(["hello-connected", "hello-imported", "mem-noted", "hello-kept-words"]);
    expect(first && takeNext(first.queue, { introduced: true })).toBeNull();
  });

  it("past onboarding and not yet introduced (someone here before the book): the quiet ones are one summary that introduces it", () => {
    const q = enqueue(EMPTY_QUEUE, [quiet("mem-noted", 1), loud("hello-kept-words", 2), quiet("link-mac", 3), loud("day-sent", 9)]);
    const first = takeNext(q, { introduced: false, onboarding: false });
    expect(first?.show.kind).toBe("summary");
    // the words kept back and the loud one waiting are in it, never a card of their own after
    expect(first && showIds(first.show)).toEqual(["mem-noted", "hello-kept-words", "link-mac", "day-sent"]);
    expect(first && takeNext(first.queue, { introduced: true })).toBeNull();
  });

  it("past onboarding with no quiet ones: the first loud sticker still introduces it, the words still kept for it", () => {
    let q = enqueue(EMPTY_QUEUE, [loud("hello-kept-words", 2)]);
    expect(takeNext(q, { introduced: false })).toBeNull();
    // the first note is small: it introduces nothing, and waits
    q = enqueue(q, [loud("mem-noted", 3)]);
    expect(takeNext(q, { introduced: false })).toBeNull();
    q = enqueue(q, [loud("mem-page-one", 4)]);
    const first = takeNext(q, { introduced: false });
    expect(first?.show).toMatchObject({ kind: "fan", first: true, sticker: { id: "mem-page-one" }, rest: [{ id: "mem-noted" }] });
    expect(first && showIds(first.show)).toEqual(["mem-page-one", "mem-noted", "hello-kept-words"]);
  });

  it("forgetting what the queue already knows changes nothing (the same queue)", () => {
    const q = forgetSeen(enqueue(EMPTY_QUEUE, [loud("a", 1)]), ["b"]);
    expect(forgetSeen(q, ["b"])).toBe(q);
  });

  it("says first only before the book is introduced", () => {
    const q = enqueue(EMPTY_QUEUE, [loud("a")]);
    expect(takeNext(q, { introduced: true })?.show).toMatchObject({ first: false });
    expect(takeNext(q, { introduced: false })?.show).toMatchObject({ first: true });
  });

  it("drops what another device already celebrated", () => {
    let q = enqueue(EMPTY_QUEUE, [loud("a", 1), loud("b", 2), quiet("c", 3)]);
    q = forgetSeen(q, ["a", "c"]);
    expect(playAll(q).map((show) => showIds(show))).toEqual([["b"]]);
    // and doesn't queue it again later in the session
    expect(playAll(enqueue(q, [loud("a")])).map((show) => showIds(show))).toEqual([["b"]]);
  });
});

describe("ladders: only the highest rung earned together is celebrated", () => {
  // the ladders still name their retired rungs: a book may hold them, and the logic is the same for any ids
  it("names only stickers the catalog has (retired ones included), each in one ladder at most", () => {
    const ids = new Set(EVERY_STICKER.map((each) => each.id));
    const all = LADDERS.flat();
    expect(all.filter((id) => !ids.has(id))).toEqual([]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("plays one import's first note, ten and hundred as the hundred alone, and keeps the other two with it", () => {
    const q = enqueue(EMPTY_QUEUE, [loud("mem-noted", 1), loud("mem-ten", 1), loud("mem-hundred", 1)]);
    const shows = playAll(q);
    expect(shows).toHaveLength(1);
    expect(shows[0]).toMatchObject({ kind: "one", sticker: { id: "mem-hundred" } });
    expect(shows[0] && showIds(shows[0]).sort()).toEqual(["mem-hundred", "mem-noted", "mem-ten"]);
  });

  it("collapses whatever order they were earned in; other stickers are the rest of the one card", () => {
    const q = enqueue(EMPTY_QUEUE, [loud("mem-ten", 3), loud("hello-imported", 1), loud("mem-noted", 2), loud("beat-three", 4), loud("beat-week", 5)]);
    const shows = playAll(q);
    expect(shows).toHaveLength(1);
    expect(shows[0]).toMatchObject({ kind: "fan", sticker: { id: "hello-imported" } });
    expect(shows[0]?.kind === "fan" && shows[0].rest.map((each) => each.id)).toEqual(["mem-ten", "beat-week"]);
    expect(ids(shows[0]).sort()).toEqual(["beat-three", "beat-week", "hello-imported", "mem-noted", "mem-ten"]);
  });

  it("leads alone where only one rung waits, and passes stickers of no ladder through untouched", () => {
    const { leads, under } = collapseLadders([loud("mem-ten", 1), loud("link-mac", 2)]);
    expect(leads.map((each) => each.id)).toEqual(["mem-ten", "link-mac"]);
    expect(under.size).toBe(0);
  });

  it("collapses a ladder in the introduction too", () => {
    const q = enqueue(EMPTY_QUEUE, [loud("mem-noted", 1), loud("mem-hundred", 2), quiet("hello-kept-words", 0)]);
    const next = takeNext(q, { introduced: false, onboarding: true });
    expect(next?.show).toMatchObject({ kind: "one", sticker: { id: "mem-hundred" }, first: true });
    expect(next && showIds(next.show).sort()).toEqual(["hello-kept-words", "mem-hundred", "mem-noted"]);
    expect(next?.queue.waiting).toEqual([]);
  });

  it("keeps lower rungs with a fan without counting them among its rest", () => {
    const q = enqueue(EMPTY_QUEUE, [loud("a", 1), loud("b", 2), loud("c", 3), loud("mem-noted", 4), loud("mem-hundred", 5), loud("d", 6)]);
    const [fan, ...more] = playAll(q);
    expect(more).toEqual([]);
    expect(fan?.kind === "fan" && fan.sticker.id).toBe("mem-hundred");
    expect(fan?.kind === "fan" && fan.rest.map((each) => each.id)).toEqual(["a", "b", "c", "d"]);
    expect(ids(fan)).toEqual(["mem-hundred", "a", "b", "c", "d", "mem-noted"]);
  });

  it("still plays a higher rung that comes after the lower one's card was kept", () => {
    let q = enqueue(EMPTY_QUEUE, [loud("mem-noted", 1), loud("link-mac", 1)]);
    q = takeNext(q, { introduced: true })?.queue ?? q;
    q = enqueue(q, [loud("mem-hundred", 2)]);
    expect(playAll(q).map((show) => showIds(show))).toEqual([["mem-hundred"]]);
  });
});
