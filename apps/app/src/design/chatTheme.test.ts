import { describe, expect, it } from "vitest";

import { readFileSync } from "../ui/headlessChrome";
import { accentHover, applyChatTheme, CHAT_THEMES, chatTheme, contrast, DEFAULT_CHAT_THEME, focusRing } from "./chatTheme";
import { hexToRgb } from "./color";
import { colors, type Scheme } from "./tokens";

const SCHEMES: Scheme[] = ["light", "dark"];
const AA = 4.5;
const NON_TEXT = 3;

describe("chat themes", () => {
  it("starts with the default, blue, whose shades are the design tokens themselves", () => {
    expect(CHAT_THEMES[0].id).toBe(DEFAULT_CHAT_THEME);
    for (const scheme of SCHEMES) {
      const s = CHAT_THEMES[0].shades[scheme];
      expect(s.bubble).toBe(colors[scheme].bubble.meBg);
      expect(s.solid).toBe(colors[scheme].accent.solid);
      expect(s.text).toBe(colors[scheme].accent.text);
      expect(focusRing(s, scheme)).toBe(colors[scheme].border.focus);
    }
  });

  it("has unique ids and names, and between six and eight of them", () => {
    expect(new Set(CHAT_THEMES.map((t) => t.id)).size).toBe(CHAT_THEMES.length);
    expect(new Set(CHAT_THEMES.map((t) => t.name)).size).toBe(CHAT_THEMES.length);
    expect(CHAT_THEMES.length).toBeGreaterThanOrEqual(6);
    expect(CHAT_THEMES.length).toBeLessThanOrEqual(8);
  });

  for (const theme of CHAT_THEMES) {
    for (const scheme of SCHEMES) {
      const s = theme.shades[scheme];
      const c = colors[scheme];
      it(`${theme.name} (${scheme}): white words on the bubble and the send arrow pass AA`, () => {
        expect(contrast("#FFFFFF", s.bubble)).toBeGreaterThanOrEqual(AA);
      });
      it(`${theme.name} (${scheme}): accent words pass AA on the canvas, the cards and Sylo's bubble`, () => {
        for (const ground of [c.bg.canvas, c.bg.surface, c.bg.grouped, c.bubble.themBg]) expect(contrast(s.text, ground), ground).toBeGreaterThanOrEqual(AA);
      });
      it(`${theme.name} (${scheme}): the accent fill and the keyboard ring hold 3:1`, () => {
        expect(contrast(s.solid, c.bg.canvas)).toBeGreaterThanOrEqual(NON_TEXT);
        for (const ground of [c.bg.canvas, c.bg.muted]) expect(contrast(focusRing(s, scheme), ground), ground).toBeGreaterThanOrEqual(NON_TEXT);
      });
    }
  }

  it("falls back to the default for an unknown or missing id", () => {
    expect(chatTheme("teal").id).toBe(DEFAULT_CHAT_THEME);
    expect(chatTheme(undefined).id).toBe(DEFAULT_CHAT_THEME);
    expect(chatTheme("pink").name).toBe("Pink");
  });
});

describe("applyChatTheme", () => {
  it("leaves the tokens untouched (the same object) for the default", () => {
    expect(applyChatTheme(colors.light, "blue", "light")).toBe(colors.light);
    expect(applyChatTheme(colors.dark, "nonsense", "dark")).toBe(colors.dark);
  });

  it("recolours the bubble, the accent, links and the keyboard ring, and nothing else", () => {
    const pink = chatTheme("pink").shades.dark;
    const out = applyChatTheme(colors.dark, "pink", "dark");
    expect(out.bubble.meBg).toBe(pink.bubble);
    expect(out.bubble.meText).toBe(colors.dark.bubble.meText);
    expect(out.bubble.themBg).toBe(colors.dark.bubble.themBg);
    expect(out.accent.solid).toBe(pink.solid);
    expect(out.accent.text).toBe(pink.text);
    expect(out.accent.solidPressed).toBe(pink.text);
    expect(out.accent.subtle).toMatch(/^rgba\(240,107,170,0\.14\)$/);
    expect(out.accent.border).toMatch(/^rgba\(240,107,170,0\.4\)$/);
    expect(out.text.link).toBe(pink.text);
    expect(out.text.primary).toBe(colors.dark.text.primary);
    expect(out.border.focus).toBe(pink.text);
    expect(out.border.subtle).toBe(colors.dark.border.subtle);
    expect(out.bg).toBe(colors.dark.bg);
    expect(out.status).toBe(colors.dark.status);
    expect(applyChatTheme(colors.light, "pink", "light").border.focus).toBe(chatTheme("pink").shades.light.solid);
  });

  it("never touches the tokens it starts from", () => {
    const before = JSON.stringify(colors);
    applyChatTheme(colors.light, "green", "light");
    expect(JSON.stringify(colors)).toBe(before);
  });
});

