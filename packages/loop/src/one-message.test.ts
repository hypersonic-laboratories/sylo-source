// A message is one bubble and two messages are two (the client never joins them), so a long ask may be opened by a short line before its first command and
// its later words are the next message, a bubble of its own. The prompts that are read in a chat turn ask for that
// line (the model writes it: no canned text), never as a result, and say the words after the commands are the next message. #2154 had removed the line
// and long asks went silent until the whole reply was written: first words p50 3.5 s became ~38 s.
import { syloCommandLine } from "@sylo/cli/catalog";
import { describe, expect, test } from "vitest";
import { systemPrompt } from "./prompt.ts";
import { CONVERSATION_TEXT } from "./prompt-text.ts";

const NOW = Date.UTC(2026, 9, 6, 23, 30);
const INDEX = syloCommandLine({ testActions: true }).index();

/** The line that asks for the opener, and that its later words are the next message. */
const OPENER = "your first command's reply opens with a short line, never a result, even for a quick lookup";
const CONTINUES = "what follows the commands is the next message";
const NEVER_A_RESULT = "never a result";

/** What #2154 said instead, which must not come back: it kept the opener out. */
const SAYS_NO_OPENER = [/a message of its own/i, /write none before one/i, /Write your reply once, whole/i];

const CONVERSATIONS = [["conversation", CONVERSATION_TEXT]] as const;

describe("the conversation prompts", () => {
  test.for(CONVERSATIONS)("%s: open a reply that needs commands with a short line, never a result, and the later words are the next message", ([, text]) => {
    const first = text.split("\n")[0] ?? "";
    expect(first).toContain(OPENER);
    expect(first).toContain(NEVER_A_RESULT);
    expect(first).toContain(CONTINUES);
    // A lead line written alone, with no command beside it, was the turn's whole reply: the person read "Let me check that for you." and nothing after.
    expect(first).toContain("(a commandless reply ends your turn)");
  });

  test.for(CONVERSATIONS)("%s: never tell the model to write nothing before a command", ([, text]) => {
    for (const says of SAYS_NO_OPENER) {
      expect(text).not.toMatch(says);
    }
  });

  test("the assembled prompt of a chat turn holds the line", () => {
    const prompt = systemPrompt({ index: INDEX, now: NOW });
    expect(prompt).toContain(OPENER);
    expect(prompt).toContain(CONTINUES);
    expect(prompt).toContain("Starting a task, say briefly what it does");
    expect(prompt).toContain("a guide or note search");
    for (const says of SAYS_NO_OPENER) {
      expect(prompt).not.toMatch(says);
    }
  });
});
