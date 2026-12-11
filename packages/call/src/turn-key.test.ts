import { describe, expect, test } from "vitest";
import { triggerMessage } from "./lines.ts";
import { type HistoryMessage, historyMessage } from "./transcript.ts";
import { answered, EMPTY_LEDGER, rememberAnswer, TURNS_KEPT, turnKey } from "./turn-key.ts";

const user = (text: string): HistoryMessage => ({ role: "user", text });
const assistant = (text: string): HistoryMessage => ({ role: "assistant", text });
const system: HistoryMessage = { role: "system", text: "prompt" };

describe("turn keys", () => {
  test("are the same for every retry of a turn", () => {
    const history = [system, assistant("Hi, this is Sylo."), user("Hello?")];
    expect(turnKey(history)).toBe(turnKey([...history]));
    expect(turnKey(history)).toMatch(/^2-[0-9a-f]{8}$/u);
  });

  test("differ for the next turn, even with the same words", () => {
    const first = [system, assistant("Hi."), user("Hello?")];
    const second = [...first, assistant("Hi, can you hear me?"), user("Hello?")];
    expect(turnKey(first)).not.toBe(turnKey(second));
  });

  test("ignore what your Sylo said after the turn's message, and the case and punctuation of its words", () => {
    const base = [system, assistant("Hi."), user("Hello, Luigi's.")];
    expect(turnKey([...base, assistant("Mm-hm")])).toBe(turnKey(base));
    expect(turnKey([system, assistant("Hi."), user("hello luigis")])).toBe(turnKey(base));
  });

  test("name a triggered turn by its trigger", () => {
    const base = [system, assistant("Hi."), user("Can you check?"), assistant("One moment, let me check.")];
    const answer = [...base, historyMessage("developer", triggerMessage("answer"))];
    expect(turnKey(answer)).not.toBe(turnKey(base));
    expect(turnKey(answer)).toBe(turnKey([...answer]));
  });

  test("carry no words", () => {
    expect(turnKey([user("My card number is 4242")])).not.toContain("4242");
    expect(turnKey([assistant("only ours")])).toBeUndefined();
  });
});

describe("the ledger", () => {
  const answer = (text: string) => ({ text, toolCalls: [] });

  test("gives a retried turn the answer already given", () => {
    const ledger = rememberAnswer(EMPTY_LEDGER, "2-aaaa", answer("Sure."));
    expect(answered(ledger, "2-aaaa")).toEqual(answer("Sure."));
    expect(answered(ledger, "3-bbbb")).toBeUndefined();
  });

  test("keeps the last few turns and replaces a key given again", () => {
    let ledger = EMPTY_LEDGER;
    for (let index = 0; index < TURNS_KEPT + 3; index++) {
      ledger = rememberAnswer(ledger, `k${index}`, answer(`a${index}`));
    }
    expect(ledger.answers).toHaveLength(TURNS_KEPT);
    expect(answered(ledger, "k0")).toBeUndefined();
    ledger = rememberAnswer(ledger, `k${TURNS_KEPT + 2}`, answer("again"));
    expect(answered(ledger, `k${TURNS_KEPT + 2}`)).toEqual(answer("again"));
    expect(ledger.answers).toHaveLength(TURNS_KEPT);
  });
});
