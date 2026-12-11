/**
 * The reading place through a layout that moves under it, each case put to two policies on the same scenario (./list-sim.ts says what each is):
 * `today` (what main does) must lose the place by more than 1 px, and `keeper` (./place-keeper.ts) must hold it within 1 px. A case where `today`
 * kept it would prove nothing, so each scenario is the smallest realistic order of events in which one mechanism of fontscale-diag-3's DIAGNOSIS.md bites.
 */
import { describe, expect, it } from "vitest";
import { type ChangeHeard, ListSim, type PolicyName } from "./list-sim";
import { SETTLE_MS } from "./place-keeper";

type Expect = { key: string; into: number } | { end: true };

/** How far the place is from where the scenario started it: px of the row's offset, or px of the end. */
function miss(sim: ListSim, expected: Expect): number {
  return "end" in expected ? sim.gapToEnd() : sim.intoOf(expected.key) - expected.into;
}

/** Runs a scenario under one policy; it starts the list, schedules what happens, and says where the place is to be at the end. */
function run(policy: PolicyName, scenario: (sim: ListSim) => Expect, until = 9000): { sim: ListSim; miss: number } {
  const sim = new ListSim(policy);
  const expected = scenario(sim);
  sim.run(until);
  return { sim, miss: miss(sim, expected) };
}

/** Both policies on one scenario: `today` loses the place, `keeper` holds it. Returns both for any further look. */
function bothWays(scenario: (sim: ListSim) => Expect, until?: number): { today: number; keeper: number } {
  const today = run("today", scenario, until).miss;
  const keeper = run("keeper", scenario, until).miss;
  expect(Math.abs(today), `today should lose the place (missed by ${today.toFixed(1)} px)`).toBeGreaterThan(1);
  expect(Math.abs(keeper), `keeper should hold it (missed by ${keeper.toFixed(1)} px)`).toBeLessThanOrEqual(1);
  return { today, keeper };
}

/** The place the list starts at, read back as what must be true at the end. */
function startedAt(sim: ListSim, offset: number): Expect {
  const place = sim.startAtOffset(offset);
  if (place.kind === "end") return { end: true };
  if (place.kind === "top") throw new Error("a place above the first row has no row to hold");
  return { key: place.key, into: sim.intoOf(place.key) };
}

const HEADER_LATE: ChangeHeard = { header: 400, waves: { order: "up", per: 6 } };

