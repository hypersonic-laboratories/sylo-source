import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";
import { contrast } from "./chatTheme";
import { hexToRgb } from "./color";
import { colors, type Scheme } from "./tokens";

const SCHEMES: Scheme[] = ["light", "dark"];

/** `fg` (a hex, or an rgba() string) laid over the opaque hex `ground`, as the screen paints it. */
function over(fg: string, ground: string): string {
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(fg);
  if (!m) return fg;
  const a = Number(m[4]);
  const under = hexToRgb(ground);
  const mix = [Number(m[1]), Number(m[2]), Number(m[3])].map((c, i) => Math.round(c * a + (under[i] ?? 0) * (1 - a)));
  return `#${mix.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

describe("a sheet's surface", () => {
  it("is near black in the dark, above the canvas and distinct from it", () => {
    expect(colors.dark.bg.sheet).toBe("#121214");
    expect(colors.dark.bg.sheet).not.toBe(colors.dark.bg.canvas);
    expect(contrast(colors.dark.bg.sheet, colors.dark.bg.canvas)).toBeGreaterThan(1.03);
    // never the gray of a raised surface, which is what made the tiles and rows on it blend into panels
    expect(contrast(colors.dark.bg.sheet, colors.dark.bg.surfaceRaised)).toBeLessThan(contrast(colors.dark.bg.canvas, colors.dark.bg.surfaceRaised));
  });

  it("keeps an edge against the page behind it, dimmed by the scrim: the hairline (border.strong) is what carries it on the attach panel and the dialogs", () => {
    for (const scheme of SCHEMES) {
      const c = colors[scheme];
      const page = over(c.bg.scrim, c.bg.canvas);
      // the dark sheet is near black over a dimmed page: ~1.1:1, so it may not drift to nothing, and its hairline must read on both sides of it
      expect(contrast(c.bg.sheet, page), scheme).toBeGreaterThanOrEqual(1.08);
      expect(contrast(over(c.border.strong, c.bg.sheet), c.bg.sheet), scheme).toBeGreaterThanOrEqual(1.2);
    }
  });

  for (const scheme of SCHEMES) {
    const c = colors[scheme];
    it(`${scheme}: a tile or a well on it reads and the grabber is a handle (3:1)`, () => {
      // dark: the gray panels once blended in at 1.03 to 1.24; light's white sheet with its #F1F2F6 well has always been 1.12
      expect(contrast(c.bg.sheetWell, c.bg.sheet)).toBeGreaterThanOrEqual(scheme === "dark" ? 1.3 : 1.1);
      expect(contrast(over(c.border.grabber, c.bg.sheet), c.bg.sheet)).toBeGreaterThanOrEqual(3);
    });
    it(`${scheme}: text on the sheet and on its wells holds AA`, () => {
      for (const ground of [c.bg.sheet, c.bg.sheetWell]) {
        expect(contrast(c.text.primary, ground), ground).toBeGreaterThanOrEqual(4.5);
        expect(contrast(c.text.secondary, ground), ground).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  // a card, row or field inside a sheet is a `sheetWell` (ui/SheetParts `useWell`), not the page's surface or sunken, which are the sheet's own colour or darker in dark
  for (const scheme of SCHEMES) {
    const c = colors[scheme];
    it(`${scheme}: the page's surface and sunken do not read on the sheet, the well does (the fills that sat on the old lighter sheet moved to it)`, () => {
      if (scheme === "dark") {
        expect(contrast(c.bg.surface, c.bg.sheet)).toBeLessThan(1.1);
        expect(contrast(c.bg.sunken, c.bg.sheet)).toBeLessThan(1.15);
      }
      expect(contrast(c.bg.sheetWell, c.bg.sheet)).toBeGreaterThanOrEqual(scheme === "dark" ? 1.3 : 1.1);
    });
  }
});

/** The fills inside a sheet are the well. Read from the sources: a fill put back to the page's surface would vanish on the near-black sheet. */
describe("what is drawn on a sheet", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
  const read = (rel: string) => fs.readFileSync(filePathOf(new URL(rel, import.meta.url)), "utf8");

  it.each([
    ["../features/pairing/ApprovalSheet.tsx", /styles\.card, \{ backgroundColor: colors\.bg\.sheetWell \}/],
    ["../apps/code/TasksSheet.tsx", /styles\.row,\s*\{\s*backgroundColor: colors\.bg\.sheetWell/],
    ["../apps/code/TasksSheet.tsx", /styles\.output, \{ backgroundColor: colors\.bg\.sheetWell/],
    ["../features/chat/ui/ConfirmLink.tsx", /styles\.url, \{ backgroundColor: colors\.bg\.sheetWell \}/],
    ["../features/ideas/IdeaSheet.tsx", /const well = colors\.bg\.sheetWell/],
  ])("%s draws its fill as the well", (file, fill) => {
    expect(read(file)).toMatch(fill);
  });

  it("has no card or row of the page's surface or sunken left in the sheets it was moved out of", () => {
    expect(read("../features/pairing/ApprovalSheet.tsx")).not.toMatch(/bg\.(surface|sunken)\b/);
    expect(read("../apps/code/TasksSheet.tsx")).not.toMatch(/bg\.sunken\b/);
  });

  it("gives the wide attach panel and the rename dialog a hairline edge (a dark sheet and its dimmed page are ~1.1:1)", () => {
    expect(read("../features/chat/attachments/AttachSheet.tsx")).toMatch(/borderWidth: StyleSheet\.hairlineWidth,\s*borderColor: colors\.border\.strong/);
    expect(read("../features/sidechats/ThreadMenu.tsx")).toMatch(
      /styles\.dialog,\s*\{[^}]*borderWidth: StyleSheet\.hairlineWidth,\s*borderColor: colors\.border\.strong/,
    );
  });
});
