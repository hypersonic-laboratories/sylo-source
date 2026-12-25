// A clear ask is carried out whole in lab (staging): the look-up and the job are one item, a coding-session ask has a first line, and no wrap-up offers what was already asked.
// The default mode's intake instruction and prompt are what they were.
import { describe, expect, it } from "vitest";
import { INTAKE_INSTRUCTION, INTAKE_WHOLE_ASK_LINE } from "./intake.ts";
import { WRAP_UP_NOTE } from "./prompt.ts";
import { CONVERSATION_TEXT } from "./prompt-text.ts";

describe("lab carries out a whole ask", () => {
  it("only lab's intake instruction says a look-up and its job are one item, with a first line for a coding-session ask", () => {
    expect(INTAKE_INSTRUCTION).toContain(INTAKE_WHOLE_ASK_LINE);
    expect(INTAKE_WHOLE_ASK_LINE).toContain('never "know" alone');
    expect(INTAKE_WHOLE_ASK_LINE).toContain('its "ack" saying what starts');
  });

  it("lab's conversation starts a coding session when asked, with the job in its words, and never ends on an offer", () => {
    const text = CONVERSATION_TEXT;
    expect(text).toContain("When they ask for a session, Code or Claude Code, start it");
    expect(text).toContain("Other work in a project, and code questions, are a task as above");
    expect(text).toContain('--text "<the whole ask, any send too>"');
    expect(text).toContain('Never end on "say the word"');
  });

  it("lab's wrap-up never offers what the person already asked", () => {
    const note = WRAP_UP_NOTE;
    expect(note).toContain("never offer to do it or ask them to say the word");
    expect(note).not.toContain("what you'd do next");
  });
});