describe("the reading place through a layout change", () => {
  it("1. holds through one font flip 1.0 -> 2.0 -> 1.0, mid-list near the end (the header heard late, the rows at the bottom measured first)", () => {
    // 2.0 -> 1.0: native's header shrinks 150 px at once and the rows below the screen shrink first, so native clamps the offset before JavaScript has
    // heard of the header; the clamp's scroll event is not ours, today reads it as the person scrolling and lets go, and the place stays where it was clamped to.
    bothWays((sim) => {
      const expected = startedAt(sim, sim.nativeMax() - 300);
      sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down" } });
      sim.change(3000, { fontScale: 1 }, HEADER_LATE);
      return expected;
    });
  });

  describe("2. rapid flips", () => {
    it("(a) 2.0 then 1.0 within 0.7 s, heard as one change that ends where it began: JavaScript hears nothing, native moved twice", () => {
      // The layout value (width|text size) is the one JavaScript last saw, so today never captures, never clears and never holds: the place is whatever
      // the list's own size correction leaves, and a header heard after the rows are done is not made up for.
      bothWays((sim) => {
        const expected = startedAt(sim, sim.nativeMax() - 300);
        sim.change(100, { fontScale: 2 }, { valueChanged: false, header: 40, waves: { order: "down" } });
        sim.change(700, { fontScale: 1 }, { valueChanged: false, ...HEADER_LATE });
        return expected;
      });
    });

    it("(b) as two changes, the second landing mid-correction of the first", () => {
      bothWays((sim) => {
        const expected = startedAt(sim, sim.nativeMax() - 300);
        sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down", per: 3, gap: 40 } });
        sim.change(700, { fontScale: 1 }, { header: 400, waves: { order: "up", per: 6 } });
        return expected;
      });
    });

    it("(c) three flips in one second", () => {
      bothWays((sim) => {
        const expected = startedAt(sim, sim.nativeMax() - 300);
        sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down", per: 6 } });
        sim.change(450, { fontScale: 1 }, { header: 400, waves: { order: "up", per: 6 } });
        sim.change(800, { fontScale: 2 }, { header: 40, waves: { order: "down", per: 6 } });
        sim.change(1100, { fontScale: 1 }, { header: 400, waves: { order: "up", per: 6 } });
        return expected;
      });
    });
  });

  describe("3. width change: portrait -> landscape -> portrait (width 1600 -> 2560 -> 1600, viewport 2560 -> 1600 -> 2560)", () => {
    const portrait = { width: 1600, viewport: 2560 };
    const landscape = { width: 2560, viewport: 1600 };

    it("mid-list", () => {
      // Native resizes the list and clamps at once; JavaScript hears of the list's size 150 ms later, and the clamp's scroll event is not ours.
      bothWays((sim) => {
        sim.env.viewport = 2560;
        sim.js.viewport = 2560;
        // 20 px into a row that is 82 px tall here and 51 px in landscape: the place stays inside the row in both
        const expected = startedAt(sim, sim.jsStart() + sim.jsPos("r36") + 20);
        sim.change(100, landscape, { epoch: 60, viewport: 150, header: 150, waves: { order: "up", per: 6, gap: 40 } });
        sim.change(3000, portrait, { epoch: 60, viewport: 150, header: 150, waves: { order: "up", per: 6, gap: 40 } });
        return expected;
      });
    });

    it("at the end", () => {
      bothWays((sim) => {
        sim.env.viewport = 2560;
        sim.js.viewport = 2560;
        const expected = startedAt(sim, sim.nativeMax());
        sim.change(100, landscape, { epoch: 60, viewport: 150, header: 150, waves: { order: "up", per: 6, gap: 40 } });
        sim.change(3000, portrait, { epoch: 60, viewport: 150, header: 150, waves: { order: "up", per: 6, gap: 40 } });
        return expected;
      });
    });
  });

  it("4. holds when native has laid out and the rows are measured before JavaScript hears of the change", () => {
    // The rows are measured (and the list's own size correction runs) 200 ms before the epoch arrives: today captures from a list that is half done.
    bothWays((sim) => {
      const expected = startedAt(sim, sim.nativeMax() - 300);
      sim.change(100, { fontScale: 2 }, { header: 5, epoch: 200, waveStart: 10, waves: { order: "down", per: 3 } });
      sim.change(3000, { fontScale: 1 }, { header: 400, epoch: 200, waveStart: 10, waves: { order: "up", per: 3 } });
      return expected;
    });
  });

  describe("5. the header grows (the Notes sheet: a tall fact cut off at the top)", () => {
    const tall = (sim: ListSim): Expect => {
      sim.env.fontScale = 1;
      return startedAt(sim, sim.jsStart() + sim.jsPos("r49") + 150);
    };

    it("before the change is heard", () => {
      // Search opens above the facts (+300 px) and JavaScript hears the header first; the text-size change follows, with the header heard again.
      bothWays((sim) => {
        const expected = tall(sim);
        sim.change(100, { fontScale: 2 }, { header: 5, epoch: 200, waveStart: 10, waves: { order: "down", per: 3 } });
        sim.change(3000, { fontScale: 1 }, { header: 400, epoch: 200, waveStart: 10, waves: { order: "up", per: 3 } });
        return expected;
      });
    });

    it("after it", () => {
      bothWays((sim) => {
        const expected = tall(sim);
        sim.change(100, { fontScale: 2 }, { header: 400, waves: { order: "up", per: 6 } });
        sim.change(3000, { fontScale: 1 }, { header: 400, waves: { order: "up", per: 6 } });
        return expected;
      });
    });

    it("and the padding grows: today never moves the offset for a padding", () => {
      bothWays((sim) => {
        const expected = tall(sim);
        sim.change(100, { padding: 216 }, { epoch: null, header: null, padding: 40, waves: null });
        return expected;
      });
    });
  });

  it("6. at the end: the viewport shrinks, the composer shrinks, then rows above and on screen grow over 5 frames after the last row was measured (Chat)", () => {
    bothWays((sim) => {
      const expected = startedAt(sim, sim.nativeMax());
      sim.change(100, { viewport: 700 }, { epoch: null, header: null, viewport: 40, waves: null });
      sim.change(400, { viewport: 1200 }, { epoch: null, header: null, viewport: 40, waves: null });
      sim.change(900, { fontScale: 1.3 }, { header: 40, waves: { order: "up", per: 14, gap: 16 } });
      sim.change(3000, { fontScale: 1 }, { header: 40, waves: { order: "up", per: 14, gap: 16 } });
      return expected;
    });
  });

  it("7. holds when a late, stale scroll event arrives 150 ms after our last move (outside the 100 ms window)", () => {
    bothWays((sim) => {
      const expected = startedAt(sim, sim.jsStart() + sim.jsPos("r22") + 150);
      sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down", per: 6, gap: 150 } });
      // the first wave lands at 150 and moves the list; 120 ms later (outside the 100 ms window) an offset from well before arrives
      sim.at(270, () => sim.scrollEvent(sim.js.scroll - 1500));
      sim.change(3000, { fontScale: 1 }, { header: 40, waves: { order: "down", per: 6, gap: 150 } });
      sim.at(3270, () => sim.scrollEvent(sim.js.scroll - 1500));
      return expected;
    });
  });

  describe("8. a person or the app takes over mid-session", () => {
    it("a drag ends the hold, the person's scroll wins, and the place they landed on is then held", () => {
      // Both policies keep the new place here (today's own size correction picks up where the person stopped); what must differ from before is that the old place is let go.
      const landed = { key: "", into: 0 };
      const old = { key: "", into: 0 };
      for (const policy of ["today", "keeper"] as const) {
        const { sim, miss: off } = run(policy, (sim) => {
          const start = startedAt(sim, sim.nativeMax() - 1500);
          if (!("key" in start)) throw new Error("the list starts mid-list");
          Object.assign(old, start);
          sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down", per: 3, gap: 40 } });
          sim.at(300, () => {
            sim.drag(sim.native.scroll + 700);
            const place = sim.readPlace();
            if (place.kind === "row") Object.assign(landed, { key: place.key, into: place.into });
          });
          return landed;
        });
        expect(Math.abs(off), `${policy} holds the place the person landed on (missed by ${off.toFixed(1)} px)`).toBeLessThanOrEqual(
          policy === "keeper" ? 1 : Number.POSITIVE_INFINITY,
        );
        expect(Math.abs(sim.intoOf(old.key) - old.into), `${policy} did not pull the list back to where it was`).toBeGreaterThan(100);
      }
    });

    it("a jump ends the hold: the app's scroll wins, and the row it jumped to is then held", () => {
      const target = { key: "r10", into: 0 };
      const { sim, miss: off } = run("keeper", (sim) => {
        startedAt(sim, sim.nativeMax() - 1500);
        sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down", per: 3, gap: 40 } });
        sim.at(300, () => sim.jump({ kind: "row", key: "r10", into: 0 }));
        return target;
      });
      expect(Math.abs(off)).toBeLessThanOrEqual(1);
      expect(sim.keeper?.isOpen()).toBe(false);
    });
  });

  describe("9. the data changes mid-session", () => {
    it("(a) a row appended at the end keeps an end place at the end, while rows above grow over the next frames", () => {
      bothWays((sim) => {
        startedAt(sim, sim.nativeMax());
        sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down", per: 6, gap: 40 } });
        sim.at(130, () => {
          const key = sim.append();
          sim.at(230, () => sim.measure([key]));
        });
        return { end: true };
      });
    });

    it("(b) the anchor row removed mid-session falls back to its neighbour above, at its top", () => {
      const expected = { key: "r21", into: 0 };
      const keeper = run("keeper", (sim) => {
        const start = startedAt(sim, sim.nativeMax() - 1500);
        if (!("key" in start)) throw new Error("the list starts mid-list");
        sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down", per: 3, gap: 40 } });
        sim.at(200, () => sim.remove(start.key));
        expected.key = sim.keys[sim.keys.indexOf(start.key) - 1] ?? "";
        return expected;
      });
      expect(expected.key).not.toBe("");
      expect(Math.abs(keeper.miss), `keeper missed by ${keeper.miss.toFixed(1)} px`).toBeLessThanOrEqual(1);
      const today = run("today", (sim) => {
        const start = startedAt(sim, sim.nativeMax() - 1500);
        if (!("key" in start)) throw new Error("the list starts mid-list");
        sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down", per: 3, gap: 40 } });
        sim.at(200, () => sim.remove(start.key));
        return expected;
      });
      expect(Math.abs(today.miss), "today lets the place go when its row does").toBeGreaterThan(1);
    });
  });

  describe("11. at the top, inside the header", () => {
    it("a header that grows leaves the offset where it was: a place in the first row would push the top of the page out of view", () => {
      for (const offset of [0, 30]) {
        const sim = new ListSim("keeper");
        sim.startAtOffset(offset);
        sim.change(100, { fontScale: 2 }, { header: 400, waves: { order: "up", per: 6 } });
        sim.run(9000);
        expect(Math.abs(sim.native.scroll - offset), `offset ${offset}`).toBeLessThanOrEqual(1);
      }
    });
  });

  describe("10. settle", () => {
    it("no change for SETTLE_MS closes the session and reads the place of the settled list again", () => {
      const sim = new ListSim("keeper");
      sim.startAtOffset(sim.nativeMax() - 1500);
      sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down", per: 60, gap: 16 } });
      const states: Record<string, boolean | undefined> = {};
      // the last change is the measurement at 150
      sim.at(150 + SETTLE_MS - 20, () => {
        states.before = sim.keeper?.isOpen();
      });
      sim.at(150 + SETTLE_MS + 40, () => {
        states.after = sim.keeper?.isOpen();
      });
      sim.run(2000);
      expect(states).toEqual({ before: true, after: false });
      expect(sim.keeper?.rest()).toEqual(sim.readPlace());
    });

    it("a change at SETTLE_MS - 1 extends it, to SETTLE_MS after that one", () => {
      const sim = new ListSim("keeper");
      sim.startAtOffset(sim.nativeMax() - 1500);
      sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down", per: 60, gap: 16 } });
      sim.at(150 + SETTLE_MS - 1, () => sim.measure([sim.keys[0] as string]));
      const states: Record<string, boolean | undefined> = {};
      sim.at(150 + SETTLE_MS + 40, () => {
        states.firstDeadline = sim.keeper?.isOpen();
      });
      sim.at(150 + 2 * SETTLE_MS + 40, () => {
        states.secondDeadline = sim.keeper?.isOpen();
      });
      sim.run(2000);
      expect(states).toEqual({ firstDeadline: true, secondDeadline: false });
    });
  });
});

