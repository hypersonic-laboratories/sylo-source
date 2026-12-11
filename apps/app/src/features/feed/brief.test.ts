import { FEED_BRIEF_MAX } from "@sylo/protocol/client/feed";
import { describe, expect, it } from "vitest";

import { briefToSend, briefView, clampBrief } from "./brief";

describe("the instructions sheet's Save", () => {
  it("needs words that differ from what is saved", () => {
    expect(briefView("", "Cover F1", false).canSave).toBe(false);
    expect(briefView("   ", "Cover F1", false).canSave).toBe(false);
    expect(briefView("Cover F1", "Cover F1", false).canSave).toBe(false);
    expect(briefView("  Cover F1  ", "Cover F1", false).canSave).toBe(false);
    expect(briefView("\u200b\u200b", "Cover F1", false).canSave).toBe(false);
    expect(briefView("Cover F1 and trains", "Cover F1", false).canSave).toBe(true);
  });

  it("is off and says Saving… while it saves", () => {
    expect(briefView("Cover trains", "Cover F1", true)).toEqual({ canSave: false, save: "Saving…", count: null });
    expect(briefView("Cover trains", "Cover F1", false).save).toBe("Save");
  });
});

describe("the count", () => {
  it("shows from 1,800 code points, and counts a picture as one", () => {
    expect(briefView("a".repeat(1799), "", false).count).toBeNull();
    expect(briefView("a".repeat(1800), "", false).count).toBe("1800 / 2000");
    expect(briefView("🚆".repeat(1800), "", false).count).toBe("1800 / 2000");
  });

  it("cuts a longer text to the limit by code points, never inside one", () => {
    expect([...clampBrief("🚆".repeat(FEED_BRIEF_MAX + 5))]).toHaveLength(FEED_BRIEF_MAX);
    expect(clampBrief("short")).toBe("short");
  });
});

describe("what is sent", () => {
  it("is the person's words, trimmed at the ends and nothing else", () => {
    expect(briefToSend("  Less crypto, more F1.\n")).toBe("Less crypto, more F1.");
    expect([...briefToSend(` ${"a".repeat(FEED_BRIEF_MAX + 10)} `)]).toHaveLength(FEED_BRIEF_MAX);
  });
});
