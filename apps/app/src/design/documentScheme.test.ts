import { describe, expect, test } from "vitest";

import { type PageDocument, paintDocument } from "./documentScheme";
import { colors } from "./tokens";

/** A page as index.html leaves it: no inline styles, both per-scheme theme-color metas. */
function page() {
  const metas = [new Map([["content", "#FFFFFF"]]), new Map([["content", "#0B0B0C"]])];
  const doc = {
    documentElement: { style: {} as Record<string, string> },
    body: { style: {} as Record<string, string> },
    querySelectorAll: (selector: string) =>
      selector === 'meta[name="theme-color"]' ? metas.map((m) => ({ setAttribute: (k: string, v: string) => m.set(k, v) })) : [],
  };
  return { doc, metas, as: doc as unknown as PageDocument };
}

describe("paintDocument", () => {
  test("Dark chosen on a light device: the page, its controls and the toolbar tint go dark", () => {
    const { doc, metas, as } = page();
    paintDocument(as, "dark", colors.dark.bg.canvas);
    expect(doc.documentElement.style.colorScheme).toBe("dark");
    expect(doc.body.style.colorScheme).toBe("dark");
    expect(doc.documentElement.style.backgroundColor).toBe("#0B0B0C");
    expect(doc.body.style.backgroundColor).toBe("#0B0B0C");
    expect(metas.map((m) => m.get("content"))).toEqual(["#0B0B0C", "#0B0B0C"]);
  });

  test("Light chosen on a dark device: all of it goes light", () => {
    const { doc, metas, as } = page();
    paintDocument(as, "light", colors.light.bg.canvas);
    expect(doc.documentElement.style.colorScheme).toBe("light");
    expect(doc.body.style.colorScheme).toBe("light");
    expect(doc.body.style.backgroundColor).toBe("#FFFFFF");
    expect(metas.map((m) => m.get("content"))).toEqual(["#FFFFFF", "#FFFFFF"]);
  });
});
