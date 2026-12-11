/**
 * The Journal's Code mark is the app's own glyph (the V5 `remote` glyph the nav draws), not a computer symbol, on Android and the web; iOS keeps its symbol until
 * the glyph is a symbol set there. Every other group keeps its symbol.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("expo-symbols", () => ({
  SymbolView: (props: { name: { web: string }; tintColor: string }) => createElement("i", { "data-symbol": props.name.web, "data-tint": props.tintColor }),
}));
vi.mock("@/nav/sylonav/NavGlyph", () => ({
  NavGlyph: (props: { id: string; tint?: string; selected: boolean }) =>
    createElement("b", { "data-glyph": props.id, "data-tint": props.tint, "data-selected": String(props.selected) }),
}));
vi.mock("@/design", async () => {
  const { colors } = await import("@/design/tokens");
  return { useTheme: () => ({ scheme: "light", isDark: false, colors: colors.light }) };
});
vi.mock("../../../mepedia/growth/PeriodHeader", () => ({ PeriodHeader: () => null }));
vi.mock("./nav", () => ({ useNav: () => ({}) }));
vi.mock("../items/period-words", () => ({ periodWords: () => "" }));
vi.mock("../items/span", () => ({ isCurrent: () => true }));

import { codeGlyphDrawn, GroupGlyph } from "./look";

describe("the Journal's group marks", () => {
  it("draws Code's own glyph on its hue, in the plate's ink, and no computer symbol", () => {
    const html = renderToStaticMarkup(createElement(GroupGlyph, { id: "remote", size: 24 }));
    expect(html).toContain('data-glyph="remote"');
    expect(html).toContain('data-tint="#FFFFFF"');
    expect(html).not.toContain("desktop_windows");
    expect(html).not.toContain("data-symbol");
  });

  it("keeps the other groups' symbols", () => {
    const html = renderToStaticMarkup(createElement(GroupGlyph, { id: "tasks", size: 24 }));
    expect(html).toContain('data-symbol="checklist"');
    expect(html).not.toContain("data-glyph");
  });

  it("keeps the symbol on iOS only", () => {
    expect(codeGlyphDrawn("remote", "ios")).toBe(false);
    expect(codeGlyphDrawn("remote", "android")).toBe(true);
    expect(codeGlyphDrawn("remote", "web")).toBe(true);
    expect(codeGlyphDrawn("tasks", "web")).toBe(false);
  });
});
