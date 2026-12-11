import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { forgottenValues, TAKEN_OUT, withoutForgotten } from "./forgotten.ts";
import type { Committed } from "./store.ts";

const chat = (...said: [from: "person" | "sylo", text: string][]): Committed[] =>
  said.map(([from, text], at) =>
    from === "person"
      ? ({ from, text, clientMessageId: `c${at}`, seq: at + 1, at: at * 10 } as Committed)
      : ({ from, text, messageId: `m${at}`, seq: at + 1, at: at * 10 } as Committed),
  );

describe("forgottenValues", () => {
  it("a number they asked to take out is forgotten (the local bench, 2026-11-23); its year is not", () => {
    const messages = chat(
      ["person", "save my passport number C83920174, it expires 2030"],
      ["sylo", "That one I can't hold: a passport number goes in Wallet."],
      ["person", "on second thought, take my passport number out of what you keep"],
      ["person", "what's my passport number?"],
    );
    expect(forgottenValues(messages)).toEqual(["C83920174"]);
  });

  it("a bare 'forget that' means the message just before it, and a phone in two groups is both", () => {
    const messages = chat(["person", "my locker code is 4471 and the gym's number is 07700 900456"], ["person", "actually forget that"]);
    expect(forgottenValues(messages).sort()).toEqual(["07700", "4471", "900456"]);
  });

  it("forgets nothing for 'don't forget', a value given again after the ask, or a message about something else", () => {
    expect(forgottenValues(chat(["person", "my PIN is 48213"], ["person", "don't forget my PIN"]))).toEqual([]);
    expect(forgottenValues(chat(["person", "my PIN is 48213"], ["person", "forget my PIN"], ["person", "no wait, keep it: my PIN is 48213"]))).toEqual([]);
    expect(forgottenValues(chat(["person", "my locker is 55821"], ["person", "forget my passport number"]))).toEqual([]);
  });
});

describe("withoutForgotten", () => {
  it("blanks the value in their words, in your Sylo's and in a command replayed, and leaves the rest", () => {
    const history: Message[] = [
      { role: "user", content: "save my passport number C83920174", timestamp: 1 },
      {
        role: "assistant",
        content: [{ type: "text", text: "Noted C83920174." }],
        api: "transcript",
        provider: "transcript",
        model: "transcript",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "stop",
        timestamp: 2,
      },
    ];
    const out = JSON.stringify(withoutForgotten(history, ["C83920174"]));
    expect(out).not.toContain("C83920174");
    expect(out).toContain(TAKEN_OUT);
    expect(out).toContain("save my passport number");
    expect(withoutForgotten(history, [])).toEqual(history);
  });
});
