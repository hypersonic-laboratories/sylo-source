// The Sylo sky reads the phone's dark mode through useColorScheme. Forcing the window to the sky's own scheme (Appearance.setColorScheme) made
// useColorScheme report that scheme instead, so on a light-mode iPhone by day the sky flipped bright, dim, bright and never settled (the sky
// did not render properly on a phone). The window stays the phone's own on the sky.

import { describe, expect, it } from "vitest";
import { readFileSync } from "../ui/headlessChrome";
import { BACKGROUNDS, MODES, nativeScheme } from "./appearance";

const theme = readFileSync(new URL("./theme.tsx", import.meta.url), "utf8");

describe("the theme on a phone", () => {
  it("never forces the window to the sky's scheme, which the sky would then read back as the phone's", () => {
    // the theme sets the native appearance from the one rule, and from nothing that follows the sky (the scheme, the tone)
    const set = theme.match(/Appearance\.setColorScheme\(([^;]*)\);/);
    expect(set, "the theme still sets the native appearance for a forced Light or Dark").not.toBeNull();
    expect(set![1]).toBe("nativeScheme(appearance, look)");
    expect(set![1]).not.toMatch(/\bscheme\b(?!\()|tone/);
    // and the rule: on the sky the window is the phone's own, whatever the mode; off it, a forced Light or Dark reaches the window
    for (const mode of MODES) expect(nativeScheme({ mode, background: "sky" }), mode).toBe("unspecified");
    expect(nativeScheme({ mode: "light", background: "none" })).toBe("light");
    expect(nativeScheme({ mode: "dark", background: "none" })).toBe("dark");
    expect(nativeScheme({ mode: "system", background: "none" })).toBe("unspecified");
    // a picture under a forced Light or Dark: the look it is drawn in (which never reads the device); under Auto the device's own
    expect(nativeScheme({ mode: "light", background: "photo" }, "dark")).toBe("dark");
    expect(nativeScheme({ mode: "dark", background: "photo" }, "light")).toBe("light");
    expect(nativeScheme({ mode: "system", background: "photo" }, "light")).toBe("unspecified");
    expect(BACKGROUNDS).toContain("sky");
  });
});
