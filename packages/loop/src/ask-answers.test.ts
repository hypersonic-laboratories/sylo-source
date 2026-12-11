import { describe, expect, test } from "vitest";
import { TAPPABLE_ASK_HINT, TAPPABLE_ASK_MESSAGE } from "./ask-answers.ts";
import { BROWSER_TEXT, CONVERSATION_TEXT, TASK_TEXT } from "./prompt-text.ts";

describe("the lab conversation prompt (G5)", () => {
  test("never says job or jobs: the chat turn learns the word from it and repeats it to the person", () => {
    expect(CONVERSATION_TEXT.length).toBeGreaterThan(500);
    expect(CONVERSATION_TEXT).not.toMatch(/\bjobs?\b/iu);
  });
});

describe("the words a lab task is told about its question (G11)", () => {
  const clauseOf = (text: string): string => text.slice(text.indexOf("sylo details list")).split("\n")[0] ?? "";

  test("have no agent, assistant, bot or worker and no em dash", () => {
    const words = [TAPPABLE_ASK_MESSAGE, TAPPABLE_ASK_HINT, clauseOf(TASK_TEXT), clauseOf(BROWSER_TEXT)];
    for (const text of words) {
      expect(text).not.toBe("");
      expect(text).not.toMatch(/\b(agent|assistant|bot|worker)s?\b/iu);
      expect(text).not.toContain("—");
    }
  });

  test("the hint is the tappable way to give answers, leaves the shape to the task, and points at what Sylo holds first", () => {
    expect(TAPPABLE_ASK_HINT).toContain("Give each answer they can tap in a few words, or no --option for an answer they type.");
    expect(TAPPABLE_ASK_HINT).toContain("sylo note search");
    expect(TAPPABLE_ASK_HINT).toContain("sylo details list");
  });
});
