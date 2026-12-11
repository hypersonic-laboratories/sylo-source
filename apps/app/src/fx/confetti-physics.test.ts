import { describe, expect, it } from "vitest";

import { confettiPieces, confettiSeed, pieceAt, pieceFrames } from "./confetti-physics";

const COLORS = ["#C98A4B", "#F4E3C8", "#6B4A2E", "#7C5CFF"];
const LIFE = 1.2;

describe("confetti", () => {
  it("is seeded: the same burst for the same seed, another for another", () => {
    expect(confettiPieces(7, 28, COLORS)).toEqual(confettiPieces(7, 28, COLORS));
    expect(confettiPieces(7, 28, COLORS)).not.toEqual(confettiPieces(8, 28, COLORS));
    expect(confettiSeed("link-gmail")).toBe(confettiSeed("link-gmail"));
    expect(confettiSeed("link-gmail")).not.toBe(confettiSeed("link-mac"));
  });

  it("makes as many pieces as asked, every colour among them", () => {
    const pieces = confettiPieces(1, 28, COLORS);
    expect(pieces).toHaveLength(28);
    expect(new Set(pieces.map((p) => p.color))).toEqual(new Set(COLORS));
    expect(pieces.some((p) => p.round)).toBe(true);
  });

  it("bursts upward from the origin", () => {
    for (const p of confettiPieces(3, 28, COLORS)) {
      expect(p.vy).toBeLessThan(0);
      const start = pieceAt(p, 0, LIFE);
      expect(Math.abs(start.x) + Math.abs(start.y)).toBe(0);
      expect(start.alpha).toBe(1);
    }
  });

  it("falls under gravity: it rises, slows, then comes down faster", () => {
    const [p] = confettiPieces(5, 1, COLORS);
    if (!p) throw new Error("no piece");
    const ys = [0, 0.1, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2].map((t) => pieceAt(p, t, LIFE).y);
    const steps = ys.slice(1).map((y, i) => y - (ys[i] as number));
    // each step is more downward than the one before (gravity), and by the end it is falling
    for (let i = 1; i < steps.length; i++) expect(steps[i] as number).toBeGreaterThan(steps[i - 1] as number);
    expect(steps[steps.length - 1] as number).toBeGreaterThan(0);
  });

  it("fades over the last third of its life, and is gone at the end", () => {
    const [p] = confettiPieces(9, 1, COLORS);
    if (!p) throw new Error("no piece");
    expect(pieceAt(p, LIFE * 0.5, LIFE).alpha).toBe(1);
    expect(pieceAt(p, LIFE * 0.85, LIFE).alpha).toBeGreaterThan(0);
    expect(pieceAt(p, LIFE * 0.85, LIFE).alpha).toBeLessThan(1);
    expect(pieceAt(p, LIFE, LIFE).alpha).toBe(0);
  });

  it("samples a piece's path for the web's keyframes", () => {
    const [p] = confettiPieces(2, 1, COLORS);
    if (!p) throw new Error("no piece");
    const frames = pieceFrames(p, LIFE, 12);
    expect(frames).toHaveLength(13);
    expect(frames[0]?.offset).toBe(0);
    expect(Math.abs(frames[0]?.x ?? 1) + Math.abs(frames[0]?.y ?? 1)).toBe(0);
    expect(frames[12]).toMatchObject({ offset: 1, alpha: 0 });
  });
});
