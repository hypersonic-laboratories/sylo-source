/**
 * The sky's geometry is worked out once for a condition and a size, and a loop of the sky is a whole number of tiles, so a layer that falls one tile
 * then starts again joins its own start (./brief-sky). Nothing here is read per frame.
 */
import { describe, expect, it } from "vitest";

import { cloudSpots, cloudTone, FADE_SPAN, fadeAt, puffsOf, rainLayers, skyColorAt, skyFor, snowLayers, starGroups, tilePeriod, windLayers } from "./brief-sky";

describe("a loop of falling particles is a whole number of tiles", () => {
  it("tiles the fall no shorter than the part of the card the particles show in", () => {
    for (const [travel, shown] of [
      [600, 305],
      [330, 330],
      [1200, 305],
      [90, 300],
    ] as const) {
      const { period, times } = tilePeriod(travel, shown);
      expect(times).toBeGreaterThanOrEqual(1);
      expect(period * times).toBeCloseTo(travel, 6);
      expect(period).toBeGreaterThanOrEqual(Math.min(shown, travel));
    }
  });
  it("makes layers whose loops end where they began, for every weather that falls", () => {
    for (const condition of ["drizzle", "showers", "rain", "storm"] as const) {
      const layers = rainLayers(condition, 390, 700, 305);
      expect(layers).toHaveLength(2);
      for (const layer of layers) {
        expect(Number.isInteger(layer.loops)).toBe(true);
        expect(layer.particles.length).toBeGreaterThan(0);
      }
    }
    for (const layer of snowLayers(390, 700, 305)) expect(Number.isInteger(layer.loops)).toBe(true);
  });
  it("draws the same picture for the same size, and draws no rain for a clear sky", () => {
    expect(rainLayers("rain", 390, 600, 300)).toEqual(rainLayers("rain", 390, 600, 300));
    expect(rainLayers("clear", 390, 600, 300)).toEqual([]);
  });
  it("keeps a tall card's layers short: the tile follows what the particles show in, not the card", () => {
    const tall = rainLayers("rain", 390, 1200, 305)[0];
    const short = rainLayers("rain", 390, 400, 305)[0];
    expect((tall?.period ?? 0) < 1200 / 1.5).toBe(true);
    expect((short?.period ?? 0) > 0).toBe(true);
  });
});

describe("the fade under the header", () => {
  it("is the sky's own colour laid over a particle, as much as the particle would have faded", () => {
    const sky = skyFor("rain", false);
    expect(skyColorAt(sky, 0, 600)).toBe("rgb(61,76,96)");
    expect(skyColorAt(sky, 600, 600)).toBe("rgb(118,135,154)");
    expect(fadeAt(100, 260)).toBe(1);
    expect(fadeAt(260 + FADE_SPAN / 2, 260)).toBeCloseTo(0.5, 6);
    expect(fadeAt(2000, 260)).toBe(0.06);
  });
});

describe("the night and the wind", () => {
  it("puts every star in one of three twinkling groups", () => {
    const groups = starGroups(390, 600);
    expect(groups).toHaveLength(3);
    expect(groups.flat()).toHaveLength(46);
  });
  it("bakes the fade into each streak: a streak slides sideways, so its height never changes", () => {
    const layers = windLayers(390, 600, 100);
    expect(layers.flatMap((l) => l.streaks).length).toBe(16);
    expect(layers.flatMap((l) => l.streaks).some((s) => s.opacity < 0.2 * 0.5)).toBe(true);
  });
});

describe("the brief's clouds", () => {
  it("gives a clear sky and fog no clouds, and every cloudy sky some, far ones first", () => {
    expect(cloudSpots("clear", false, 340)).toEqual([]);
    expect(cloudSpots("fog", false, 340)).toEqual([]);
    for (const condition of ["partly", "cloudy", "drizzle", "rain", "showers", "storm", "snow", "wind"] as const) {
      const spots = cloudSpots(condition, false, 340);
      expect(spots.length, condition).toBeGreaterThan(0);
      // drawn in order, so a near cloud lies over a far one
      const firstNear = spots.findIndex((s) => s.depth === 1);
      expect(
        spots.slice(firstNear).every((s) => s.depth === 1),
        condition,
      ).toBe(true);
      // placed in points on the card
      for (const s of spots) {
        expect(s.width, condition).toBeGreaterThan(100);
        expect(s.x, condition).toBeGreaterThanOrEqual(-0.1 * 340);
        expect(s.x, condition).toBeLessThanOrEqual(340);
      }
    }
    expect(cloudSpots("storm", false, 340).length).toBeGreaterThan(cloudSpots("rain", false, 340).length);
    expect(cloudSpots("cloudy", false, 0)).toEqual([]);
  });

  it("lights a cloud from the top and shadows its base, and lifts it off a dark sky", () => {
    for (const condition of ["partly", "cloudy", "rain", "storm", "snow"] as const) {
      for (const dark of [false, true]) {
        const tone = cloudTone(condition, dark, false);
        const lum = (hex: string) => [1, 3, 5].reduce((sum, i) => sum + Number.parseInt(hex.slice(i, i + 2), 16), 0);
        expect(lum(tone.top), `${condition} ${dark}`).toBeGreaterThan(lum(tone.body));
        expect(lum(tone.body), `${condition} ${dark}`).toBeGreaterThan(lum(tone.base));
      }
    }
    // a cloud at night is moonlit, not white
    expect(cloudTone("partly", true, true)).not.toEqual(cloudTone("partly", true, false));
  });

  it("makes each cloud's puffs the same every time, biggest in the middle and inside the room drawn round them", () => {
    expect(puffsOf(10)).toEqual(puffsOf(10));
    expect(puffsOf(10)).not.toEqual(puffsOf(17));
    for (const seed of [3, 10, 17, 24, 31]) {
      const puffs = puffsOf(seed);
      expect(puffs.length).toBeGreaterThanOrEqual(5);
      expect(puffs.length).toBeLessThanOrEqual(7);
      const middle = puffs[Math.floor(puffs.length / 2)]?.r ?? 0;
      expect(middle).toBeGreaterThan(puffs[0]?.r ?? 0);
      // the drawing leaves 70 units round its 200 by 110 box (UiBriefSky ROOM): no puff's soft edge (1.2 r) reaches past it
      for (const p of puffs) {
        expect(p.cx - p.r * 1.2).toBeGreaterThan(-70);
        expect(p.cx + p.r * 1.2).toBeLessThan(270);
        expect(p.cy - p.r * 1.2).toBeGreaterThan(-70);
      }
    }
  });
});