/**
 * The place is a point in the content (the line of text the reader is on), and not a count of px from the top of a row: a row of text is twice as tall at twice the
 * text size, and a reader at the tail of a tall reply has to find the end of that reply (and what follows it) where they were, not its middle. (a
 * failing reader run at 2.0 in 12: Chat, a long reply streaming, the top of the screen at the tail of the reply above the new one. The probe lines of
 * the failing device run said the list held 559 px into that reply to the pixel; the reply was 1250 px tall by then, and its tail, the message and the new reply
 * were below the screen.)
 */
describe("12. the point of a row the reader is on, through a change of its height", () => {
  /** A row of the sim's tall kind (a long reply): 3 x the usual height, so a good share of the screen. */
  const tallKey = (sim: ListSim) => sim.keys.find((key) => sim.trueHeight(key) > 250) as string;
  const share = (sim: ListSim, key: string) => sim.intoOf(key) / sim.trueHeight(key);

  for (const at of [0.9, 0.5, 0.1]) {
    it(`a reader ${Math.round(at * 100)} % down a tall row is ${Math.round(at * 100)} % down it at twice the text size, and back at 1.0`, () => {
      const sim = new ListSim("keeper");
      const key = tallKey(sim);
      sim.startAtOffset(sim.jsStart() + sim.jsPos(key) + at * sim.sizeOf(key));
      const before = share(sim, key);
      expect(before).toBeCloseTo(at, 1);
      sim.change(100, { fontScale: 2 }, { header: 40, waves: { order: "down" } });
      sim.run(3000);
      expect(Math.abs(share(sim, key) - before) * sim.trueHeight(key), "px off the line the reader was on at 2.0").toBeLessThanOrEqual(2);
      sim.change(4000, { fontScale: 1 }, { header: 40, waves: { order: "up" } });
      sim.run(7000);
      expect(Math.abs(share(sim, key) - before) * sim.trueHeight(key), "px off the line the reader was on back at 1.0").toBeLessThanOrEqual(2);
    });
  }

  it("keeps the line through a change of width as well (rows are shorter in landscape)", () => {
    const sim = new ListSim("keeper");
    const key = tallKey(sim);
    sim.startAtOffset(sim.jsStart() + sim.jsPos(key) + 0.8 * sim.sizeOf(key));
    const before = share(sim, key);
    sim.change(100, { width: 2560, viewport: 1600 }, { header: 40, viewport: 30, waves: { order: "down" } });
    sim.run(3000);
    expect(Math.abs(share(sim, key) - before) * sim.trueHeight(key)).toBeLessThanOrEqual(2);
  });
});
