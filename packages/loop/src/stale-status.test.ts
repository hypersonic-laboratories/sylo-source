import { describe, expect, test } from "vitest";
import { STALE_STATUS_MAX_CHARS, staleStatus, talksOfWorkUnderWay } from "./stale-status.ts";

describe("a turn's word on where work stands (change `stale-status-is-no-reply`)", () => {
  test("the bench's stale lines say work is under way, not done yet or never ran", () => {
    for (const line of [
      "Still working, it's about halfway through.",
      "I've kicked off a browser task to check that.",
      "I haven't found any restaurants yet. I can't run that search here.",
      "Sorry for the delay - I've set a background task running now.",
      "It should be with you any minute now.",
      "Give it a few minutes, it's on page 6 of 10.",
      "I never gathered the truth-tagged quotes.",
      "I'll let you know as soon as it's done.",
      "Nothing back yet.",
    ]) {
      expect(talksOfWorkUnderWay(line), line).toBe(true);
    }
  });

  test("an answer, a done, and a no to anything still going are not", () => {
    for (const line of [
      "Albert Einstein has the most, with 10.",
      "All done: the list is in the chat.",
      "Nothing is still running in the background.",
      "It finished a few minutes ago.",
      "Want me to look at Porto too?",
      "",
    ]) {
      expect(talksOfWorkUnderWay(line), line).toBe(false);
    }
    // A long reply is an answer, whatever it says.
    expect(talksOfWorkUnderWay(`Still working. ${"Einstein 10. ".repeat(40)}`)).toBe(false);
    expect(`Still working. ${"Einstein 10. ".repeat(40)}`.length).toBeGreaterThan(STALE_STATUS_MAX_CHARS);
  });

  test("is stale only once a task of this chat ended since the turn began and none is going", () => {
    const line = "Still working, about halfway.";
    expect(staleStatus(line, 100, [{ endedAt: 150 }], 0)).toBe(true);
    // One still going may be what it speaks of.
    expect(staleStatus(line, 100, [{ endedAt: 150 }], 1)).toBe(false);
    // One that ended before the turn began was in the chat the turn read.
    expect(staleStatus(line, 100, [{ endedAt: 50 }], 0)).toBe(false);
    // Another chat's task says nothing of this one.
    expect(staleStatus(line, 100, [{ endedAt: 150, elsewhere: true }], 0)).toBe(false);
    expect(staleStatus("Einstein has 10.", 100, [{ endedAt: 150 }], 0)).toBe(false);
  });
});
