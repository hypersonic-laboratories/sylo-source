import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";
import {
  AVATAR_SIZES,
  avatarScale,
  avatarSize,
  BUST_PT,
  DEFAULT_AVATAR_SIZE,
  headerGeometry,
  PILL_MIN_W,
  PILL_NAME_H,
  PILL_REST_H,
  PILL_SIDE_GAP,
  PILL_TUCK,
  type PillPlace,
  pillPlace,
  pillTuck,
} from "./avatar-size";

const HIT = 44;

describe("avatar size", () => {
  it("defaults to Extra large, an 80 pt bust, and lists the five sizes in order", () => {
    expect(DEFAULT_AVATAR_SIZE).toBe("xlarge");
    expect(BUST_PT.xlarge).toBe(80);
    expect(AVATAR_SIZES.map((s) => s.name)).toEqual(["Small", "Medium", "Large", "Extra large", "Hidden"]);
  });

  it("is 44, 56, 68 and 80 at an 800 pt tall screen", () => {
    expect([BUST_PT.small, BUST_PT.medium, BUST_PT.large, BUST_PT.xlarge]).toEqual([44, 56, 68, 80]);
    expect(headerGeometry("medium", HIT)).toEqual({ bust: 56, tuck: PILL_TUCK, pillTop: 0, pillMinH: 0, buttonTop: 6 });
  });

  it("scales with the screen's height: none under 800, in proportion above, a quarter more at most", () => {
    expect(avatarScale(640)).toBe(1);
    expect(avatarScale(800)).toBe(1);
    expect(avatarScale(924)).toBeCloseTo(1.155, 3);
    expect(avatarScale(1400)).toBe(1.25);
    // a phone 924 pt tall draws Extra large at 92
    expect(headerGeometry("xlarge", HIT, 923.4).bust).toBe(92);
    expect(headerGeometry("xlarge", HIT, 1400).bust).toBe(100);
    expect(headerGeometry("small", HIT, 640).bust).toBe(44);
  });

  it("keeps the buttons' centre level with the bust's at every size", () => {
    for (const id of ["small", "medium", "large", "xlarge"] as const) {
      const g = headerGeometry(id, HIT);
      expect(g.buttonTop + HIT / 2).toBe(g.bust! / 2);
    }
  });

  it("hidden: no bust, no tuck, and the resting pill one row with the buttons: the same top, the buttons' height", () => {
    const g = headerGeometry("hidden", HIT);
    expect(g.bust).toBeNull();
    expect(g.tuck).toBe(0);
    expect(g.pillTop).toBe(g.buttonTop);
    expect(g.pillMinH).toBe(HIT);
    expect(g.buttonTop).toBe(0);
    // so the pill's centre is the circles' centre
    expect(g.pillTop + g.pillMinH / 2).toBe(g.buttonTop + HIT / 2);
    // another button size moves the pill with it
    expect(headerGeometry("hidden", 40).pillMinH).toBe(40);
  });

  it("with a bust the pill keeps the name's own padding (no stretched height)", () => {
    for (const id of ["small", "medium", "large", "xlarge"] as const) expect(headerGeometry(id, HIT).pillMinH).toBe(0);
    expect(PILL_REST_H).toBe(32);
  });

  it("reads an unknown stored size as the default", () => {
    expect(avatarSize("huge")).toBe("xlarge");
    expect(avatarSize(undefined)).toBe("xlarge");
    expect(avatarSize(null)).toBe("xlarge");
    expect(headerGeometry("huge", HIT)).toEqual(headerGeometry("xlarge", HIT));
    expect(avatarSize("hidden")).toBe("hidden");
    // a size chosen before the default changed is still honoured
    expect(avatarSize("medium")).toBe("medium");
  });
});

