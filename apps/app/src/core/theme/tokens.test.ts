import { describe, expect, it } from "vitest";
import { COLORS, FONTS, schemeFor, TYPE, textStyle, webTextStyle } from "./tokens.ts";

// WCAG 2's relative luminance and contrast ratio, enough to keep body text legible in both schemes.
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255);
  const [r = 0, g = 0, b = 0] = channels.map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

describe("colours", () => {
  it.each(["light", "dark"] as const)("keep %s text, bubbles and buttons at 4.5:1 or more", (scheme) => {
    const colors = COLORS[scheme];
    expect(contrast(colors.text, colors.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.muted, colors.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.onPersonBubble, colors.personBubble)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.onSyloBubble, colors.syloBubble)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.link, colors.syloBubble)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.onAccent, colors.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.warnText, colors.warn)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("schemeFor", () => {
  it("paints dark only when the device says dark", () => {
    expect(schemeFor("dark")).toBe("dark");
    expect(schemeFor("light")).toBe("light");
    expect(schemeFor(null)).toBe("light");
    expect(schemeFor(undefined)).toBe("light");
  });
});

describe("textStyle", () => {
  it("names the face for the weight, since Android picks static faces by name", () => {
    expect(textStyle(TYPE.title)).toEqual({ fontFamily: FONTS.semibold, fontSize: 24, lineHeight: 30 });
    expect(textStyle(TYPE.message).fontFamily).toBe(FONTS.regular);
  });
});

describe("webTextStyle", () => {
  it("sets a role in the Inter family the web's other text uses, the weight as a weight, never in a family the web doesn't register", () => {
    expect(webTextStyle(TYPE.title)).toMatchObject({ fontSize: 24, lineHeight: 30, fontWeight: "600" });
    expect(webTextStyle(TYPE.body)).toMatchObject({ fontWeight: "400" });
    expect(webTextStyle(TYPE.bodyMedium)).toMatchObject({ fontWeight: "500" });
    for (const role of Object.values(TYPE)) {
      expect(webTextStyle(role).fontFamily).toContain("Inter");
      expect(webTextStyle(role).fontFamily).not.toContain("Inter-");
    }
  });
});
