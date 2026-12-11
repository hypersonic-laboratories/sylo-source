// The phone's select bar names its delete by what it does: "Delete forever" for documents your Sylo wrote, "Delete" for a mix, "Move to Trash" for the rest.
// Drawn by react-native-web, the web build's renderer.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => {} }));
vi.mock("@/design", () => ({
  radius: { row: 12, card: 16, tile: 14 },
  layout: { hit: 44 },
  nav: { bar: 64 },
  useTheme: () => ({ colors: new Proxy({}, { get: () => new Proxy({}, { get: () => "#000" }) }) }),
}));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return {
    Text: ({ children }: { children?: unknown }) => h("span", null, children as never),
    PressableScale: ({ children, accessibilityLabel }: { children?: unknown; accessibilityLabel?: string }) =>
      h("button", { "aria-label": accessibilityLabel }, children as never),
  };
});
vi.mock("./DriveFolders", () => ({ Glyph: ({ web }: { web: string }) => createElement("i", { "data-glyph": web }) }));

const { SelectBar } = await import("./DriveBars");
const { deleteKind } = await import("./trash");

const bar = (deletes?: ReturnType<typeof deleteKind>) =>
  renderToStaticMarkup(createElement(SelectBar, { n: 2, bottom: 0, onDone: () => {}, onMove: () => {}, onDelete: () => {}, deletes }));

describe("the select bar's delete", () => {
  const isDocument = (id: string) => id.startsWith("doc");

  it("says Delete forever, with its glyph, when every pick is a document your Sylo wrote", () => {
    const html = bar(deleteKind(["doc1", "doc2"], isDocument));
    expect(html).toContain('aria-label="Delete forever"');
    expect(html).toContain('data-glyph="delete_forever"');
    expect(html).not.toContain("Move to Trash");
  });

  it("says Delete for a mix and Move to Trash for files", () => {
    expect(bar(deleteKind(["doc1", "file1"], isDocument))).toContain('aria-label="Delete"');
    expect(bar(deleteKind(["file1"], isDocument))).toContain('aria-label="Move to Trash"');
    expect(bar()).toContain('aria-label="Move to Trash"');
  });

  it("says Move to Trash for documents too where they go to Trash (doc_trash)", () => {
    const html = bar(deleteKind(["doc1", "doc2"], isDocument, true));
    expect(html).toContain('aria-label="Move to Trash"');
    expect(html).not.toContain("Delete forever");
    expect(bar(deleteKind(["doc1", "file1"], isDocument, true))).toContain('aria-label="Move to Trash"');
  });
});
