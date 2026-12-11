import { describe, expect, test, vi } from "vitest";

import { interTracking, typeScale } from "./typography";

// the real react-native cannot be parsed by Node: the web build stands in (the scale reads only `Platform`)
vi.mock("react-native", async () => await import("react-native-web"));

describe("Inter's tracking in the type scale", () => {
  test("follows Inter's own curve: −0.13 pt at 15 and −0.22 pt at 17, opening a hair at the smallest sizes", () => {
    expect(interTracking(15)).toBe(-0.13);
    expect(interTracking(17)).toBe(-0.22);
    expect([11, 12, 13, 14, 16, 18].map(interTracking)).toEqual([0.05, 0.01, -0.04, -0.09, -0.18, -0.26]);
  });

  test("chat and reading text, rows and captions take it; titles, the eyebrow and mono keep their own", () => {
    expect(typeScale.body.letterSpacing).toBe(-0.13);
    expect(typeScale.headline.letterSpacing).toBe(-0.22);
    expect(typeScale.row.letterSpacing).toBe(-0.22);
    expect(typeScale.caption2.letterSpacing).toBe(0.05);
    expect(typeScale["title.large"].letterSpacing).toBe(-0.3);
    expect(typeScale.eyebrow.letterSpacing).toBe(1.4);
    expect(typeScale["mono.code"].letterSpacing).toBe(0);
    for (const [name, style] of Object.entries(typeScale)) {
      if (style.fontSize >= 18 || name.startsWith("mono") || name === "eyebrow") continue;
      expect([name, style.letterSpacing]).toEqual([name, interTracking(style.fontSize)]);
    }
  });
});
