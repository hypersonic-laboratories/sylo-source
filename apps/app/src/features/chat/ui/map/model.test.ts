// What a Map card draws (client protocol, rules 1098 to 1100), without a map: its letters, its pins, its distances and the actions each spot may honestly have.
// biome-ignore-all lint/security/noSecrets: blocks written out, which only look random.
import { describe, expect, it } from "vitest";
import { readBlock } from "../blocks";
import {
  actionsOf,
  anchorPoint,
  CARD_GAP,
  CARD_PAD,
  CARD_WIDTH,
  cardMetrics,
  cardsOf,
  distanceM,
  distanceWords,
  leanFit,
  type MapNode,
  pinsOf,
  project,
  restingCard,
  telOf,
} from "./model";

function mapOf(body: string): MapNode {
  const reading = readBlock(`root = Stack([m])\nm = ${body}`, false);
  if (reading.kind !== "ui") throw new Error(`read as ${reading.kind}`);
  const [node] = reading.root.children;
  if (node?.type !== "Map") throw new Error(`a ${node?.type}`);
  return node;
}

const SPOT = (name: string, at?: string) =>
  at === undefined ? `Spot("${name}", "1 Main St")` : `Spot("${name}", "1 Main St", null, null, null, null, null, null, null, ${at})`;

describe("a map's cards and pins", () => {
  it("letters the spots A to F by their place in the list, and a lone spot is A", () => {
    expect(cardsOf(mapOf(`Map([${SPOT("One")}])`)).map((card) => card.letter)).toEqual(["A"]);
    const six = Array.from({ length: 6 }, (_, at) => SPOT(`P${at}`)).join(", ");
    expect(cardsOf(mapOf(`Map([${six}])`)).map((card) => card.letter)).toEqual(["A", "B", "C", "D", "E", "F"]);
  });

  it("gives a pin only to a spot code placed, so a spot with no `at` is a card with no pin", () => {
    const cards = cardsOf(mapOf(`Map([${SPOT("Placed", "[37.79, -122.41]")}, ${SPOT("Unplaced")}, ${SPOT("Also", "[37.8, -122.42]")}])`));
    expect(cards.map((card) => card.pin !== undefined)).toEqual([true, false, true]);
    expect(pinsOf(cards).map((pin) => [pin.index, pin.letter])).toEqual([
      [0, "A"],
      [2, "C"],
    ]);
    expect(pinsOf(cardsOf(mapOf(`Map([${SPOT("Unplaced")}])`)))).toEqual([]);
  });

  it("measures a distance from the anchor itself, from the two pins, and says none without both", () => {
    const withAnchor = cardsOf(mapOf(`Map([${SPOT("Near", "[37.7949, -122.4194]")}], null, Anchor("Home", "2 Main St", [37.7919, -122.4194]))`), "en");
    expect(withAnchor[0]?.away).toBe("330 m");
    expect(cardsOf(mapOf(`Map([${SPOT("Near", "[37.7949, -122.4194]")}], null, Anchor("Home", "2 Main St"))`))[0]?.away).toBeUndefined();
    expect(cardsOf(mapOf(`Map([${SPOT("Unplaced")}], null, Anchor("Home", "2 Main St", [37.79, -122.41]))`))[0]?.away).toBeUndefined();
    expect(Math.round(distanceM([0, 0], [0, 1]))).toBe(111_195);
    expect(distanceWords(1200, "en")).toBe("1.2 km");
    expect(distanceWords(12_400, "en")).toBe("12 km");
    expect(distanceWords(4, "en")).toBe("10 m");
  });
});

describe("a spot's actions", () => {
  const book = '"https://book.example/w"';
  it("offers Directions always, and Book, Call, Website and the draft only with what the block holds", () => {
    expect(actionsOf(cardsOf(mapOf(`Map([${SPOT("Bare")}])`))[0]!.spot)).toEqual({ directions: true });
    const full = actionsOf(
      cardsOf(
        mapOf(
          `Map([Spot("Waystone", "1 Main St", null, null, "https://waystone.example", "+1 415 555 0100", ${book}, "Text her this one", @Draft("Waystone on Powell, 8?"))])`,
        ),
      )[0]!.spot,
    );
    expect(full).toEqual({
      directions: true,
      website: "https://waystone.example",
      book: "https://book.example/w",
      call: "+1 415 555 0100",
      draft: { text: "Waystone on Powell, 8?", label: "Text her this one" },
    });
    const noBook = actionsOf(cardsOf(mapOf('Map([Spot("A", "1 Main St", null, null, "https://a.example", "+1 415 555 0100")])'))[0]!.spot);
    expect(noBook.book).toBeUndefined();
    // a draft with no ask of its own takes the device's words
    expect(actionsOf(cardsOf(mapOf('Map([Spot("A", "1 Main St", null, null, null, null, null, null, @Draft("x"))])'))[0]!.spot).draft).toEqual({ text: "x" });
  });

  it("builds tel: itself from the digits, and keeps a leading plus", () => {
    expect(telOf("+1 (415) 555-0100")).toBe("tel:+14155550100");
    expect(telOf("020 7946 0958")).toBe("tel:02079460958");
  });
});

