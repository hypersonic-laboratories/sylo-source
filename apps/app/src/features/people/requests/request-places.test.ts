import { describe, expect, it } from "vitest";
import { cardPlaces, holdsCard, NO_PLACES, steadyPlaces } from "./request-places.ts";

const card = (id: string, after: number, made = 1) => ({ id, after, made });
const row = (seq: number) => ({ id: `row-${seq}`, seq });
const below = (places: ReturnType<typeof cardPlaces>) => Object.fromEntries(places.below);

describe("where the cards stand among the chat's rows", () => {
  it("is under the newest message up to the one each came after, and under the one before where that was deleted", () => {
    expect(below(cardPlaces([card("a", 4), card("b", 6)], [row(3), row(4), row(5), row(7)], false))).toEqual({ "row-4": ["a"], "row-5": ["b"] });
  });

  it("is over the first row while its message isn't loaded, and under it once older messages are", () => {
    const loaded = cardPlaces([card("a", 4)], [row(40), row(41)], false);
    expect([...loaded.above]).toEqual([["row-40", ["a"]]]);
    expect(loaded.below.size).toBe(0);
    const older = cardPlaces([card("a", 4)], [row(4), row(40), row(41)], false);
    expect(older.above.size).toBe(0);
    expect(below(older)).toEqual({ "row-4": ["a"] });
  });

  it("counts no row that has no place yet, as a message on its way, and an old split reply by its first part", () => {
    const rows = [row(3), { id: "split", seq: 7, seqs: [5, 6, 7] }, { id: "sending" }];
    expect(below(cardPlaces([card("a", 4), card("b", 9)], rows, false))).toEqual({ "row-3": ["a"], split: ["b"] });
  });

  it("leaves out a card written after a stretch of old messages, which stands further down", () => {
    const places = cardPlaces([card("a", 4), card("b", 90)], [row(4), row(5)], true);
    expect(below(places)).toEqual({ "row-4": ["a"] });
    expect(places.above.size).toBe(0);
  });

  it("is nowhere with no rows or no cards", () => {
    expect(cardPlaces([card("a", 4)], [], false)).toBe(NO_PLACES);
    expect(cardPlaces([], [row(1)], false)).toBe(NO_PLACES);
  });

  it("hands on the same places while every card stands where it stood", () => {
    const was = cardPlaces([card("a", 4)], [row(4)], false);
    expect(steadyPlaces(was, cardPlaces([card("a", 4)], [row(4), row(5)], false))).toBe(was);
    const moved = cardPlaces([card("a", 4), card("b", 5)], [row(4), row(5)], false);
    expect(steadyPlaces(was, moved)).not.toBe(was);
    expect(holdsCard(moved, "row-5")).toBe(true);
    expect(holdsCard(moved, "row-6")).toBe(false);
  });
});
