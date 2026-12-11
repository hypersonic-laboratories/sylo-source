// Cracks are drawn as paths that are the same for the same egg struck at the same place, different elsewhere, inside the shell, and
// longer at later stages; and a growing crack shows exactly its first part.
import { describe, expect, it } from "vitest";

import { makeCrack, ontoShell, partial } from "./cracks";
import { EGG_H, EGG_W, eggGeo, inside, shellPieces, speckles } from "./geometry";

const SEED = 0x5eed;

describe("crack paths", () => {
  it("are deterministic: the same egg, place and stage crack the same way", () => {
    expect(makeCrack(SEED, 12, -90, 2)).toEqual(makeCrack(SEED, 12, -90, 2));
  });

  it("differ with the place, the stage and the egg", () => {
    const a = JSON.stringify(makeCrack(SEED, 12, -90, 2).lines);
    expect(JSON.stringify(makeCrack(SEED, -30, -60, 2).lines)).not.toBe(a);
    expect(JSON.stringify(makeCrack(SEED, 12, -90, 3).lines)).not.toBe(a);
    expect(JSON.stringify(makeCrack(SEED + 1, 12, -90, 2).lines)).not.toBe(a);
  });

  it("start where the shell was struck and branch (two arms and a branch, most of the time)", () => {
    let branched = 0;
    for (let i = 0; i < 40; i++) {
      const x = ((i * 37) % 60) - 30;
      const y = -40 - ((i * 53) % 90);
      const c = makeCrack(SEED, x, y, 1 + (i % 4));
      const [ox, oy] = ontoShell(x, y);
      expect(c.lines.length).toBeGreaterThanOrEqual(1);
      expect(c.lines[0][0]).toBeCloseTo(ox);
      expect(c.lines[0][1]).toBeCloseTo(oy);
      if (c.lines.length >= 3) branched++;
    }
    expect(branched).toBeGreaterThan(20);
  });

  it("stay inside the shell, even from a tap on the hit area's margin", () => {
    for (let i = 0; i < 60; i++) {
      const x = ((i * 41) % 180) - 90;
      const y = -((i * 29) % 200) + 20;
      const c = makeCrack(SEED, x, y, 1 + (i % 4));
      for (const line of c.lines) for (let k = 0; k < line.length; k += 2) expect(inside(line[k], line[k + 1], 0.95)).toBe(true);
    }
  });

  it("grow longer at later stages", () => {
    let early = 0;
    let late = 0;
    for (let i = 0; i < 30; i++) {
      const x = ((i * 13) % 40) - 20;
      early += makeCrack(SEED, x, -80, 1).lens.reduce((a, b) => a + b, 0);
      late += makeCrack(SEED, x, -80, 4).lens.reduce((a, b) => a + b, 0);
    }
    expect(late).toBeGreaterThan(early * 1.15);
  });
});

describe("a growing crack", () => {
  const line = [0, 0, 10, 0, 10, 10];
  it("shows its first part by length, and all of it at the end", () => {
    expect(partial(line, 20, 0.25)).toEqual([0, 0, 5, 0]);
    expect(partial(line, 20, 0.75)).toEqual([0, 0, 10, 0, 10, 5]);
    expect(partial(line, 20, 1)).toEqual(line);
  });
});

describe("the egg's shape", () => {
  it("its speckles and pieces are the same every time for the same seed", () => {
    expect(speckles(SEED)).toEqual(speckles(SEED));
    expect(shellPieces(SEED)).toEqual(shellPieces(SEED));
  });

  it("breaks into a cap and four pieces whose centres are on the shell, the cap on top", () => {
    const g = eggGeo(SEED);
    expect(g.pieces.length).toBe(5);
    for (const p of g.pieces) expect(inside(p.cx, p.cy, 1)).toBe(true);
    const [cap, ...rest] = g.pieces;
    for (const p of rest) expect(cap.cy).toBeLessThan(p.cy);
    // the lower pieces run left to right
    for (let i = 1; i < rest.length; i++) expect(rest[i].cx).toBeGreaterThan(rest[i - 1].cx);
    expect(g.W).toBe(EGG_W);
    expect(g.H).toBe(EGG_H);
  });
});