describe("the camera", () => {
  const points = [
    { lat: 37.79, lng: -122.41 },
    { lat: 37.8, lng: -122.43 },
    { lat: 37.785, lng: -122.4 },
  ];
  it("keeps every point in frame, and leans toward the selected one", () => {
    const pad = { t: 50, r: 44, b: 28, l: 44 };
    const view = leanFit(points, points[1]!, 0.3, 368, 250, pad);
    for (const point of points) {
      const at = project(view, point, 368, 250);
      expect(at.x).toBeGreaterThan(0);
      expect(at.x).toBeLessThan(368);
      expect(at.y).toBeGreaterThan(0);
      expect(at.y).toBeLessThan(250);
    }
    const toward = leanFit(points, points[1]!, 1, 368, 250, pad);
    const mid = leanFit(points, points[1]!, 0, 368, 250, pad);
    expect(Math.abs(toward.center.lng - points[1]!.lng)).toBeLessThan(Math.abs(mid.center.lng - points[1]!.lng));
  });

  it("zooms in on a lone spot, no further than a street, and finds the anchor's point only where it has a pin", () => {
    const lone = leanFit([points[0]!], points[0]!, 1, 368, 250, { t: 50, r: 44, b: 28, l: 44 });
    expect(lone.zoom).toBeLessThanOrEqual(16.2);
    expect(lone.center.lat).toBeCloseTo(points[0]!.lat, 4);
    expect(anchorPoint({ name: "H", address: "x" })).toBeUndefined();
    expect(anchorPoint({ name: "H", address: "x", at: [1, 2] })).toEqual({ lat: 1, lng: 2 });
  });
});

describe("the card the strip rests on", () => {
  const step = 302;
  it("is a card only at rest on it, so a move from A to a pin's C selects C and never B on the way", () => {
    // the strip eases from A to C: every point between is no choice, and where it stops is C
    const passed = [0.2, 0.6, 1, 1.4, 1.8].map((at) => restingCard(at * step + 0.5 + 10, step, 2, 2 * step));
    expect(passed.filter((card) => card >= 0)).toEqual([]);
    expect(restingCard(0, step, 2, 2 * step)).toBe(0);
    expect(restingCard(2 * step, step, 2, 2 * step)).toBe(2);
    expect(restingCard(step + 0.4, step, 2, 2 * step)).toBe(1);
  });

  it("is the last card where the strip stops short of its step, and nothing before the strip is measured", () => {
    expect(restingCard(500, step, 2, 500)).toBe(2);
    expect(restingCard(0, 0, 2, 0)).toBe(-1);
    expect(restingCard(0, -14, 0, 0)).toBe(-1);
  });
});

describe("the strip's cards in the width the map was measured at", () => {
  it("never runs a card past the map's margins, whatever the width", () => {
    for (const width of [200, 253, 300, 328, 358, 600, 1000]) {
      for (const many of [true, false]) {
        const { card, step } = cardMetrics(width, many);
        expect(CARD_PAD + card).toBeLessThanOrEqual(width - CARD_PAD);
        expect(step).toBe(card + CARD_GAP);
      }
    }
  });

  it("keeps a lone spot between equal margins and lets the next of several peek in", () => {
    expect(cardMetrics(358, false).card).toBe(358 - CARD_PAD * 2);
    const { card } = cardMetrics(358, true);
    expect(card).toBe(CARD_WIDTH);
    expect(CARD_PAD + card + CARD_GAP).toBeLessThan(358);
    expect(CARD_PAD + cardMetrics(253, true).card + CARD_GAP).toBeLessThan(253);
  });
});
