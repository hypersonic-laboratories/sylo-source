// Where a look-up runs is decided by the model from one line of the conversation's prompt: no code times a chat turn, moves it on or tells it the person
// has waited. With the line that said to do every look-up in the conversation, a question read ten pages in the main thread for 55 s, the typing dots on,
// with no task and no message before the answer.
import { describe, expect, test } from "vitest";
import { BROWSER_TEXT, CONVERSATION_TEXT, TASK_TEXT } from "./prompt-text.ts";

describe("the conversation prompt, on where a look-up runs", () => {
  test("a quick look-up is answered in the conversation, and a question that needs more reading starts a task as its first command", () => {
    expect(CONVERSATION_TEXT).toContain("Answer here what you know or one quick look-up settles: one search and a page at most");
    expect(CONVERSATION_TEXT).toContain(
      "What needs more (what studies or reviews say, a comparison) is not read up on here: your first command is sylo task start.",
    );
  });

  test("no line tells the conversation to do every look-up itself", () => {
    expect(CONVERSATION_TEXT).not.toContain("Do the work here: look up, read, compare");
  });

  test("a task is not told to hand its reading on: the line is the conversation's alone", () => {
    for (const text of [TASK_TEXT, BROWSER_TEXT]) {
      expect(text).not.toContain("your first command is sylo task start");
    }
  });
});
