// A send is a message: only the import format's own header (Muse's file line) takes text out of the chat, never what a typed text says.
import { describe, expect, test } from "vitest";

import { CONTEXT_MS, classifyPaste, pasteContext, readPaste } from "./memory-paste";
import { AMBIGUOUS_PASTES, FALSE_PASTES, TRUE_PASTES } from "./memory-paste.fixtures";
import { MUSE_REPLY } from "./muse-reply.fixtures";

const NOW = 1_800_000_000_000;
const PLAIN = { now: NOW };
const WITH_CARD = { now: NOW, importCardShown: true };
const OPENED = { now: NOW, assistantOpenedAt: NOW - 60_000 };

describe("a typed message", () => {
  test.each([...TRUE_PASTES, ...FALSE_PASTES, ...AMBIGUOUS_PASTES])("$name goes to the chat, with context or without", (fixture) => {
    for (const ctx of [PLAIN, WITH_CARD, OPENED]) expect(classifyPaste(fixture.text, ctx), fixture.name).toBe("message");
  });

  test("a long message of first-person facts is a message, in any language", () => {
    const facts = [
      "I live in Lisbon and I work as a designer.",
      "My wife Mira is a nurse and my daughter Maya is seven.",
      "I take my coffee black. I play the cello on Wednesdays. I am allergic to penicillin.",
      "Vivo en Lisboa y trabajo como diseñadora. Mi hija Maya tiene siete años. Toco el violonchelo los miércoles.",
      "저는 리스본에 살고 디자이너로 일해요. 제 딸 마야는 일곱 살이에요. 수요일마다 첼로를 쳐요.",
    ].join("\n- ");
    for (const ctx of [PLAIN, WITH_CARD, OPENED]) expect(classifyPaste(`- ${facts}`, ctx)).toBe("message");
  });

  test("nothing and empty are messages", () => {
    expect(classifyPaste("", PLAIN)).toBe("message");
    expect(classifyPaste("   \n  \n", PLAIN)).toBe("message");
  });
});

describe("what the context is", () => {
  test("an AI app opened in the last thirty minutes counts, an older one does not, and neither does one from the future", () => {
    expect(pasteContext({ now: NOW, assistantOpenedAt: NOW - CONTEXT_MS })).toBe(true);
    expect(pasteContext({ now: NOW, assistantOpenedAt: NOW - CONTEXT_MS - 1 })).toBe(false);
    expect(pasteContext({ now: NOW, assistantOpenedAt: NOW + 1000 })).toBe(false);
    expect(pasteContext({ now: NOW })).toBe(false);
    expect(pasteContext({ now: NOW, importCardShown: true })).toBe(true);
  });
});

describe("a reply to Muse's own prompt", () => {
  test("is a dump of its files, brought in once the Import card or Muse's site was the person's last step, and asked about before", () => {
    expect(classifyPaste(MUSE_REPLY, WITH_CARD), JSON.stringify(readPaste(MUSE_REPLY, WITH_CARD))).toBe("import");
    expect(classifyPaste(MUSE_REPLY, OPENED)).toBe("import");
    expect(classifyPaste(MUSE_REPLY, { now: NOW, assistantOpenedAt: NOW - 2 * 60 * 60_000 })).toBe("ask");
    expect(classifyPaste(MUSE_REPLY, PLAIN)).toBe("ask");
  });

  test("needs the line Muse's prompt asks for: the same words without it are a message", () => {
    const stripped = MUSE_REPLY.replace(/^===.*===$/gm, "");
    expect(classifyPaste(stripped, WITH_CARD)).toBe("message");
  });

  test("a line that only looks a little like the mark is none", () => {
    for (const text of ["=== notes ===", "=== ~/script.sh ===", "==== ~/MEMORY.md ====", "see === ~/MEMORY.md === above"]) {
      const padded = `${text}\n${"A line about nothing much at all, which is long enough to count. ".repeat(4)}`;
      expect(readPaste(padded, WITH_CARD).files, text).toBeUndefined();
    }
  });
});
