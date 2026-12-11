import type { HeldCall } from "@sylo/protocol/client/call-held";
import { describe, expect, test } from "vitest";

import { askFoldKey, askFoldOf, askRowId, foldOfKey, sameWords, withAsked } from "./ask-fold";
import { sampleAt } from "./sample";

const NOW = Date.UTC(2026, 9, 21, 15, 0, 0);
const asking = sampleAt("asking", NOW);
const ask = asking.call.ask!;
const calls: Record<string, HeldCall> = { [asking.call.callId]: asking };
const choice = (id: string, answer?: unknown) => ({ request: { kind: "choice", id }, ...(answer === undefined ? {} : { answer }) });

describe("a call's ask in the chat", () => {
  test("the row carrying the ask's choice card draws the block in its place, and its words too when they are the question", () => {
    expect(askFoldOf({ text: ask.question, requests: [choice(ask.cardId)] }, calls)).toEqual({
      callId: asking.call.callId,
      block: true,
      hideText: true,
      hideCard: ask.cardId,
    });
    // other words on that row stay: they aren't the question again
    expect(askFoldOf({ text: "Quick one while they hold.", requests: [choice(ask.cardId)] }, calls)).toMatchObject({ block: true, hideText: false });
  });

  test("the same question again on a row of its own isn't drawn; other rows are left alone", () => {
    expect(askFoldOf({ text: `  ${ask.question.replace(/\?$/, "")}  ` }, calls)).toEqual({
      callId: asking.call.callId,
      block: false,
      hideText: true,
      hideCard: null,
    });
    expect(askFoldOf({ text: "Booked it." }, calls)).toBeNull();
    expect(askFoldOf({ text: ask.question, requests: [choice("another-card")] }, calls)).toBeNull();
    expect(askFoldOf({ text: "", phoneCall: { callId: asking.call.callId } }, calls)).toBeNull();
  });

  test("once the ask is over the block goes, the question shows as your Sylo's message, and its card stays folded away", () => {
    const asked = withAsked({}, [asking]);
    expect(asked).toEqual({ [ask.cardId]: asking.call.callId });
    expect(withAsked(asked, [asking])).toBe(asked);
    const answered = { text: ask.question, requests: [choice(ask.cardId, { outcome: "done" })] };
    expect(askFoldOf(answered, calls, asked)).toEqual({ callId: asking.call.callId, block: false, hideText: false, hideCard: ask.cardId });
    const live = sampleAt("live", NOW);
    expect(askFoldOf({ text: ask.question, requests: [choice(ask.cardId)] }, { [live.call.callId]: live }, asked)).toMatchObject({
      block: false,
      hideText: false,
    });
    // a card never seen as a call's ask is any choice card
    expect(askFoldOf({ text: "Pick one", requests: [choice("other")] }, { [live.call.callId]: live }, asked)).toBeNull();
  });

  test("the fold travels as one stable string, and the call's card finds the row to scroll to", () => {
    const row = { text: ask.question, requests: [choice(ask.cardId)] };
    expect(askFoldKey(row, calls)).toBe(askFoldKey(row, calls));
    expect(foldOfKey(askFoldKey(row, calls))).toEqual(askFoldOf(row, calls));
    expect(foldOfKey("")).toBeNull();
    const rows = [
      { id: "u1", kind: "user", text: "Call BlueWave" },
      { id: "r1", kind: "assistant", ...row },
    ];
    expect(askRowId(rows, calls, asking.call.callId)).toBe("r1");
    expect(askRowId(rows.slice(0, 1), calls, asking.call.callId)).toBeNull();
    expect(sameWords("Which works?", "which works")).toBe(true);
    expect(sameWords("", "")).toBe(false);
  });
});
