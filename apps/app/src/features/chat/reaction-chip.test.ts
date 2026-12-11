import { describe, expect, test } from "vitest";

import { CHIP_RING, CHIP_ROOM, type ChipPart, type ChipPlace, chipNeedsRoom, chipPlace, type Extent } from "./reaction-chip";

/** A part's centre from the bubble's corner: how far past its side edge (negative is over the bubble) and how far below its top edge. */
function centre(place: ChipPlace, part: ChipPart): { past: number; below: number } {
  return { past: place.box.past - part.outer - part.size / 2, below: place.box.top + part.top + part.size / 2 };
}

describe("a reaction's chip on a bubble", () => {
  test("the circle stands on the top corner: its centre a little inside the side edge and well above the top one", () => {
    const place = chipPlace("end");
    expect(centre(place, place.circle)).toEqual({ past: -3.5, below: -10.5 });
    // 34 across inside a 3 pt ring: 6.5 pt of it over the bubble, 13.5 pt of it out past the side edge
    const across = place.circle.size - CHIP_RING * 2;
    expect(across).toBe(34);
    expect(centre(place, place.circle).below + across / 2).toBe(6.5);
    expect(centre(place, place.circle).past + across / 2).toBe(13.5);
    // with its ring, the part that stands above the bubble
    expect(place.reach).toEqual({ over: 23.5, past: 16.5 });
  });

  test("two dots trail down and outward from the circle, the second smaller and further, neither on the bubble", () => {
    const place = chipPlace("end");
    const circle = centre(place, place.circle);
    const from = (part: ChipPart) => ({ out: centre(place, part).past - circle.past, down: centre(place, part).below - circle.below });
    expect(from(place.dot)).toEqual({ out: 12, down: 15 });
    expect(from(place.speck)).toEqual({ out: 18, down: 23 });
    expect(place.dot.size).toBe(9);
    expect(place.speck.size).toBeLessThan(place.dot.size);
    for (const part of [place.dot, place.speck]) {
      // below the bubble's top edge, and wholly past its side edge
      expect(place.box.top + part.top).toBeGreaterThanOrEqual(0);
      expect(centre(place, part).past - part.size / 2).toBeGreaterThan(0);
    }
    // the first dot is tucked against the circle; the second stands clear of the first
    const gap = (a: ChipPart, b: ChipPart, aAcross = a.size) =>
      Math.hypot(centre(place, a).past - centre(place, b).past, centre(place, a).below - centre(place, b).below) - aAcross / 2 - b.size / 2;
    expect(gap(place.circle, place.dot, 34)).toBeLessThan(0);
    expect(gap(place.dot, place.speck)).toBeGreaterThan(0);
  });

  test("the room above the bubble holds all of the chip that stands over it, and every part lies inside the chip's box", () => {
    const place = chipPlace("start");
    expect(CHIP_ROOM).toBe(30.5);
    expect(place.box.top).toBe(-CHIP_ROOM);
    for (const part of [place.circle, place.dot, place.speck]) {
      expect(part.top).toBeGreaterThanOrEqual(0);
      expect(part.outer).toBeGreaterThanOrEqual(0);
      expect(part.top + part.size).toBeLessThanOrEqual(place.box.height);
      expect(part.outer + part.size).toBeLessThanOrEqual(place.box.width);
    }
    // on whole and half points, so it draws the same on every screen
    for (const n of [place.box.past, place.box.width, place.box.height, place.circle.outer, place.dot.outer, place.dot.top, place.speck.top]) {
      expect(n * 2).toBe(Math.round(n * 2));
    }
  });

  test("it is the same chip on either corner, mirrored: on the side away from whoever sent the bubble", () => {
    const onSylos = chipPlace("end");
    const onYours = chipPlace("start");
    expect(onSylos.side).toBe("right");
    expect(onYours.side).toBe("left");
    expect({ ...onYours, side: null, origin: null }).toEqual({ ...onSylos, side: null, origin: null });
    // it grows from the corner of its box that is on the bubble
    expect(onSylos.origin).toBe("bottom left");
    expect(onYours.origin).toBe("bottom right");
  });

  test("right to left, each stands on the other side, where the bubbles' far corners now are", () => {
    expect(chipPlace("end", true)).toEqual({ ...chipPlace("end"), side: "left", origin: "bottom right" });
    expect(chipPlace("start", true)).toEqual({ ...chipPlace("start"), side: "right", origin: "bottom left" });
  });
});

describe("whether a bubble moves down to make room for its chip", () => {
  const WIDTH = 370;
  const bubble = (left: number, right: number): Extent => ({ left, right, width: WIDTH });
  // Sylo's bubble sits at the left, its chip on its top right corner: the ringed circle spans 23.5 pt over the bubble and 16.5 pt past it
  const sylos = bubble(0, 200);
  // yours sits at the right, its chip on its top left corner
  const yours = bubble(250, WIDTH);

  test("not while the row above ends clear of the chip, on either side of it", () => {
    expect(chipNeedsRoom(bubble(0, 172), sylos, "end")).toBe(false);
    expect(chipNeedsRoom(bubble(221, WIDTH), sylos, "end")).toBe(false);
    expect(chipNeedsRoom(bubble(278, WIDTH), yours, "start")).toBe(false);
    expect(chipNeedsRoom(bubble(0, 229), yours, "start")).toBe(false);
  });

  test("when the row above ends under the chip, or within a few points of it", () => {
    expect(chipNeedsRoom(bubble(0, 173), sylos, "end")).toBe(true);
    expect(chipNeedsRoom(bubble(0, 326), sylos, "end")).toBe(true);
    expect(chipNeedsRoom(bubble(220, WIDTH), sylos, "end")).toBe(true);
    expect(chipNeedsRoom(bubble(277, WIDTH), yours, "start")).toBe(true);
    expect(chipNeedsRoom(bubble(0, 230), yours, "start")).toBe(true);
    // a bubble as wide as yours, right above it in a run
    expect(chipNeedsRoom(yours, yours, "start")).toBe(true);
  });

  test("when what is above isn't known: never laid out, something wide, or measured at another width", () => {
    expect(chipNeedsRoom(undefined, yours, "start")).toBe(true);
    expect(chipNeedsRoom("wide", yours, "start")).toBe(true);
    expect(chipNeedsRoom({ left: 300, right: 400, width: 400 }, yours, "start")).toBe(true);
  });

  test("right to left, the chip is on the other corner and so is what it has to clear", () => {
    // yours sits at the left then, its chip on its top right corner
    const mirrored = bubble(0, 120);
    expect(chipNeedsRoom(bubble(0, 92), mirrored, "start", true)).toBe(false);
    expect(chipNeedsRoom(bubble(0, 93), mirrored, "start", true)).toBe(true);
    expect(chipNeedsRoom(bubble(141, WIDTH), mirrored, "start", true)).toBe(false);
  });
});
