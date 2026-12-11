import { describe, expect, it } from "vitest";
import { introCopy, savedCopy, shownCopy } from "./lines.ts";

const MADE = { kind: "made", at: Date.UTC(2026, 9, 9, 12, 0, 0) } as const;

describe("the first step of recovery words", () => {
  it("has no title of its own in Settings, whose page is already titled Recovery words", () => {
    expect(introCopy({ kind: "none" }, false).title).toBeUndefined();
    expect(introCopy(MADE, false).title).toBeUndefined();
  });

  it("titles the offer after onboarding, which has no page title", () => {
    expect(introCopy({ kind: "none" }, true).title).toBe("Your recovery words");
  });

  it("says what the words are in one short line, and when they were made and what new ones do", () => {
    const about = "24 words that add a device or bring your Sylo back if you lose this one.";
    expect(introCopy({ kind: "none" }, false)).toMatchObject({ about, made: undefined });
    expect(introCopy({ kind: "unknown" }, false)).toMatchObject({ about, made: undefined });
    expect(introCopy(MADE, false)).toMatchObject({ about, made: "Made Oct 9, 2026. New words replace these, and the old ones stop working." });
  });

  it("says they are seen once, without a line that argues with the button that shows them", () => {
    const { keep } = introCopy({ kind: "none" }, false);
    expect(keep).toBe("You see them once. Write them down and keep them safe: anyone who has them can open your Sylo.");
    expect(keep).not.toContain("can't show");
  });
});

describe("the later steps of recovery words", () => {
  it("title the words and the saved step only in the offer, which has no page title; Settings' page carries it once", () => {
    expect(shownCopy(true).title).toBe("Write these down");
    expect(shownCopy(false).title).toBeUndefined();
    expect(savedCopy(false, true).title).toBe("Saved");
    expect(savedCopy(true, false).title).toBeUndefined();
  });

  it("keep what is true in both places", () => {
    expect(shownCopy(true).text).toBe("All 24, in order. You'll need every one to add a device.");
    expect(shownCopy(false).text).toBe("Write these down, all 24 in order. You'll need every one to add a device.");
    expect(savedCopy(true, false).text).toBe("Saved. These are your recovery words now. Any words you made before no longer work.");
    expect(savedCopy(false, true).text).toBe("These are your recovery words now.");
  });
});
