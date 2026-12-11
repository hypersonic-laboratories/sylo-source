import { describe, expect, it } from "vitest";

import { DUST_MAX, dustFromInk, dustSeed, speckAt } from "./dust";

/** A w × h snapshot, inked where `ink(x, y)` says. */
function snapshot(w: number, h: number, ink: (x: number, y: number) => boolean): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (ink(x, y)) px[(y * w + x) * 4 + 3] = 255;
  return px;
}

describe("dust", () => {
  it("makes a speck of each inked cell and none of empty paper", () => {
    // 2 px per pt: 5 px cells; ink in the left half only
    const specks = dustFromInk(
      snapshot(40, 10, (x) => x < 20),
      40,
      10,
      2,
    );
    expect(specks.length).toBe(8);
    expect(specks.every((s) => s.sx < 20)).toBe(true);
    expect(
      dustFromInk(
        snapshot(40, 10, () => false),
        40,
        10,
        2,
      ),
    ).toEqual([]);
    expect(dustFromInk(new Uint8Array(0), 0, 0, 2)).toEqual([]);
  });

  it("leaves the faintest anti-aliasing behind", () => {
    const faint = new Uint8Array(10 * 10 * 4).fill(20);
    expect(dustFromInk(faint, 10, 10, 2)).toEqual([]);
  });

  it("caps a long line's specks by making them coarser, not by dropping ink", () => {
    const specks = dustFromInk(
      snapshot(1200, 200, () => true),
      1200,
      200,
      3,
    );
    expect(specks.length).toBeLessThanOrEqual(DUST_MAX);
    expect(specks.length).toBeGreaterThan(DUST_MAX / 3);
    // every part of the line still has its specks: the last column of cells is there
    expect(Math.max(...specks.map((s) => s.sx + s.size))).toBeGreaterThanOrEqual(1200);
  });

  it("sits exactly on its ink until its moment, and is gone at the end", () => {
    const [s] = dustFromInk(
      snapshot(10, 10, () => true),
      10,
      10,
      2,
    );
    if (!s) throw new Error("no speck");
    expect(speckAt(s, 0)).toMatchObject({ x: s.x, y: s.y, scale: 1, alpha: 1 });
    const end = speckAt(s, 1);
    expect(end.alpha).toBe(0);
    expect(end.y).toBeLessThan(s.y);
    expect(end.x).toBeGreaterThan(s.x);
  });

  it("comes apart from the leading edge first", () => {
    const specks = dustFromInk(
      snapshot(400, 10, () => true),
      400,
      10,
      2,
      7,
    );
    const lead = specks.filter((s) => s.sx < 40);
    const tail = specks.filter((s) => s.sx >= 360);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(lead.map((s) => s.delay))).toBeLessThan(mean(tail.map((s) => s.delay)));
    // halfway through, the leading edge has mostly gone and the tail mostly not
    expect(mean(lead.map((s) => speckAt(s, 0.5).alpha))).toBeLessThan(mean(tail.map((s) => speckAt(s, 0.5).alpha)));
  });

  it("comes apart the same way every time for the same words", () => {
    const px = snapshot(60, 10, (x, y) => (x + y) % 3 === 0);
    expect(dustFromInk(px, 60, 10, 2, dustSeed("Prefers the aisle seat"))).toEqual(dustFromInk(px, 60, 10, 2, dustSeed("Prefers the aisle seat")));
    expect(dustSeed("a")).not.toBe(dustSeed("b"));
  });
});
