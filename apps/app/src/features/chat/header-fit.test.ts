import { describe, expect, it } from "vitest";

import { barFit, COMPACT_EDGE } from "./header-circles";

const NONE = { left: 0, right: 0 };
const fit = (bar: number, extra: Partial<Parameters<typeof barFit>[0]> = {}) =>
  barFit({ bar, bust: 80, lead: 1, trail: 2, edge: 24, inset: NONE, pillCap: 260, ...extra });

/** Where the pieces stand for a fit: the menu, the bust's room, the tasks and compose circles, each as [from, to]. */
function pieces(bar: number, f: ReturnType<typeof barFit>, extra: { lead?: number; trail?: number } = {}) {
  const lead = extra.lead ?? 1;
  const trail = extra.trail ?? 2;
  const left = f.edge;
  const right = bar - f.edge;
  return {
    menu: [left, left + lead * 44],
    circles: [right - (trail * 44 + (trail - 1) * 8), right],
    bust:
      f.bust === "none"
        ? null
        : f.bust === "centred"
          ? [bar / 2 - 40, bar / 2 + 40]
          : [f.start + (bar - f.start - f.end - 80) / 2, f.start + (bar - f.start - f.end + 80) / 2],
  };
}

describe("barFit: the menu, the tasks button and compose stay at every width", () => {
  it("keeps the bust centred at a phone and wider, with the usual air", () => {
    for (const bar of [390, 430, 768, 1280]) {
      expect(fit(bar)).toMatchObject({ bust: "centred", edge: 24 });
    }
  });

  it("a Remote session's header (settings, Background tasks and ⋯ trailing) at a phone's 390 pt leaves the bust between the clusters, clear of all three circles", () => {
    const f = fit(390, { trail: 3 });
    expect(f.bust).toBe("between");
    const p = pieces(390, f, { trail: 3 });
    expect(p.menu[1]).toBeLessThanOrEqual(p.bust![0]);
    expect(p.bust![1]).toBeLessThanOrEqual(p.circles[0]);
  });

  it("at 260 pt (a phone at 150% zoom) keeps all three circles, with less air, the bust between them", () => {
    const f = fit(260);
    expect(f.edge).toBe(COMPACT_EDGE);
    expect(f.bust).toBe("between");
    const p = pieces(260, f);
    // nothing overlaps and nothing is outside the bar
    expect(p.menu[1]).toBeLessThanOrEqual(p.bust![0]);
    expect(p.bust![1]).toBeLessThanOrEqual(p.circles[0]);
    expect(p.circles[1]).toBeLessThanOrEqual(260);
    expect(f.pillMax).toBeGreaterThan(60);
  });

  it("at 195 pt (200% zoom) there is no room for the bust beside three circles: the circles stay and the bust goes", () => {
    const f = fit(195);
    expect(f.bust).toBe("none");
    expect(f.edge).toBe(COMPACT_EDGE);
  });

  it("never overlaps a circle with the bust, whatever the width or the bust's size", () => {
    for (const bust of [44, 56, 68, 80, 100]) {
      for (let bar = 160; bar <= 1400; bar += 5) {
        const f = fit(bar, { bust });
        if (f.bust === "none") continue;
        const left = f.edge + 44 + 6;
        const right = bar - (f.edge + 2 * 44 + 8 + 6);
        const [from, to] = f.bust === "centred" ? [bar / 2 - bust / 2, bar / 2 + bust / 2] : [f.start, bar - f.end];
        expect(from, `bar ${bar} bust ${bust}`).toBeGreaterThanOrEqual(left - 0.5);
        expect(to, `bar ${bar} bust ${bust}`).toBeLessThanOrEqual(right + 0.5);
      }
    }
  });

  it("honours the safe area at the sides", () => {
    const f = fit(300, { inset: { left: 0, right: 20 } });
    expect(f.bust).toBe("between");
    expect(f.end).toBeGreaterThan(fit(300).end);
  });

  it("a side chat (the tasks button and its options) is the same two", () => {
    expect(fit(260, { trail: 2 }).bust).toBe("between");
  });

  it("a bar not measured yet is a normal one, and a hidden bust stays hidden", () => {
    expect(fit(0).bust).toBe("centred");
    expect(fit(390, { bust: null }).bust).toBe("none");
  });
});
