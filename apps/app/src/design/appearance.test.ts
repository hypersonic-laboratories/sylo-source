import { describe, expect, it } from "vitest";

import {
  type Appearance,
  BACKGROUNDS,
  chooseMode,
  DEFAULT_APPEARANCE,
  drawnBackground,
  fromPreference,
  lookOf,
  MODE_CHOICES,
  MODES,
  modeChoiceOf,
  nativeScheme,
  readAppearance,
  readUnderneath,
  schemeOf,
  type ThemePreference,
  toPreference,
  type Underneath,
  wantsDark,
} from "./appearance";
import type { SkyTone } from "./sky";

// The appearance was one list of four ("system" | "light" | "dark" | "sylo"). It is two choices now, a mode and a background (a
// person's own background works in Light and in Dark alike). The promise of the split: nobody on one of the old four sees anything change.
const OLD: readonly ThemePreference[] = ["system", "light", "dark", "sylo"];
const TONES: readonly (SkyTone | null)[] = ["ink", "dusk", "night", null];

/** The rules as they were written in design/theme.tsx before the split, for the old four. */
const before = {
  scheme: (p: ThemePreference, systemLight: boolean, tone: SkyTone | null) =>
    p === "system" ? (systemLight ? "light" : "dark") : p === "sylo" ? (tone === "ink" ? "light" : "dark") : p,
  skyOn: (p: ThemePreference) => p === "sylo",
  // the sky's dimmer set followed the device's dark mode, and nothing else
  skyDim: (_: ThemePreference, systemLight: boolean) => !systemLight,
  native: (p: ThemePreference) => (p === "system" || p === "sylo" ? "unspecified" : p),
};

describe("the appearance as a mode and a background", () => {
  it("each of the old four choices is drawn exactly as it was: the same scheme, the same sky, the same native window, on a light and a dark device at every hour's tone", () => {
    for (const old of OLD) {
      const now = fromPreference(old);
      // what still asks by the old single choice gets the same answer
      expect(toPreference(now), old).toBe(old);
      expect(now.background === "sky", old).toBe(before.skyOn(old));
      expect(nativeScheme(now), old).toBe(before.native(old));
      for (const systemLight of [true, false]) {
        if (before.skyOn(old)) expect(wantsDark(now.mode, !systemLight), `${old} dim`).toBe(before.skyDim(old, systemLight));
        for (const tone of TONES) expect(schemeOf(now, systemLight, tone), `${old} ${systemLight} ${tone}`).toBe(before.scheme(old, systemLight, tone));
      }
    }
  });

  it("what was kept on a device before the split is read as the same choice, and reading it again changes nothing", () => {
    for (const old of OLD) {
      const read = readAppearance({ preference: old });
      expect(read).toEqual(fromPreference(old));
      expect(readAppearance(read)).toEqual(read);
      // zustand keeps the state under a version; whatever of the old state rides along is ignored
      expect(readAppearance({ preference: old, setPreference: null })).toEqual(read);
    }
  });

  it("nothing kept, or something damaged, is the default; a half-kept choice keeps its good half", () => {
    for (const kept of [undefined, null, 3, "dark", {}, { preference: "neon" }, { mode: 7, background: [] }])
      expect(readAppearance(kept)).toEqual(DEFAULT_APPEARANCE);
    expect(readAppearance({ mode: "dark", background: "lava" })).toEqual({ mode: "dark", background: "none" });
    expect(readAppearance({ mode: "sepia", background: "sky" })).toEqual({ mode: "system", background: "sky" });
    // the new shape wins over an old field left beside it
    expect(readAppearance({ mode: "light", background: "sky", preference: "dark" })).toEqual({ mode: "light", background: "sky" });
  });

  it("the new pairs: the sky under a forced Light or Dark takes that mode's set of skies, and its words still follow the sky", () => {
    // Light with the sky on a dark device: the bright skies; Dark with the sky on a light device: the dim ones
    expect(wantsDark("light", true)).toBe(false);
    expect(wantsDark("dark", false)).toBe(true);
    expect(wantsDark("system", true)).toBe(true);
    for (const mode of MODES) {
      expect(schemeOf({ mode, background: "sky" }, true, "ink")).toBe("light");
      expect(schemeOf({ mode, background: "sky" }, true, "night")).toBe("dark");
      // the window is never forced on the sky: the sky reads the device's own mode, and a forced window made that flip (design/theme.tsx)
      expect(nativeScheme({ mode, background: "sky" })).toBe("unspecified");
      expect(toPreference({ mode, background: "sky" })).toBe("sylo");
    }
  });

  it("every pair of the two choices is a choice", () => {
    for (const mode of MODES) for (const background of BACKGROUNDS) expect(readAppearance({ mode, background })).toEqual({ mode, background });
  });

  // A person's own picture as the background (design/backdrop): its look follows the mode, and a picture too dark to lighten keeps its dark look.
  it("a picture: the mode picks its look, its words' scheme is that look's, and it stands as a background to what asks by the old choice", () => {
    expect(lookOf("dark", false, true)).toBe("dark");
    expect(lookOf("light", true, true)).toBe("light");
    expect(lookOf("system", true, true)).toBe("dark");
    expect(lookOf("system", false, true)).toBe("light");
    // no light look: dark in every mode
    for (const mode of MODES) for (const systemDark of [true, false]) expect(lookOf(mode, systemDark, false)).toBe("dark");
    for (const mode of MODES) {
      expect(schemeOf({ mode, background: "photo" }, true, null, "light")).toBe("light");
      expect(schemeOf({ mode, background: "photo" }, true, "ink", "dark")).toBe("dark");
      expect(toPreference({ mode, background: "photo" })).toBe("sylo");
      // the native window: the picture's look under a forced mode (the keyboard and alerts match what is drawn), the device's own under Auto
      for (const look of ["light", "dark"] as const) expect(nativeScheme({ mode, background: "photo" }, look)).toBe(mode === "system" ? "unspecified" : look);
      expect(readAppearance({ mode, background: "photo" })).toEqual({ mode, background: "photo" });
    }
  });

  it("a picture chosen and not there is no background, never a blank app; Settings does not offer one as a row yet", () => {
    expect(drawnBackground("photo", false)).toBe("none");
    expect(drawnBackground("photo", true)).toBe("photo");
    expect(drawnBackground("sky", false)).toBe("sky");
    expect(drawnBackground("none", true)).toBe("none");
    expect(BACKGROUNDS).toEqual(["none", "sky"]);
  });
});

