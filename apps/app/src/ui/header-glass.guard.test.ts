// The web's header carries no blur: the header is a gradient fade to the page and shapes with nothing blurred behind them, on every platform.
// The fade's own guard (edgeFade.render.test.ts) reads the files the fade is drawn from; the circles, the pill and the home line reach a blur
// through the Glass web twin, so they are read here: each shape the header draws is `flat`, and a flat glass has no backdrop filter.
import { describe, expect, it } from "vitest";

import { webGlassStyle } from "./glassStyle.ts";
import { readFileSync } from "./headlessChrome.ts";

const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const colors = { border: { subtle: "#ccc", highlight: "#fff" } };

/** Every file that draws a shape of the chat header: its circles (menu, tasks, chats, compose), its name pill and its home line. */
const HEADER_SHAPES = ["../features/chat/ChatHeader.tsx", "../features/background/TasksCircle.tsx"];

describe("the header's glass on the web", () => {
  it("is the opaque surface with no backdrop filter once it is solid, and blurs only where it is not", () => {
    for (const isDark of [false, true]) {
      const flat = webGlassStyle({ solid: true, isDark, colors }) as Record<string, unknown>;
      expect(flat.backdropFilter).toBeUndefined();
      expect(flat.WebkitBackdropFilter).toBeUndefined();
      expect(String(flat.backgroundColor)).not.toMatch(/rgba/);
      // (the translucent glass is still the web's chrome elsewhere: the composer, the menus)
      expect((webGlassStyle({ solid: false, isDark, colors }) as Record<string, unknown>).backdropFilter).toMatch(/blur/);
    }
  });

  it("is asked for flat by every shape the header draws: no Glass, no GlassIconButton without `flat`, and its circles are drawn by one flat button", () => {
    for (const file of HEADER_SHAPES) {
      const text = code(src(file));
      for (const tag of text.match(/<(Glass|GlassIconButton)\b[^>]*>/g) ?? []) expect(tag, `${file}: ${tag}`).toMatch(/\bflat\b/);
    }
    const header = code(src("../features/chat/ChatHeader.tsx"));
    expect(header).toMatch(/<GlassIconButton flat \{\.\.\.props\} \/>/);
    // the pill and the home line stood firm with their own 88% fill over the blur: nothing blurs now, so they are the one opaque surface
    expect(header).not.toMatch(/PILL_FIRM|backdrop|blur/i);
  });

  it("is passed on by the button and the glass: `flat` reaches Glass.web, which draws the solid style", () => {
    expect(code(src("./GlassIconButton.tsx"))).toMatch(/<Glass interactive flat=\{flat\}/);
    expect(code(src("./Glass.web.tsx"))).toMatch(/const reduce = useReduceTransparency\(\);\s*const solid = reduce \|\| flat === true;/);
  });
});
