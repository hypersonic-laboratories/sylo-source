import { describe, expect, it } from "vitest";

import { readThemeColor, wantsLightInk } from "./theme";

describe("the colour an app's page wears", () => {
  it("takes an opaque computed colour or six hex digits, as #rrggbb", () => {
    expect(readThemeColor({ background: "rgb(14, 26, 43)" })).toBe("#0e1a2b");
    expect(readThemeColor({ background: "rgba(255, 255, 255, 1)" })).toBe("#ffffff");
    expect(readThemeColor({ background: "#0E1A2B" })).toBe("#0e1a2b");
  });

  it("takes nothing see-through, nothing else, and nothing that is not a string", () => {
    expect(readThemeColor({ background: "rgba(0, 0, 0, 0)" })).toBeUndefined();
    expect(readThemeColor({ background: "rgba(0, 0, 0, 0.5)" })).toBeUndefined();
    expect(readThemeColor({ background: "transparent" })).toBeUndefined();
    expect(readThemeColor({ background: "red; position: absolute" })).toBeUndefined();
    expect(readThemeColor({ background: "url(https://example.com)" })).toBeUndefined();
    expect(readThemeColor({ background: 12 })).toBeUndefined();
    expect(readThemeColor(null)).toBeUndefined();
    // never anything but six hex digits: no NaN, no channel past 255
    expect(readThemeColor({ background: "rgb(., ., .)" })).toBeUndefined();
    expect(readThemeColor({ background: "rgb(1.2.3, 0, 0)" })).toBeUndefined();
    expect(readThemeColor({ background: "rgb(300, 0, 0)" })).toBeUndefined();
  });

  it("says light words for a dark colour and dark words for a light one", () => {
    expect(wantsLightInk("#0e1a2b")).toBe(true);
    expect(wantsLightInk("#ffffff")).toBe(false);
    expect(wantsLightInk("#f7f7fb")).toBe(false);
  });
});