// The sky is a theme of its own, the fourth choice of the Mode control, not a background among the pictures. While it is on there
// is no picture and no Light or Dark to choose; leaving it brings back what was behind the app before it.
describe("the Mode control: Light, Dark, Auto and the sky", () => {
  const every: Appearance[] = MODES.flatMap((mode) => (["none", "sky", "photo"] as const).map((background) => ({ mode, background })));

  it("offers four choices, the sky last, and shows the sky for anything on it", () => {
    expect(MODE_CHOICES).toEqual(["light", "dark", "system", "sky"]);
    for (const a of every) expect(modeChoiceOf(a)).toBe(a.background === "sky" ? "sky" : a.mode);
  });

  it("puts the sky on over the device's own mode, remembering what was behind the app", () => {
    for (const a of every.filter((x) => x.background !== "sky")) {
      const { appearance, under } = chooseMode(a, "none", "sky");
      expect(appearance).toEqual({ mode: "system", background: "sky" });
      expect(under).toBe(a.background);
      // the sky's dimmer set still follows the device, as it always has
      expect(wantsDark(appearance.mode, true)).toBe(true);
      expect(wantsDark(appearance.mode, false)).toBe(false);
    }
  });

  it("brings the picture back when the sky is left, whichever mode is chosen; no background where there was none", () => {
    for (const choice of MODES) {
      for (const was of ["none", "photo"] as const) {
        const on = chooseMode({ mode: "dark", background: was }, "none", "sky");
        const off = chooseMode(on.appearance, on.under, choice);
        expect(off.appearance).toEqual({ mode: choice, background: was });
        expect(modeChoiceOf(off.appearance)).toBe(choice);
      }
    }
  });

  it("changes only the mode off the sky, and nothing when the sky is chosen again", () => {
    for (const a of every) {
      for (const under of ["none", "photo"] as const satisfies readonly Underneath[]) {
        if (a.background !== "sky") {
          for (const choice of MODES) expect(chooseMode(a, under, choice)).toEqual({ appearance: { mode: choice, background: a.background }, under });
        } else {
          expect(chooseMode(a, under, "sky")).toEqual({ appearance: a, under });
        }
      }
    }
  });

  it("a sky kept before there was anything to remember leaves to no background; what was kept is read back as it was", () => {
    // the old "sylo" choice, and every kept shape from before this field
    expect(readUnderneath(readAppearance({ preference: "sylo" }))).toBe("none");
    for (const kept of [undefined, null, 3, {}, { mode: "light", background: "sky" }, { under: "sky" }, { under: "neon" }])
      expect(readUnderneath(kept)).toBe("none");
    expect(readUnderneath({ mode: "system", background: "sky", under: "photo" })).toBe("photo");
    expect(readUnderneath({ under: "none" })).toBe("none");
  });
});
