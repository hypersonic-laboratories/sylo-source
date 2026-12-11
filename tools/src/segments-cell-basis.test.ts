// The labelled segments' cells swap style as the person chooses (ui/IconSegments `LabeledSegments`). Yoga on iOS and Android keeps a
// flex-basis it has computed once, so a cell that goes from the chosen one (basis its content) to `flex: 1` (basis 0) keeps its old width and the
// others shrink to a sliver; the web recomputes and shows no fault, so only a device shows it (Android, 2026-10-20). The cells must never set
// a flex-basis, nor use the `flex` shorthand that sets one.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE = readFileSync(fileURLToPath(new URL("../../apps/app/src/ui/IconSegments.tsx", import.meta.url)), "utf8");

/** The code of one style entry (`name: { ... },`) in the file's StyleSheet, without comments. */
function styleOf(name: string): string {
  const found = [...SOURCE.replace(/^\s*\/\/.*$/gm, "").matchAll(new RegExp(`^\\s{2}${name}: \\{[^}]*\\}`, "gm"))];
  return found[0]?.[0] ?? "";
}

describe("the labelled segments' cells", () => {
  for (const name of ["cell", "chosen"]) {
    it(`${name} keeps the auto flex-basis`, () => {
      const style = styleOf(name);
      expect(style).not.toBe("");
      expect(style).not.toMatch(/\bflex:/);
      expect(style).not.toMatch(/flexBasis/);
    });
  }

  it("the others still share what the chosen one leaves, and the chosen one is as wide as its content", () => {
    expect(styleOf("cell")).toMatch(/flexGrow: 1/);
    expect(styleOf("chosen")).toMatch(/flexGrow: 0, flexShrink: 0/);
  });
});
