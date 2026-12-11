import { describe, expect, test } from "vitest";
import { type GreetingMarker, keptGreeting, MAX_GREETING_TURNS } from "./greeting.ts";
import { greetingNote, roughly } from "./prompt.ts";
import type { KeptValues } from "./reaction-turns.ts";

function kept(): KeptValues & { readonly values: Map<string, unknown> } {
  const values = new Map<string, unknown>();
  return { values, get: (key) => values.get(key), put: (key, value) => values.set(key, value) };
}

const EMPTY = { conversationEmpty: true, historyOwn: true, hasModel: true } as const;

/** A marker for a person no device has asked a greeting for yet. */
function offered(): GreetingMarker {
  return keptGreeting(kept());
}

describe("whom a greeting is for", () => {
  test("a person whose conversation never held a message, asked for the first time: no marker was needed before the ask", () => {
    const marker = offered();
    expect(marker.mark()).toBeUndefined();
    expect(marker.ask(EMPTY)).toEqual({ outcome: "started" });
    expect(marker.mark()).toEqual({ state: "asked", turns: 0 });
  });

  test("never a conversation that has begun, which settles it for good", () => {
    const marker = offered();
    expect(marker.ask({ ...EMPTY, conversationEmpty: false })).toEqual({ outcome: "refused", code: "not_new" });
    expect(marker.mark()?.state).toBe("settled");
    expect(marker.ask(EMPTY)).toEqual({ outcome: "refused", code: "greeted" });
  });

  test("a lost storage whose history isn't read back yet is asked again later: nothing is settled or counted", () => {
    const marker = offered();
    expect(marker.ask({ ...EMPTY, historyOwn: false })).toEqual({ outcome: "refused", code: "unavailable" });
    expect(marker.mark()).toBeUndefined();
    expect(marker.ask(EMPTY)).toEqual({ outcome: "started" });
  });

  test("a value this version doesn't write greets no one", () => {
    const values = kept();
    values.put("greeting", { state: "offered" });
    expect(keptGreeting(values).ask(EMPTY)).toEqual({ outcome: "refused", code: "greeted" });
    values.put("greeting", ["offered", -1]);
    expect(keptGreeting(values).ask(EMPTY)).toEqual({ outcome: "refused", code: "greeted" });
  });
});

describe("asking", () => {
  test("the first ask starts it, and every ask after says it is under way until it ends", () => {
    const marker = offered();
    expect(marker.ask(EMPTY)).toEqual({ outcome: "started" });
    expect(marker.asked()).toBe(true);
    expect(marker.ask(EMPTY)).toEqual({ outcome: "refused", code: "under_way" });
    marker.begin();
    expect(marker.asked()).toBe(false);
    expect(marker.ask(EMPTY)).toEqual({ outcome: "refused", code: "under_way" });
  });

  test("without a model nothing starts and nothing is counted: a later ask with one starts it", () => {
    const marker = offered();
    expect(marker.ask({ ...EMPTY, hasModel: false })).toEqual({ outcome: "refused", code: "unavailable" });
    expect(marker.mark()).toBeUndefined();
    expect(marker.ask(EMPTY)).toEqual({ outcome: "started" });
  });

  test("is the same for every device: two markers over one storage answer one ask each", () => {
    const values = kept();
    const answers = [keptGreeting(values).ask(EMPTY), keptGreeting(values).ask(EMPTY)];
    expect(answers).toEqual([{ outcome: "started" }, { outcome: "refused", code: "under_way" }]);
  });
});

describe("how it ends", () => {
  test.each(["written", "gave_way", "stopped"] as const)("%s settles it", (end) => {
    const marker = offered();
    marker.ask(EMPTY);
    marker.begin();
    marker.ended(end);
    expect(marker.mark()).toEqual({ state: "settled", turns: 0 });
    expect(marker.ask(EMPTY)).toEqual({ outcome: "refused", code: "greeted" });
  });

  test("one that wrote nothing leaves one more to a later ask, and never starts one by itself", () => {
    const marker = offered();
    marker.ask(EMPTY);
    marker.begin();
    marker.ended("silent");
    expect(marker.mark()).toEqual({ state: "offered", turns: 1 });
    expect(marker.asked()).toBe(false);
    expect(marker.ask(EMPTY)).toEqual({ outcome: "started" });
    marker.begin();
    marker.ended("silent");
    expect(marker.mark()).toEqual({ state: "settled", turns: MAX_GREETING_TURNS });
    expect(marker.ask(EMPTY)).toEqual({ outcome: "refused", code: "greeted" });
  });

  test("dropped when the conversation began before it could start: settled", () => {
    const marker = offered();
    marker.ask(EMPTY);
    marker.dropped();
    expect(marker.mark()?.state).toBe("settled");
  });

  test("a turn that ended after a restart, asked but never begun, still counts", () => {
    const marker = offered();
    marker.ask(EMPTY);
    marker.ended("silent");
    expect(marker.mark()).toEqual({ state: "offered", turns: 1 });
  });
});

describe("the instruction", () => {
  test("rounds a count past a dozen, so the greeting says roughly how many", () => {
    expect([0, 1, 12, 13, 41, 95, 140, 1234, 2000].map(roughly)).toEqual([
      "0",
      "1",
      "12",
      "about 10",
      "about 40",
      "about 100",
      "about 150",
      "about 1200",
      "about 2000",
    ]);
  });

  test("with nothing connected and nothing imported, says so and claims neither", () => {
    const note = greetingNote({ accounts: 0, notes: 0, imported: 0 });
    expect(note).toContain("No account of theirs is connected yet.");
    expect(note).toContain("You keep no notes about them yet: they imported none.");
    expect(note).not.toMatch(/connected their|brought in|inbox/);
  });

  test("an email connected and an import of 41 notes, said as they are", () => {
    const note = greetingNote({ accounts: 1, notes: 43, imported: 41 });
    expect(note).toContain("They connected their email account, so you can help with their inbox.");
    expect(note).toContain("They brought in about 40 notes from another app");
    expect(note).not.toContain("No account");
  });

  test("several accounts, one imported note, and notes kept without an import", () => {
    expect(greetingNote({ accounts: 3, notes: 1, imported: 1 })).toContain("They connected 3 email accounts");
    expect(greetingNote({ accounts: 3, notes: 1, imported: 1 })).toContain("They brought in 1 note from another app");
    expect(greetingNote({ accounts: 0, notes: 2, imported: 0 })).toContain("You keep 2 notes about them, and they imported none.");
  });

  test("is a fixed instruction: the greeting's words are the model's, and nothing of the person is in it", () => {
    const note = greetingNote({ accounts: 0, notes: 0, imported: 0 });
    expect(note).toMatch(/^\(They just opened your conversation/);
    expect(note).toContain("Greet them by name if you know it, never a guessed one, and say your name");
    expect(note).toContain("two to four short sentences");
    expect(note).toContain("Claim no other connection or memory.");
    expect(note.endsWith(")")).toBe(true);
  });
});
