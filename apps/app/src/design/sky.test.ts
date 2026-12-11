import { describe, expect, it } from "vitest";

import { mixOklab, parseColor, withAlpha } from "./color";
import { dayValue, periodAt, SKY_KEYS, SKY_LOCATIONS, sameSky, skyAt, skyColorAt } from "./sky";

/** Whether two hex colours are within `by` of each other on every channel. */
const close = (a: string | undefined, b: string | undefined, by = 4) => {
  const p = parseColor(a ?? "").rgb;
  const q = parseColor(b ?? "").rgb;
  return p.every((x, i) => Math.abs(x - q[i]!) <= by);
};

const at = (h: number, m = 0) => {
  const d = new Date(2026, 10, 24);
  d.setHours(h, m, 0, 0);
  return d;
};

describe("the Sylo sky", () => {
  it("reads the day as one number off the clock: each key at its time, halfway between two keys at the halfway time, round past midnight", () => {
    SKY_KEYS.forEach((k, i) => expect(dayValue(k.at)).toBeCloseTo(i, 5));
    // halfway from noon (11:30) to afternoon (15:00)
    expect(dayValue(13 * 60 + 15)).toBeCloseTo(3.5, 5);
    // late night starts at midnight and runs to before dawn (04:45)
    expect(dayValue(0)).toBeCloseTo(8, 5);
    expect(dayValue(4 * 60 + 44)).toBeLessThan(9);
    expect(dayValue(4 * 60 + 45)).toBeCloseTo(0, 5);
  });

  it("names the part of the day in six: early morning, morning, afternoon, evening, night, late night", () => {
    expect(periodAt(dayValue(5 * 60))).toBe("earlyMorning");
    expect(periodAt(dayValue(9 * 60))).toBe("morning");
    expect(periodAt(dayValue(14 * 60))).toBe("afternoon");
    expect(periodAt(dayValue(18 * 60))).toBe("evening");
    expect(periodAt(dayValue(21 * 60))).toBe("night");
    expect(periodAt(dayValue(1 * 60))).toBe("lateNight");
  });

  it("holds each part of the day for most of its stretch: nine in the morning is the morning sky, half past three the afternoon's", () => {
    const morning = skyAt(at(7, 45), { dim: false });
    expect(close(skyAt(at(9, 0), { dim: false }).colors[0], morning.colors[0])).toBe(true);
    const afternoon = skyAt(at(15, 0), { dim: false });
    expect(close(skyAt(at(15, 30), { dim: false }).colors[0], afternoon.colors[0])).toBe(true);
    // and turns across the middle: halfway from noon to afternoon is neither
    const between = skyAt(at(13, 15), { dim: false });
    expect(close(between.colors[0], skyAt(at(11, 30), { dim: false }).colors[0])).toBe(false);
    expect(close(between.colors[0], afternoon.colors[0])).toBe(false);
  });

  it("takes the words' tone from how bright the sky is: ink by day, white over smoked glass at dusk, white over lifted glass at night", () => {
    expect(skyAt(at(9, 0), { dim: false }).tone).toBe("ink");
    expect(skyAt(at(15, 30), { dim: false }).tone).toBe("ink");
    expect(skyAt(at(19, 0), { dim: false }).tone).toBe("dusk");
    expect(skyAt(at(21, 30), { dim: false }).tone).toBe("night");
    expect(skyAt(at(2, 0), { dim: false }).tone).toBe("night");
    // a dim (dark mode) day is never ink
    expect(skyAt(at(9, 0), { dim: true }).tone).toBe("dusk");
  });

  it("has the sun up by day and down at night, warmer low in the evening than overhead", () => {
    const noon = skyAt(at(12, 30), { dim: false });
    expect(noon.sun.o).toBe(1);
    const night = skyAt(at(21, 30), { dim: false });
    expect(night.sun.o).toBe(0);
    // the sun is warmer low in the evening than overhead
    expect(skyAt(at(18, 0), { dim: false }).sun.warm).toBeGreaterThan(noon.sun.warm);
  });

  it("is a five-stop gradient at every moment, with stars and lit windows only at night, and most windows dark late", () => {
    const noon = skyAt(at(11, 30), { dim: false });
    expect(noon.colors).toHaveLength(SKY_LOCATIONS.length);
    expect(noon.colors[0]?.toUpperCase()).toBe("#4B95E9");
    expect(noon.stars).toBe(0);
    expect(noon.lights).toBe(0);
    const night = skyAt(at(21, 30), { dim: false });
    // the stars are there at night, and fainter the later it is (they distract late at night): never the site's full strength,
    // a half or less from midnight on
    expect(night.stars).toBeGreaterThanOrEqual(0.7);
    expect(night.stars).toBeLessThanOrEqual(0.8);
    for (const [h, m] of [
      [0, 0],
      [1, 30],
      [3, 0],
    ] as const) {
      const late = skyAt(at(h, m), { dim: false }).stars;
      expect(late, `${h}:${m}`).toBeLessThanOrEqual(0.5);
      expect(late, `${h}:${m}`).toBeLessThan(night.stars);
      expect(late, `${h}:${m}`).toBeGreaterThan(0.3);
    }
    expect(night.lights).toBeGreaterThan(0.8);
    expect(night.late).toBe(0);
    expect(skyAt(at(2, 0), { dim: false }).late).toBe(1);
  });

  it("gives a fade the sky's colour where it sits", () => {
    const sky = skyAt(at(19, 0), { dim: false });
    expect(close(skyColorAt(sky.colors, 0), sky.colors[0], 0)).toBe(true);
    expect(close(skyColorAt(sky.colors, 1), sky.colors[4], 0)).toBe(true);
    expect(close(skyColorAt(sky.colors, 0.3), sky.colors[1], 0)).toBe(true);
  });

  it("asks for no redraw when nothing you can see has changed", () => {
    expect(sameSky(skyAt(at(13, 0), { dim: false }), skyAt(at(13, 0), { dim: false }))).toBe(true);
    // the sun moves in steps of a few px, and a set one is held still
    expect(sameSky(skyAt(at(23, 0), { dim: false }), skyAt(at(23, 1), { dim: false }))).toBe(true);
    expect(sameSky(skyAt(at(13, 0), { dim: false }), skyAt(at(19, 0), { dim: false }))).toBe(false);
  });
});

describe("colours that may be translucent (glass over the sky)", () => {
  it("parses hex, rgb(a) and transparent", () => {
    expect(parseColor("#FF0000")).toEqual({ rgb: [255, 0, 0], a: 1 });
    expect(parseColor("rgba(255,255,255,0.14)")).toEqual({ rgb: [255, 255, 255], a: 0.14 });
    expect(parseColor("transparent").a).toBe(0);
  });

  it("keeps the strings opaque colours always gave, and multiplies a translucent one's alpha", () => {
    expect(withAlpha("#2F7EC0", 0.5)).toBe("rgba(47,126,192,0.5)");
    expect(withAlpha("rgba(255,255,255,0.14)", 0.5)).toBe("rgba(255,255,255,0.07)");
    expect(withAlpha("transparent", 1)).toBe("rgba(0,0,0,0)");
  });

  it("mixes opaque colours to hex as before, and towards clear as a fade, never through black", () => {
    expect(mixOklab("#000000", "#FFFFFF", 0)).toBe("#000000");
    const fade = mixOklab("#FFFFFF", "transparent", 0.5);
    expect(parseColor(fade).rgb).toEqual([255, 255, 255]);
    expect(parseColor(fade).a).toBeCloseTo(0.5, 3);
  });
});