// The accent button's hover in dark was the blue literal #3482C4: with Pink chosen, a pink button turned blue under the pointer.
describe("an accent button under the pointer", () => {
  const apart = (a: string, b: string) => hexToRgb(a).reduce((sum, v, i) => sum + Math.abs(v - hexToRgb(b)[i]), 0);

  it("keeps its own theme's hue in dark, nearer its own fill than any other theme's", () => {
    for (const theme of CHAT_THEMES) {
      const hover = accentHover(applyChatTheme(colors.dark, theme.id, "dark"), "dark");
      const nearest = [...CHAT_THEMES].sort((a, b) => apart(hover, a.shades.dark.bubble) - apart(hover, b.shades.dark.bubble))[0];
      expect(nearest.id, theme.id).toBe(theme.id);
      expect(hover, theme.id).not.toBe(theme.shades.dark.bubble);
    }
  });

  it("keeps the white words readable, never below the blue hover dark always had (#3482C4, 4.09:1)", () => {
    for (const theme of CHAT_THEMES) {
      const hover = accentHover(applyChatTheme(colors.dark, theme.id, "dark"), "dark");
      expect(contrast(hover, "#FFFFFF"), theme.id).toBeGreaterThanOrEqual(contrast("#3482C4", "#FFFFFF"));
    }
  });

  it("looks as it did for the default blue, and is the pressed shade in light", () => {
    expect(apart(accentHover(colors.dark, "dark"), "#3482C4")).toBeLessThanOrEqual(12);
    expect(accentHover(applyChatTheme(colors.light, "pink", "light"), "light")).toBe(chatTheme("pink").shades.light.text);
  });

  it("is what the accent button draws", () => {
    const button = readFileSync(new URL("../ui/Button.tsx", import.meta.url), "utf8");
    expect(button).toContain("hover ? accentHover(c, theme.scheme) : c.bubble.meBg");
    expect(button).not.toContain("#3482C4");
  });
});

describe("the highlight from the picture", () => {
  it("is the theme whose colour is nearest the picture's own, graphite for a grey one", async () => {
    const { nearestTheme } = await import("./chatTheme");
    expect(nearestTheme("#4A7FB5")).toBe("blue");
    expect(nearestTheme("#3F6B3A")).toBe("green");
    expect(nearestTheme("#D9774A")).toBe("coral");
    expect(nearestTheme("#9A8468")).toBe("cocoa");
    expect(nearestTheme("#808080")).toBe("graphite");
    expect(nearestTheme("#8A7AB8")).toBe("purple");
    expect(nearestTheme("#C0507F")).toBe("pink");
  });

  it("reads a kept choice: the picture's nearest, the default with no picture, and any other as itself", async () => {
    const { resolveChatTheme } = await import("./chatTheme");
    expect(resolveChatTheme("picture", "#3F6B3A")).toBe("green");
    expect(resolveChatTheme("picture", null)).toBe("blue");
    expect(resolveChatTheme("pink", "#3F6B3A")).toBe("pink");
    expect(resolveChatTheme("nonsense", null)).toBe("blue");
  });
});

describe("a picture's own colour for its highlight", () => {
  it("is the most colourful of its average and its edges, so a blue sky over red rocks is not a muddy grey", async () => {
    const { pictureColour, nearestTheme } = await import("./chatTheme");
    const bigSur = {
      ground: "#6E6A66",
      colors: { dark: { top: "#2F5A86", bottom: "#5B3328" }, light: { top: "#6F97C2", bottom: "#9B6B5E" } },
    };
    expect(nearestTheme(bigSur.ground)).toBe("graphite");
    expect(nearestTheme(pictureColour(bigSur))).toBe("blue");
    const grey = { ground: "#777777", colors: { dark: { top: "#555555", bottom: "#444444" }, light: { top: "#999999", bottom: "#AAAAAA" } } };
    expect(nearestTheme(pictureColour(grey))).toBe("graphite");
  });
});
