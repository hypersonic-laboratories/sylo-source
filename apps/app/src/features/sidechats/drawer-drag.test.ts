import { describe, expect, it } from "vitest";
import { COMMIT, dragFrom, dragShown, FLING, HEADING_DEAD, type Heading, headingStep, settleOpen } from "./drawer-drag";

const W = 322;

describe("the sidebar's drag", () => {
  it("follows the finger between shut and open, and stays shut past shut", () => {
    expect(dragShown(0.4, W)).toBe(0.4);
    expect(dragShown(1, W)).toBe(1);
    expect(dragShown(-0.3, W)).toBe(0);
  });

  it("resists past open: what shows moves less than the finger", () => {
    const shown = dragShown(1.5, W);
    expect(shown).toBeGreaterThan(1);
    expect(shown).toBeLessThan(1.5);
  });

  it.each([0, 0.3, 1, 1.08, 1.2])("picks up a drawer grabbed showing %s where it is, with no jump", (shown) => {
    expect(dragShown(dragFrom(shown, W), W)).toBeCloseTo(shown, 9);
  });

  it("carries on from there: a grab past open and a further pull reads as one drag", () => {
    const raw = 1.6;
    const grabbed = dragFrom(dragShown(raw, W), W);
    expect(dragShown(grabbed + 0.2, W)).toBeCloseTo(dragShown(raw + 0.2, W), 9);
  });
});

describe("where the drawer settles", () => {
  it("opens a drag that was heading open and went a good way, though the lift reported no speed (the measured failures)", () => {
    expect(settleOpen(0, 0.31, 0, 1)).toBe(true);
    expect(settleOpen(0, 0.21, 0, 1)).toBe(true);
  });

  it("shuts a drag that was heading shut, even past half-way", () => {
    expect(settleOpen(0, 0.4, 0, -1)).toBe(false);
    expect(settleOpen(0, 0.8, 1, -1)).toBe(false);
  });

  it("a short drag, under the commit distance, goes by the half-way mark", () => {
    expect(settleOpen(0, 0.05, 0, 1)).toBe(false);
    expect(settleOpen(0, 0.55, 0.5, -1)).toBe(true);
    expect(settleOpen(0, 0.4, 0.5, 1)).toBe(false);
  });

  it("a fling goes the way it was thrown, whatever the heading and the distance", () => {
    expect(settleOpen(-1.2, 0.8, 1, -1)).toBe(false);
    expect(settleOpen(-1.2, 0.8, 1, 1)).toBe(false);
    expect(settleOpen(1.2, 0.1, 0, -1)).toBe(true);
  });

  it("with no heading yet it goes by the half-way mark", () => {
    expect(settleOpen(0, 0.7, 0.2, 0)).toBe(true);
    expect(settleOpen(0, 0.3, 0.2, 0)).toBe(false);
  });

  it("is decided by distance and speed alone: the commit is a fraction of the width, not a time", () => {
    expect(COMMIT).toBeLessThan(0.5);
    expect(FLING).toBeGreaterThan(0);
  });
});

describe("where the finger is heading", () => {
  const run = (xs: number[]) => xs.reduce<Heading>(headingStep, { dir: 0, far: 0 });

  it("starts as the way of the first movement", () => {
    expect(run([0]).dir).toBe(0);
    expect(run([3]).dir).toBe(1);
    expect(run([-3]).dir).toBe(-1);
  });

  it("flips only once the finger is HEADING_DEAD back from its farthest point", () => {
    expect(run([10, 40, 40 - HEADING_DEAD + 1]).dir).toBe(1);
    expect(run([10, 40, 40 - HEADING_DEAD]).dir).toBe(-1);
  });

  it("measures the way back from the farthest point, not from the last one", () => {
    // many small steps back add up to a turn; a wobble that keeps going forward never turns
    expect(run([40, 38, 36, 34]).dir).toBe(-1);
    expect(run([40, 38, 40, 38, 40, 38]).dir).toBe(1);
  });

  it("turns back the other way by the same distance", () => {
    expect(run([40, 30, 30 + HEADING_DEAD - 1]).dir).toBe(-1);
    expect(run([40, 30, 30 + HEADING_DEAD]).dir).toBe(1);
  });

  it("returns the same object when nothing changed", () => {
    const h: Heading = { dir: 1, far: 40 };
    expect(headingStep(h, 38)).toBe(h);
  });
});

describe("the drawer's drags use the heading settle", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
  const drawer = fs.readFileSync(new URL("./SideDrawer.tsx", import.meta.url), "utf8");
  const drag = drawer.slice(drawer.indexOf("const drag = ("), drawer.indexOf("const pan = usePanGesture"));

  it("settles by `settleOpen` and tracks the heading in every drag, with no half-way mark of its own", () => {
    expect(drag).toContain("settleOpen(v, p.get(), from.get(), heading.get().dir)");
    expect(drag).toContain("headingStep(was, e.translationX)");
    expect(drag).not.toContain("p.get() > 0.5");
  });

  it("starts each drag from where the drawer shows, with no heading yet", () => {
    const activate = drag.slice(drag.indexOf("onActivate"), drag.indexOf("onUpdate"));
    expect(activate).toContain("from.set(p.get());");
    expect(activate).toContain("heading.set({ dir: 0, far: 0 });");
  });
});
