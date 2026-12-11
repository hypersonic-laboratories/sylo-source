import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// A note or a card that appears over the composer makes it taller, and with it the room under the rows. The native list keeps its newest row above the composer
// then (Transcript.tsx); the web list did not, so a refused send's note covered the bubble it was about.
describe("the web transcript keeps its newest row above a composer that grew", () => {
  const src = readFileSync(new URL("./Transcript.web.tsx", import.meta.url), "utf8");

  it("goes to the end when the composer grows, unless the person is reading above", () => {
    expect(src).toMatch(/const grew = composerH > composerWas\.current \+ GROW_SLOP;/);
    expect(src).toMatch(
      /if \(grew && items\.length > 0 && !awayRef\.current\) requestAnimationFrame\(\(\) => list\(\)\?\.scrollToEnd\(\{ animated: false \}\)\);/,
    );
  });
});

// The sent bubble and the dots come up in one eased move: the send's aim, the screen's instant scroll for a message written here and a new row's reveal all go
// through the one eased step, so none of them is a cut of its own.
describe("the web transcript's moves to a new row at the end share one eased step", () => {
  const src = readFileSync(new URL("./Transcript.web.tsx", import.meta.url), "utf8");

  it("aims the send through the eased step, not a cut", () => {
    const aim = src.slice(src.indexOf("const aim = (frame: number"), src.indexOf("aim(0, performance.now())"));
    expect(aim).toContain("easeStep(now)");
    expect(aim).not.toContain("scrollToEnd");
  });
  it("hands the screen's instant scroll to end to the reveal", () => {
    expect(src).toMatch(/if \(o\?\.animated === false\) return aiming\.current \? undefined : revealRef\.current\(\);/);
  });
  it("shows the list's own adjust for rows added at the end as a slide, and lets a size change join the running move", () => {
    expect(src).toContain("kept.scrollBy = ");
    expect(src).toMatch(/if \(ease\.current \|\| aiming\.current\) return;/);
  });
});

// Defect: after the first send of a session the typing dots were not followed. A row of a kind already measured is drawn at the size learned from the last one
// (./item-type.ts), so the dots measure what they were guessed to be, the list sends no size event, and nothing brought the new last row up until the reply.
describe("the web transcript follows a row added at the end without waiting for its size", () => {
  const src = readFileSync(new URL("./Transcript.web.tsx", import.meta.url), "utf8");

  it("aims at the end when a new last row arrives while the thread follows its end", () => {
    const effect = src.slice(src.indexOf("const seen = seenLast.current;"), src.indexOf("}, [lastRow]);"));
    expect(effect).toContain("newLastRow(");
    expect(effect).toContain("aimAtEnd()");
  });
  it("makes the send's aim and the arrival's the same one", () => {
    expect(src).toMatch(/const sendHere = useCallback\(\(\) => \{\s*setAway\(false\);\s*aimRef\.current\(\);/);
  });
  it("never leaves a settled aim's ease running to hold later follows off", () => {
    expect(src).toContain("EASE_STALE_MS");
    const end = src.slice(src.indexOf("aiming.current = false;\n        // settled within reach"), src.indexOf("aim(0, performance.now())"));
    expect(end).toContain("ease.current = null;");
  });
  it("brings a block of growth up over the reveal, not a cut", () => {
    expect(src).toContain('growMove({ gap: endGap(state), viewport: state.scrollLength, reduced: reducedRef.current }) === "reveal"');
  });
});
