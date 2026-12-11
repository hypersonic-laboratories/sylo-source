// The rest a docked card's answers take, on its own: what a dock has drawn and when, the clock passed in. Nothing draws.
import { describe, expect, test } from "vitest";

import { type DrawnCard, drawnAt, hasRested, newPressRest, REST_MS, takesPress } from "./rest";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
const card = (cardId: string, reading: string): DrawnCard => ({ cardId, reading });

describe("a card's answers rest after what it says first shows", () => {
  test("a card new to the dock takes no press for the rest, then takes one", () => {
    const rest = newPressRest();
    rest.drew([card("a", "reading-1")], AT);
    expect(rest.takes(card("a", "reading-1"), AT)).toBe(false);
    expect(rest.takes(card("a", "reading-1"), AT + REST_MS - 1)).toBe(false);
    expect(rest.takes(card("a", "reading-1"), AT + REST_MS)).toBe(true);
    // long enough for a finger in flight, short enough that a press someone means is never waited for
    expect(REST_MS).toBeGreaterThanOrEqual(400);
    expect(REST_MS).toBeLessThanOrEqual(700);
  });

  test("each card rests by its own first showing: one long on screen answers at once, whatever arrives beside it", () => {
    const rest = newPressRest();
    rest.drew([card("a", "reading-1")], AT);
    rest.drew([card("a", "reading-1"), card("b", "reading-2")], AT + 10_000);
    expect(rest.takes(card("a", "reading-1"), AT + 10_000)).toBe(true);
    expect(rest.takes(card("b", "reading-2"), AT + 10_000)).toBe(false);
    expect(rest.takes(card("b", "reading-2"), AT + 10_000 + REST_MS)).toBe(true);
  });

  test("drawing the same card again starts nothing over", () => {
    const rest = newPressRest();
    rest.drew([card("a", "reading-1")], AT);
    for (let later = 100; later <= 400; later += 100) rest.drew([card("a", "reading-1")], AT + later);
    expect(rest.takes(card("a", "reading-1"), AT + REST_MS)).toBe(true);
  });

  test("the rest starts again when a card's reading changes, and when it comes to have none", () => {
    const rest = newPressRest();
    rest.drew([card("a", "reading-1")], AT);
    // another action under the id, long after the first rested
    rest.drew([card("a", "reading-2")], AT + 10_000);
    expect(rest.takes(card("a", "reading-2"), AT + 10_000 + REST_MS - 1)).toBe(false);
    expect(rest.takes(card("a", "reading-2"), AT + 10_000 + REST_MS)).toBe(true);
    // it changed while it waited: the lone "Not now" it now has rests too
    rest.drew([card("a", "changed")], AT + 20_000);
    expect(rest.takes(card("a", "changed"), AT + 20_000 + REST_MS - 1)).toBe(false);
    expect(rest.takes(card("a", "changed"), AT + 20_000 + REST_MS)).toBe(true);
  });

  test("a press made through a card as it was drawn before never counts, however long ago that was", () => {
    const rest = newPressRest();
    rest.drew([card("a", "reading-1")], AT);
    rest.drew([card("a", "reading-2")], AT + 10_000);
    // a hold begun on the first card, or a press whose handler was made for it, long after both have rested
    expect(rest.takes(card("a", "reading-1"), AT + 60_000)).toBe(false);
    expect(rest.takes(card("a", "reading-2"), AT + 60_000)).toBe(true);
  });

  test("a card that left and comes back rests again, under the same reading too", () => {
    const rest = newPressRest();
    rest.drew([card("a", "reading-1")], AT);
    rest.drew([], AT + 10_000);
    expect(rest.takes(card("a", "reading-1"), AT + 10_000)).toBe(false);
    rest.drew([card("a", "reading-1")], AT + 20_000);
    expect(rest.takes(card("a", "reading-1"), AT + 20_000 + REST_MS - 1)).toBe(false);
    expect(rest.takes(card("a", "reading-1"), AT + 20_000 + REST_MS)).toBe(true);
  });

  test("what the dock hasn't recorded as drawn hasn't rested, and a clock that ran backwards takes no press", () => {
    const rest = newPressRest();
    // drawn on screen, not yet recorded: the moment between a draw and the note of it
    expect(rest.takes(card("a", "reading-1"), AT + 60_000)).toBe(false);
    rest.drew([card("a", "reading-1")], AT);
    expect(rest.takes(card("b", "reading-1"), AT + 60_000)).toBe(false);
    expect(rest.takes(card("a", "reading-1"), AT - 60_000)).toBe(false);
  });
});

describe("every card rests when the cards move", () => {
  test("a press just after the scroller's content changed size answers nothing, on any card", () => {
    const rest = newPressRest();
    rest.drew([card("a", "reading-1"), card("b", "reading-2")], AT);
    expect(rest.takes(card("a", "reading-1"), AT + 10_000)).toBe(true);
    rest.moved(AT + 10_000);
    expect(rest.takes(card("a", "reading-1"), AT + 10_000)).toBe(false);
    expect(rest.takes(card("b", "reading-2"), AT + 10_000 + REST_MS - 1)).toBe(false);
    expect(rest.takes(card("a", "reading-1"), AT + 10_000 + REST_MS)).toBe(true);
    expect(rest.takes(card("b", "reading-2"), AT + 10_000 + REST_MS)).toBe(true);
  });

  test("the two rests stand apart: either one alone holds a press back", () => {
    expect(takesPress(undefined, AT)).toBe(true);
    expect(takesPress(AT, AT + REST_MS - 1)).toBe(false);
    expect(takesPress(AT, AT + REST_MS)).toBe(true);
    const drawn = drawnAt(new Map(), [card("a", "reading-1")], AT);
    expect(hasRested(drawn, card("a", "reading-1"), AT + REST_MS - 1)).toBe(false);
    expect(hasRested(drawn, card("a", "reading-1"), AT + REST_MS)).toBe(true);
    // a card keeps the moment its reading first showed through later draws, and a card gone is forgotten
    const later = drawnAt(drawn, [card("a", "reading-1"), card("b", "reading-2")], AT + 300);
    expect(later.get("a")).toEqual({ reading: "reading-1", since: AT });
    expect(later.get("b")).toEqual({ reading: "reading-2", since: AT + 300 });
    expect(drawnAt(later, [card("b", "reading-2")], AT + 600).has("a")).toBe(false);
  });
});
