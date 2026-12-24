// The cards a device holds (client protocol, rules 1171 and 1174) and where each stands in the main chat (the people spec, rule 69).
import type { RequestCardFrame } from "@sylo/protocol/client/requests";
import { describe, expect, it } from "vitest";
import { afterNewest, type HeldCards, oldestOf, placed, withAnswer, withCard, without } from "./request-cards.ts";
import { cardOf, idOf } from "./test-requests.ts";

const held = (...frames: RequestCardFrame[]): HeldCards => frames.reduce<HeldCards>(withCard, new Map());

describe("the cards held", () => {
  it("replaces a card by the one of the same id, its words gone once its sender took it back", () => {
    const cards = held(cardOf(1, { text: "Can you water the plants?" }));
    const { text: _, ...bare } = cardOf(1, { state: "withdrawn" });
    const next = withCard(cards, bare);
    expect(next.size).toBe(1);
    expect(next.get(idOf(1))).not.toHaveProperty("text");
    expect(cards.get(idOf(1))?.state).toBe("open");
  });

  it("puts an answer's words beside the card that says it has some, and keeps them while the same answer is told again", () => {
    const answered = cardOf(1, { way: "out", state: "answered", answer: { long: true, at: 9 } });
    const cards = withAnswer(held(answered), idOf(1), "Yes, on Friday");
    expect(cards.get(idOf(1))?.answerText).toBe("Yes, on Friday");
    expect(withCard(cards, answered).get(idOf(1))?.answerText).toBe("Yes, on Friday");
    expect(withCard(cards, { ...answered, answer: { long: true, at: 10 } }).get(idOf(1))).not.toHaveProperty("answerText");
    expect(withAnswer(held(cardOf(1)), idOf(1), "stray").get(idOf(1))).not.toHaveProperty("answerText");
    expect(withAnswer(new Map(), idOf(1), "stray").size).toBe(0);
  });

  it("lets go of what the server holds no more", () => {
    const cards = held(cardOf(1), cardOf(2));
    expect([...without(cards, [idOf(1), idOf(7)]).keys()]).toEqual([idOf(2)]);
    expect(without(cards, [idOf(7)])).toBe(cards);
  });

  it("reads on from the oldest, by when it was made and then by id", () => {
    expect(oldestOf(new Map())).toBeUndefined();
    expect(oldestOf(held(cardOf(3, { made: 5 }), cardOf(2, { made: 5 }), cardOf(1, { made: 9 })))).toBe(idOf(2));
  });
});

describe("the newest page after a sync", () => {
  it("drops a card as new as the page that isn't in it, and keeps the older ones", () => {
    const cards = held(cardOf(1, { made: 1 }), ...Array.from({ length: 52 }, (_, i) => cardOf(i + 2, { made: i + 2 })));
    // 53 cards held, made 1 to 53; the page is the newest 50 the server has, from which 30 is gone
    const page = new Set(Array.from({ length: 51 }, (_, i) => idOf(i + 3)).filter((id) => id !== idOf(30)));
    const next = afterNewest(cards, page, true);
    expect(next.has(idOf(30))).toBe(false);
    expect(next.has(idOf(1)) && next.has(idOf(2))).toBe(true);
    expect(next.size).toBe(52);
  });

  it("isn't stretched by an older card that was told between", () => {
    const cards = held(...Array.from({ length: 60 }, (_, i) => cardOf(i + 1, { made: i + 1 })));
    const came = new Set([idOf(1), ...Array.from({ length: 50 }, (_, i) => idOf(i + 11))]);
    expect(afterNewest(cards, came, true).size).toBe(60);
  });

  it("is all there is when no more are kept: the rest go, all of them where it was empty", () => {
    const cards = held(cardOf(1), cardOf(2));
    expect([...afterNewest(cards, new Set([idOf(2)]), false).keys()]).toEqual([idOf(2)]);
    expect(afterNewest(cards, new Set(), false).size).toBe(0);
    expect(afterNewest(cards, new Set(), true)).toBe(cards);
  });
});

describe("where a card stands", () => {
  const at = (after: number, seqs: readonly number[]) => {
    const { top, below } = placed(held(cardOf(1, { after })).values(), seqs);
    return top.length > 0 ? "top" : [...below.keys()][0];
  };

  it("is right below the newest message up to its `after`", () => {
    expect(at(5, [3, 4, 5, 6])).toBe(5);
    expect(at(9, [6, 3, 5, 4])).toBe(6);
  });

  it("is below the one before when that message was deleted", () => {
    expect(at(5, [3, 4, 6])).toBe(4);
  });

  it("is at the top in an empty chat, with no message left, and while the chat isn't loaded that far back", () => {
    expect(at(0, [])).toBe("top");
    expect(at(0, [1, 2])).toBe("top");
    expect(at(5, [])).toBe("top");
    expect(at(5, [40, 41])).toBe("top");
  });

  it("is in the order made, then by id, among cards of one `after`; and by `after` where a deleted message brings two together", () => {
    const cards = held(cardOf(3, { after: 5, made: 2 }), cardOf(2, { after: 5, made: 2 }), cardOf(4, { after: 5, made: 1 }), cardOf(1, { after: 4, made: 9 }));
    expect(placed(cards.values(), [5]).top.map((card) => card.id)).toEqual([idOf(1)]);
    expect(
      placed(cards.values(), [5])
        .below.get(5)
        ?.map((card) => card.id),
    ).toEqual([idOf(4), idOf(2), idOf(3)]);
    expect(
      placed(cards.values(), [3])
        .below.get(3)
        ?.map((card) => card.id),
    ).toEqual([idOf(1), idOf(4), idOf(2), idOf(3)]);
  });
});