describe("the pill beside the buttons (hidden)", () => {
  it("clears the wider of the two edges' clusters, centred", () => {
    // a 375 pt phone: ≡ (16 + 44) leading, Chats and New chat (2 × 44 + 8) trailing from 263
    expect(pillPlace(375, 60, 263, 260)).toEqual({ mode: "centred", maxW: 375 - 2 * (112 + 8) });
  });

  it("keeps its cap when there's room, or nothing measured yet", () => {
    expect(pillPlace(1200, 130, 1080, 260)).toEqual({ mode: "centred", maxW: 260 });
    expect(pillPlace(0, 0, 0, 260)).toEqual({ mode: "centred", maxW: 260 });
    expect(pillPlace(375, 0, 0, 260)).toEqual({ mode: "centred", maxW: 260 });
  });

  it("is symmetric about the bar's middle: twice the distance from it to the nearer edge of the larger cluster, less the gap on both sides", () => {
    // a 390 pt bar: ≡ ends at 64, two circles start at 262 (128 from the end)
    expect(pillPlace(390, 64, 262, 260)).toEqual({ mode: "centred", maxW: 2 * (195 - 128) - 2 * PILL_SIDE_GAP });
    // the clusters swapped end for end give the same room: no side is favoured, so the pill needs no offset to find one
    expect(pillPlace(390, 128, 326, 260)).toEqual(pillPlace(390, 64, 262, 260));
    // one cluster alone holds the pill off the middle by nothing: the larger sets the room, the smaller adds none
    expect(pillPlace(390, 64, 0, 260)).toEqual({ mode: "centred", maxW: Math.min(260, 390 - 2 * (64 + PILL_SIDE_GAP)) });
    expect(pillPlace(390, 0, 262, 260)).toEqual({ mode: "centred", maxW: 2 * (195 - 128) - 2 * PILL_SIDE_GAP });
  });

  it("moves into the free gap only where the middle has no readable room, centred there, the air kept at each end", () => {
    // 390 pt, ≡ + four circles (the side chat's header with Remote's extras): the trailing cluster reaches past the middle
    const p = pillPlace(390, 64, 390 - 20 - (4 * 44 + 3 * 8), 260);
    expect(p).toEqual({
      mode: "gap",
      maxW: 390 - (64 + PILL_SIDE_GAP) - (20 + 4 * 44 + 3 * 8 + PILL_SIDE_GAP),
      start: 64 + PILL_SIDE_GAP,
      end: 20 + 4 * 44 + 3 * 8 + PILL_SIDE_GAP,
    });
  });

  it("is centred exactly when the symmetric room is the readable minimum or more", () => {
    // 64 leading, the trailing cluster's edge at a distance d from the end: the room is 390 - 2 (d + gap)
    const room = (d: number) => 390 - 2 * (d + PILL_SIDE_GAP);
    const edge = (d: number) => pillPlace(390, 64, 390 - d, 260);
    expect(room(139)).toBeGreaterThanOrEqual(PILL_MIN_W);
    expect(edge(139).mode).toBe("centred");
    expect(room(140)).toBeLessThan(PILL_MIN_W);
    expect(edge(140).mode).toBe("gap");
    // a centred pill never carries margins to offset it
    expect(Object.keys(edge(139))).toEqual(["mode", "maxW"]);
  });
});

// the real clusters at each width (header-circles.ts `barFit`: 24 pt of edge air, 12 below COMPACT_BAR; 44 pt circles 8 apart): ≡ leading (or none), 1 to 4 trailing
const edgeAir = (bar: number) => (bar < 340 ? 12 : 24);
const clusters = (bar: number, lead: number, trail: number) => ({
  leadRight: lead > 0 ? edgeAir(bar) + lead * HIT : 0,
  trailLeft: trail > 0 ? bar - edgeAir(bar) - (trail * HIT + (trail - 1) * 8) : 0,
});
/** Where the pill's box stands in the bar, as the header lays it out: on the middle, or centred in the gap its margins leave. */
const boxOf = (bar: number, p: PillPlace) => {
  const left = p.mode === "centred" ? (bar - p.maxW) / 2 : p.start + (bar - p.start - p.end - p.maxW) / 2;
  return { left, right: left + p.maxW };
};

