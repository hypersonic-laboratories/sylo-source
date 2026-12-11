import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (rel: string) => fs.readFileSync(filePathOf(new URL(rel, import.meta.url)), "utf8");

describe("the attach sheet's place", () => {
  const source = read("./AttachSheet.tsx");

  it("is the small panel over the + only with a fine pointer, never by window width alone (a foldable open is ~900 dp)", () => {
    expect(source).toMatch(/const wide = FINE_POINTER && width >= WIDE/);
  });

  it("is the full-width bottom sheet on a touch device: DetailSheet `full`, no width cap, nothing to avoid a keyboard for", () => {
    expect(source).toMatch(/<DetailSheet[^>]*\bfull\b/);
    expect(source).toMatch(/<DetailSheet[^>]*avoidKeyboard=\{false\}/);
    expect(source).not.toMatch(/<DetailSheet[^>]*maxWidth/);
    expect(source).not.toMatch(/SHEET_MAX_W/);
  });

  it("takes the keyboard down as it opens (the sheet does not avoid it, and iOS leaves it over a transparent modal)", () => {
    expect(source).toMatch(/if \(!wide\) Keyboard\.dismiss\(\)/);
  });

  it("paints the sheet's own surface and well, not the raised gray", () => {
    expect(source).not.toMatch(/bg\.surfaceRaised|bg\.muted/);
  });
});

describe("DetailSheet `full`", () => {
  const source = read("../../../ui/DetailSheet.tsx");

  it("makes a bottom sheet at every width unless a mouse is the pointer", () => {
    expect(source).toMatch(/const place = full && !FINE_POINTER \? "sheet" : detail/);
  });

  it("pads for the system bar by its own window's inset (inside the Modal), never by the tab screen's, which holds the tab bar's room too", () => {
    expect(source).toMatch(/<SafeAreaProvider[^>]*>[\s\S]*<GestureHandlerRootView/);
    expect(source).toMatch(/function SheetBottomInset/);
    // the one reader of the insets in the sheet's own body would be the screen's again
    const body = source.slice(source.indexOf("export function DetailSheet("), source.indexOf("export function SheetBottomInset"));
    expect(body).not.toMatch(/useSafeAreaInsets\(\)/);
  });

  it("paints bg.sheet for its surface and the fade over a pinned foot", () => {
    expect(source).toMatch(/backgroundColor: c\.bg\.sheet/);
    expect(source).toMatch(/const surfaceColor = c\.bg\.sheet/);
  });
});
