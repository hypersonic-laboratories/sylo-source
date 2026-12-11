import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// The list stays hidden while it places (watchRest) until no row's height changed for SETTLE_QUIET_MS. A row that settles a pixel off its guess
// (100 to 101) is rounding, not the list still moving: if it resets that quiet timer, a list whose rows are all known still waits another beat
// before its first frame (a reopened task's rows, measured on an Android release build).
describe("the transcript's quiet timer", () => {
  const src = readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8");

  it("is reset by size changes that add up beyond GROW_SLOP, not by each one", () => {
    expect(src).toMatch(
      /sizeDrift\.current \+= Math\.abs\(size - previous\);\s+if \(sizeDrift\.current > GROW_SLOP\) \{\s+placing\.current\.sizedAt = Date\.now\(\);\s+sizeDrift\.current = 0;/,
    );
  });

  it("is not reset by every size event", () => {
    expect(src).not.toMatch(/noteMeasured\(itemData\);\s*placing\.current\.sizedAt = Date\.now\(\);/);
  });

  it("puts a list that never reported ready at its end before it shows, never shows it at once", () => {
    expect(src).toMatch(
      /placedAtEnd\(\(\) => \{\}\);\s+frame = requestAnimationFrame\(\(\) => \{\s+frame = requestAnimationFrame\(\(\) => setListShown\(true\)\);/,
    );
    expect(src).not.toMatch(/placing\.current\.since === undefined && setListShown\(true\)/);
  });

  it("does not take a list short of its end for placed because its last row sits above the composer", () => {
    expect(src).toMatch(/if \(!last \|\| gapOf\(state\) > AT_END\) \{/);
  });
});
