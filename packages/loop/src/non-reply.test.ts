import { describe, expect, test } from "vitest";
import { mayEchoToNothing, saysNothing, withoutInstructionEcho } from "./non-reply.ts";

describe("a reply that says nothing", () => {
  test.for(["", " ", "\n\t "])("%j is empty: it says nothing", (text) => {
    expect(saysNothing(text)).toBe(true);
  });

  test.for([
    "Nothing.",
    "nothing",
    "None",
    "No reply",
    "N/A",
    "Silence.",
    "Nothing to add.",
    "Understood, nothing to add there.",
    "SILENT",
    "NO_REPLY",
    "(no reply)",
    "[silent]",
    ".",
    "\u{1F44D}",
    "\u2026",
    "{no reply}",
  ])("%j is the model's reply, delivered as written: no word list reads it", (text) => {
    expect(saysNothing(text)).toBe(false);
  });
});

describe("withoutInstructionEcho", () => {
  test("V3: in a turn where code confirmed, a bare acknowledgement and a standing promise are cut; other sentences stay", () => {
    expect(withoutInstructionEcho("Got it.", true)).toBe("");
    expect(withoutInstructionEcho("Noted. Okay, will do.", true)).toBe("");
    expect(withoutInstructionEcho("391. And from now on I'll keep it to two sentences.", true)).toBe("391.");
    expect(withoutInstructionEcho("Got it, aisle seats from now on. I'll look for flights to Rome.", true)).toBe("I'll look for flights to Rome.");
    expect(withoutInstructionEcho("I'll look for flights to Rome.", true)).toBe("I'll look for flights to Rome.");
  });
  test("nothing is cut for a turn where code confirmed nothing", () => {
    expect(withoutInstructionEcho("Got it, aisle seats from now on.", false)).toBe("Got it, aisle seats from now on.");
    expect(withoutInstructionEcho("Got it.", false)).toBe("Got it.");
  });
  test("a message being written may yet be cut to nothing until it has finished a sentence the cut keeps", () => {
    expect(mayEchoToNothing("Got it, aisle seats from now", true)).toBe(true);
    expect(mayEchoToNothing("Got it, aisle seats from now on.", true)).toBe(true);
    expect(mayEchoToNothing("Got it. Noted. ", true)).toBe(true);
    expect(mayEchoToNothing("391", true)).toBe(true);
    expect(mayEchoToNothing("391. ", true)).toBe(false);
    expect(mayEchoToNothing("Got it.\nI'll look for flights to Rome.\n", true)).toBe(false);
    expect(mayEchoToNothing("Got it. ", "claims")).toBe(false);
    expect(mayEchoToNothing("I've made that my standing rule. ", "claims")).toBe(true);
    expect(mayEchoToNothing("Got it.", false)).toBe(false);
  });

  test("a full stop, question or exclamation mark of Chinese and Japanese ends a sentence, with no space after it", () => {
    const cases: readonly (readonly [string, boolean])[] = [
      // biome-ignore lint/security/noSecrets: Chinese or Japanese words, not a secret.
      ["今天北京晴。", false],
      // biome-ignore lint/security/noSecrets: Chinese or Japanese words, not a secret.
      ["Noted. 明天有雨吗？", false],
      // biome-ignore lint/security/noSecrets: Chinese or Japanese words, not a secret.
      ["Got it. 明日は晴れです！", false],
      // biome-ignore lint/security/noSecrets: Chinese or Japanese words, not a secret.
      ["Got it. 今天北京晴", true],
    ];
    for (const [text, held] of cases) {
      expect(mayEchoToNothing(text, true), text).toBe(held);
    }
  });
  test("W7: with no receipt (a writer turn that kept nothing) only a claim of a kept or dropped instruction is cut", () => {
    expect(withoutInstructionEcho("Got it.", "claims")).toBe("Got it.");
    expect(withoutInstructionEcho("Got it, I'll book aisle from now on.", "claims")).toBe("");
    expect(withoutInstructionEcho("I've made that my standing rule.", "claims")).toBe("");
    expect(withoutInstructionEcho("I've dropped that. Rome is lovely.", "claims")).toBe("Rome is lovely.");
    expect(withoutInstructionEcho("I'll look for flights to Rome.", "claims")).toBe("I'll look for flights to Rome.");
  });
});