describe("the pill never stands under a circle, at any width or cluster", () => {
  const widths = Array.from({ length: 111 }, (_, i) => 320 + i);
  const cases = widths.flatMap((bar) => [0, 1].flatMap((lead) => [0, 1, 2, 3, 4].map((trail) => ({ bar, lead, trail }))));

  it("keeps PILL_SIDE_GAP clear of both clusters, from 320 to 430 pt, with 0 or 1 leading and 0 to 4 trailing", () => {
    for (const { bar, lead, trail } of cases) {
      const { leadRight, trailLeft } = clusters(bar, lead, trail);
      const p = pillPlace(bar, leadRight, trailLeft, 260);
      const { left, right } = boxOf(bar, p);
      const at = `${bar} pt, ${lead} + ${trail}, ${p.mode}`;
      expect(p.maxW, at).toBeGreaterThanOrEqual(0);
      if (lead > 0) expect(left - leadRight, `${at}: clearance from the leading cluster`).toBeGreaterThanOrEqual(PILL_SIDE_GAP);
      if (trail > 0) expect(trailLeft - right, `${at}: clearance from the trailing cluster`).toBeGreaterThanOrEqual(PILL_SIDE_GAP);
    }
  });

  it("is on the bar's middle, to the pixel, in every case where the symmetric room is the readable minimum or more", () => {
    let centred = 0;
    for (const { bar, lead, trail } of cases) {
      const { leadRight, trailLeft } = clusters(bar, lead, trail);
      const side = Math.max(leadRight, trailLeft > 0 ? bar - trailLeft : 0);
      const symmetric = side === 0 ? Number.POSITIVE_INFINITY : Math.floor(bar - 2 * (side + PILL_SIDE_GAP));
      const p = pillPlace(bar, leadRight, trailLeft, 260);
      const { left, right } = boxOf(bar, p);
      if (symmetric >= PILL_MIN_W) {
        centred++;
        expect(p.mode, `${bar} pt, ${lead} + ${trail}`).toBe("centred");
        expect(Math.abs((left + right) / 2 - bar / 2), `${bar} pt, ${lead} + ${trail}: centre delta`).toBe(0);
      } else expect(p.mode, `${bar} pt, ${lead} + ${trail}`).toBe("gap");
    }
    expect(centred).toBeGreaterThan(cases.length / 2);
  });

  it("keeps the main chat's real clusters (≡ + 1 or 2) on the middle at a phone's usual widths", () => {
    for (const bar of [360, 375, 390, 412, 430]) {
      for (const trail of [1, 2]) {
        const { leadRight, trailLeft } = clusters(bar, 1, trail);
        expect(pillPlace(bar, leadRight, trailLeft, 260).mode, `${bar} pt, 1 + ${trail}`).toBe("centred");
      }
    }
    // and at 320 pt with the one trailing circle
    const one = clusters(320, 1, 1);
    expect(pillPlace(320, one.leadRight, one.trailLeft, 260).mode).toBe("centred");
  });
});

describe("the pill's tuck under the bust follows the measured words", () => {
  it("keeps the whole tuck for the default size, and none once the name is larger or the bust has no room for one", () => {
    expect(pillTuck(PILL_TUCK, 0)).toBe(PILL_TUCK);
    expect(pillTuck(PILL_TUCK, PILL_NAME_H)).toBe(PILL_TUCK);
    expect(pillTuck(PILL_TUCK, PILL_NAME_H * 1.3)).toBe(0);
    expect(pillTuck(0, PILL_NAME_H * 1.3)).toBe(0);
  });

  it("ChatHeader lays the pill out by its measured name, so large text never rides over the bust", () => {
    const src = readFileSync(new URL("./ChatHeader.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/marginTop: top - pillTuck\(tuck, m\?\.nameH \?\? 0\)/);
  });
});
