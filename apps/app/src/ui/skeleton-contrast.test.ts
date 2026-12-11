import { describe, expect, it } from "vitest";

import { contrast } from "../design/chatTheme";
import { colors } from "../design/tokens";
import { boneColors, pageBone, previewLoadingLabel } from "./bones";

const themeOf = (scheme: "light" | "dark") => ({ colors: colors[scheme], isDark: scheme === "dark" }) as Parameters<typeof boneColors>[0];

describe("the bones of a page's picture", () => {
  it("stand out from the box they are drawn in, in light and in dark (the light ones read as a blank box)", () => {
    for (const scheme of ["light", "dark"] as const) {
      const t = themeOf(scheme);
      const bone = boneColors(t, "page").bone;
      expect(bone).toBe(pageBone(t));
      // the thumbnail's box is bg.sunken; a live preview's frame is the canvas (light) or the panel (dark)
      expect(contrast(bone, colors[scheme].bg.sunken)).toBeGreaterThanOrEqual(scheme === "light" ? 1.15 : 1.1);
      // on a white card the light bones read clearly, not only just (1.30 was pale)
      if (scheme === "light") expect(contrast(bone, colors.light.bg.canvas)).toBeGreaterThanOrEqual(1.35);
    }
  });

  it("are a clearer step than the canvas bones, which are the box's own colour in light", () => {
    const t = themeOf("light");
    expect(boneColors(t, "canvas").bone).toBe(colors.light.bg.sunken);
    expect(contrast(pageBone(t), colors.light.bg.sunken)).toBeGreaterThan(contrast(boneColors(t, "card").bone, colors.light.bg.sunken));
  });

  it("every preview that is still on its way carries the one label", () => {
    expect(previewLoadingLabel()).toBe("Loading preview");
  });
});
