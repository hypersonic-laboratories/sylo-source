// A Sources row of an import says the server's line in every variant of a row (C2): the two-import case, where a screen holds a count of its own for the row,
// and the neutral state where the server has said nothing (C7).
import { describe, expect, it } from "vitest";

import { importSource, NOW, X23, X25, Y8 } from "../imports/status.fixtures";
import { sourceDetail, sourceDetailPieces } from "./view";

describe("a Sources row of an import says what the server says", () => {
  const x = importSource(X23, { source: "x", facts: 26 });
  const y = importSource(Y8, { source: "y", facts: 10 });

  it("says 23 new facts for X once Y archived two of its facts, and 8 new facts for Y", () => {
    expect(sourceDetailPieces(x, NOW).at(-1)).toBe("23 new facts");
    expect(sourceDetailPieces(y, NOW).at(-1)).toBe("8 new facts");
    expect(sourceDetailPieces(importSource(X25), NOW).at(-1)).toBe("25 new facts");
  });

  it("says it whatever count the screen holds for the row (a year's, a page's)", () => {
    for (const facts of [10, 24, 26, 3]) {
      expect(sourceDetail(x, NOW, facts, "")).toContain("23 new facts");
      expect(sourceDetail(y, NOW, facts, " on this page")).toContain("8 new facts");
      expect(sourceDetail(y, NOW, facts, "")).not.toMatch(/\b10 facts/u);
    }
  });

  it("says no count and no state where the server has said nothing", () => {
    const bare = importSource(undefined, { facts: 26 });
    const last = sourceDetailPieces(bare, NOW).at(-1);
    expect(last).toMatch(/^Today/u);
    expect(sourceDetail(bare, NOW, 26)).not.toMatch(/\bfacts?\b|Reading|Nothing new/u);
  });

  it("still counts a source that is no import its own way", () => {
    const message = { source: "m", kind: "message", at: NOW, version: 1, state: "kept", facts: 2 } as Parameters<typeof sourceDetail>[0];
    expect(sourceDetail(message, NOW, 2, "")).toContain("2 facts");
  });
});
