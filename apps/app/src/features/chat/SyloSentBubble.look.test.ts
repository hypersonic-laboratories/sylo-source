// The Sylo-sent bubble's look: washed in the chat's accent, a faint hairline, the label in the accent's text shade. It is never the old
// style (white surface with the solid accent outline), and the label holds 4.5:1 on its wash in light and dark, in every chat colour.
import { describe, expect, it } from "vitest";

import { applyChatTheme, CHAT_THEMES, contrast } from "@/design/chatTheme";
import { colors } from "@/design/tokens";

import { syloSentLook } from "./sylo-sent";

/** `fg` (an rgba() or hex) laid over the opaque hex `bg`. */
function over(fg: string, bg: string): string {
  const m = /rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(fg);
  if (!m) return fg;
  const a = Number(m[4]);
  const back = [1, 3, 5].map((i) => Number.parseInt(bg.slice(i, i + 2), 16));
  const mix = [m[1], m[2], m[3]].map((c, i) => Math.round(Number(c) * a + (back[i] ?? 0) * (1 - a)));
  return `#${mix.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

describe("the Sylo-sent bubble's look", () => {
  for (const scheme of ["light", "dark"] as const) {
    for (const theme of CHAT_THEMES) {
      it(`${theme.id}, ${scheme}: washed, not the old solid outline on the surface, and the label reads at 4.5:1 on the wash`, () => {
        const themed = applyChatTheme(colors[scheme], theme.id, scheme);
        const look = syloSentLook(themed);
        expect(look.fill).toBe(themed.accent.subtle);
        expect(look.edge).toBe(themed.accent.border);
        // the old style: the surface fill and the solid accent for its edge
        expect(look.fill).not.toBe(themed.bg.surface);
        expect(look.edge).not.toBe(themed.accent.solid);
        expect(contrast(look.label, over(look.fill, themed.bg.surface))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
