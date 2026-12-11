import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// Both twins: the typing dots after a send are drawn at the size learned from the last ones, so no size event comes and the thread was left 60 pt short of them until the
// reply (web and phone alike, every send after the first in a session). A new last row is an arrival in itself (./follow.ts newLastRow).
describe("a row added at the end of a thread that follows its end is followed without a size event", () => {
  for (const file of ["Transcript.tsx", "Transcript.web.tsx"]) {
    it(`${file} follows it from its last-row effect`, () => {
      const src = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      const from = src.indexOf("newLastRow({");
      expect(from).toBeGreaterThan(0);
      const effect = src.slice(from - 200, src.indexOf("}, [lastRow]);", from));
      expect(effect).toContain("newLastRow(");
      expect(effect).toMatch(/endMoved\(|aimAtEnd\(/);
      if (file === "Transcript.tsx") expect(effect).toContain("ARRIVAL_WAIT_FRAMES");
    });
  }
});

// Defect: the word under your message left in one commit as the reply arrived, and the thread cut down by its line in one frame (the end fell, the offset clamped).
describe("the word under your message folds away", () => {
  it("is drawn by the folding line, not by a bare conditional", () => {
    const src = readFileSync(new URL("./Messages.tsx", import.meta.url), "utf8");
    expect(src).toContain("<ReceiptLine word={said} />");
    expect(src).not.toContain('testID="message-receipt"');
    const line = readFileSync(new URL("./ReceiptLine.tsx", import.meta.url), "utf8");
    expect(line).toContain("revealEase(t)");
    expect(line).toContain("duration.quick");
  });
});
