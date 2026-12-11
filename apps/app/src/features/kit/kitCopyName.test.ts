import { describe, expect, it } from "vitest";

import { isKitCopy, kitCopyName } from "./kitCopyName";
import { KIT_PDF_NAME } from "./kitPdf";

describe("the Kit copy's file name", () => {
  it("is random and recognised by the sweep, as is the fixed name earlier builds used", () => {
    const names = new Set(Array.from({ length: 20 }, () => kitCopyName()));
    expect(names.size).toBe(20);
    for (const name of names) expect(isKitCopy(name)).toBe(true);
    expect(isKitCopy(KIT_PDF_NAME)).toBe(true);
  });

  it("never claims another file in the cache", () => {
    expect(isKitCopy("Kit-xyz.pdf")).toBe(false);
    expect(isKitCopy("receipt.pdf")).toBe(false);
    expect(isKitCopy("Kit-0123456789abcdef.pdf.bak")).toBe(false);
  });
});
