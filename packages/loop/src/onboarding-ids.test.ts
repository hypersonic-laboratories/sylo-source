// biome-ignore-all lint/security/noSecrets: message ids written out, which only look random.
import { describe, expect, it } from "vitest";
import { beatMessageId, importEndedMessageId, importEndOfLines, importEndText } from "./onboarding.ts";

const LONG = "import-0123456789abcdefghijklmnopqrstuvwxyz0123456789";
// run, importEndedMessageId, beatMessageId(2, 9, run), beatMessageId(1, 8, run): frozen, so a restart finds the message it committed before
const FROZEN: readonly (readonly [string, string, string, string])[] = [
  ["import-AAECAwQFBgcICQoLDA0ODw", "import-ended-import-AAECAwQFBgcICQoLDA0ODw", "onb2-9-4y2px", "onb1-8-4y2px"],
  ["import-b-1", "import-ended-import-b-1", "onb2-9-x34umh", "onb1-8-x34umh"],
  ["import-hist", "import-ended-import-hist", "onb2-9-1djt29z", "onb1-8-1djt29z"],
  [LONG, "import-ended-pvt1qo", "onb2-9-pvt1qo", "onb1-8-pvt1qo"],
  ["import-x_y-z", "import-ended-import-x_y-z", "onb2-9-15phxt6", "onb1-8-15phxt6"],
];

describe("the message ids of an import", () => {
  it("are what the loop committed them under", () => {
    for (const [run, ended, nine, eight] of FROZEN) {
      expect(importEndedMessageId(run)).toBe(ended);
      expect(beatMessageId(2, 9, run)).toBe(nine);
      expect(beatMessageId(1, 8, run)).toBe(eight);
    }
    expect(beatMessageId(2, 3)).toBe("onb2-3");
    expect(beatMessageId(1, 6, "import-b-1")).toBe("onb1-6");
    expect(beatMessageId(2, 9)).toBe("onb2-9");
  });

  it("stay within a message id's letters, digits, - and _ and 64 characters", () => {
    for (const [run] of FROZEN) {
      expect(importEndedMessageId(run)).toMatch(/^[A-Za-z0-9_-]{1,64}$/u);
      expect(beatMessageId(2, 9, run)).toMatch(/^[A-Za-z0-9_-]{1,64}$/u);
    }
  });
});

describe("what Sylo says when a reading kept none of its facts", () => {
  it("says what a repeat that merged into what is there says", () => {
    const merged = importEndText({ phase: "none_kept" });
    expect(merged).toBe("Everything in that was in your Mepedia already, so there was nothing new to add.");
    expect(merged).toBe(importEndText(importEndOfLines(0, 3, false)));
  });
});
