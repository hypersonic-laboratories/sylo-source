// The loader of the sheets the build takes out of <head> (./sheets.ts): a view's sheet is added once, when it is first asked for, and the view waits only until
// it is in or failed. A fake page, so no browser: a link "loads" when the test says so.
import { describe, expect, it } from "vitest";
import { sheet, sheetIn } from "./sheets.ts";

type FakeLink = { rel: string; href: string; onload: (() => void) | null; onerror: (() => void) | null; remove(): void };

function page(content: string | undefined) {
  const head: FakeLink[] = [];
  const doc = {
    querySelector: (selector: string) => (selector === 'meta[name="sylo-sheets"]' && content !== undefined ? { content } : null),
    createElement: () => {
      const link: FakeLink = { rel: "", href: "", onload: null, onerror: null, remove: () => head.splice(head.indexOf(link), 1) };
      return link;
    },
    head: { appendChild: (link: FakeLink) => head.push(link) },
  } as unknown as Document;
  return { doc, head };
}

const XTERM = "/_expo/static/css/xterm-8a7c4e0dca731c11dbe6bdff98fb667c.css";
const MAP = "/_expo/static/css/maplibre-gl-251fdbfda84eb147f0a36795135ef43b.css";
const NAMED = `xterm=${XTERM},maplibre-gl=${MAP}`;

describe("a sheet the build holds back", () => {
  // breaks when a view draws before its sheet is in (the map's pins and the terminal's hidden field unstyled), or adds it twice
  it("is added to <head> when first asked for, once, and the view waits until it is in", async () => {
    const { doc, head } = page(NAMED);
    let isIn = false;
    const asked = sheet("maplibre-gl", doc).then(() => {
      isIn = true;
    });
    expect(head.map((link) => [link.rel, link.href])).toEqual([["stylesheet", MAP]]);
    expect(sheet("maplibre-gl", doc)).toBe(sheet("maplibre-gl", doc));
    expect(head).toHaveLength(1);
    await Promise.resolve();
    expect(isIn).toBe(false);
    expect(sheetIn("maplibre-gl", doc)).toBe(false);
    head[0]?.onload?.();
    await asked;
    expect(isIn).toBe(true);
    expect(sheetIn("maplibre-gl", doc)).toBe(true);
    expect(sheetIn("xterm", doc)).toBe(false);
  });

  it("lets the view draw after a failed load, and is asked for again by the next one", async () => {
    const { doc, head } = page(NAMED);
    const asked = sheet("xterm", doc);
    head[0]?.onerror?.();
    await asked;
    expect(head).toEqual([]);
    expect(sheetIn("xterm", doc)).toBe(false);
    void sheet("xterm", doc);
    expect(head.map((link) => link.href)).toEqual([XTERM]);
  });

  it("adds nothing where the page names none (the dev server, whose import adds the sheet itself)", async () => {
    for (const { doc, head } of [page(undefined), page(`xterm=${XTERM}`)]) {
      await sheet("maplibre-gl", doc);
      expect(head).toEqual([]);
      expect(sheetIn("maplibre-gl", doc)).toBe(true);
    }
    await expect(sheet("xterm", undefined)).resolves.toBeUndefined();
    expect(sheetIn("xterm", undefined)).toBe(true);
  });
});
