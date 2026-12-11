// What the model is told a task's brief holds: the person's ask in their own language, and nothing a failed attempt concluded. Without these words a retry's
// brief copied the earlier run's "can't" as a fact and was written in the language of the page that run read.
import { describe, expect, test } from "vitest";
import { CONVERSATION_TEXT } from "./prompt-text.ts";

describe("the brief a task is started with", () => {
  test("the conversation tells the model how to write it", () => {
    const text = CONVERSATION_TEXT;
    expect(text).toContain("<their ask in their language, standing alone");
    expect(text).toContain("what an earlier attempt could not do");
  });
});
