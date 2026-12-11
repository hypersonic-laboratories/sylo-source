import { describe, expect, test } from "vitest";
import { ASKS_PER_CALL, answerAsk, asksLeft, askWaitMs, closeAsks, expireAsks, NO_ASKS, nextAskDeadline, openAsk, startAsk } from "./asks.ts";

const MINUTE = 60_000;
const ask = (now = 1000) => ({ question: "Which day?", options: ["Friday", "Saturday"], now, waitMs: 2 * MINUTE });

function opened(now = 1000) {
  const result = startAsk(NO_ASKS, ask(now));
  if (!result.ok) {
    throw new Error(result.refusal);
  }
  return result;
}

describe("the ask wait", () => {
  test("is the person's setting in whole minutes from 1 to 5, else 2", () => {
    expect(askWaitMs(1)).toBe(MINUTE);
    expect(askWaitMs(5)).toBe(5 * MINUTE);
    for (const bad of [undefined, 0, 6, 2.5, Number.NaN, -1]) {
      expect(askWaitMs(bad)).toBe(2 * MINUTE);
    }
  });
});

describe("asks", () => {
  test("open with the wait from now", () => {
    const { state, ask: first } = opened();
    expect(first).toEqual({ id: 1, question: "Which day?", options: ["Friday", "Saturday"], openedAt: 1000, until: 1000 + 2 * MINUTE, status: "open" });
    expect(openAsk(state)).toEqual(first);
    expect(nextAskDeadline(state)).toBe(first.until);
    expect(asksLeft(state)).toBe(ASKS_PER_CALL - 1);
  });

  test("are one at a time", () => {
    expect(startAsk(opened().state, ask())).toEqual({ ok: false, refusal: "open" });
  });

  test("are at most three a call", () => {
    let state = NO_ASKS;
    for (let index = 0; index < ASKS_PER_CALL; index++) {
      const result = startAsk(state, ask());
      if (!result.ok) {
        throw new Error(result.refusal);
      }
      state = answerAsk(result.state, result.ask.id, "Friday", 2000).state;
    }
    expect(asksLeft(state)).toBe(0);
    expect(startAsk(state, ask())).toEqual({ ok: false, refusal: "limit" });
  });

  test("take an answer in time into the call", () => {
    const { state, ask: first } = opened();
    const result = answerAsk(state, first.id, "Friday", first.until - 1);
    expect(result.outcome).toBe("into_call");
    expect(result.state.asks[0]).toMatchObject({ status: "answered", answer: "Friday" });
    expect(openAsk(result.state)).toBeUndefined();
  });

  test("time out at the wait, once, so the call says the follow-up line", () => {
    const { state, ask: first } = opened();
    expect(expireAsks(state, first.until - 1)).toEqual({ state });
    const expired = expireAsks(state, first.until);
    expect(expired.expired).toMatchObject({ id: 1, status: "timed_out" });
    expect(expireAsks(expired.state, first.until + MINUTE).expired).toBeUndefined();
  });

  test("send a late answer to the chat only", () => {
    const { state, ask: first } = opened();
    const timedOut = expireAsks(state, first.until).state;
    const late = answerAsk(timedOut, first.id, "Saturday", first.until + MINUTE);
    expect(late.outcome).toBe("chat_only");
    expect(late.state.asks[0]).toMatchObject({ status: "timed_out", answer: "Saturday", late: true });
    // An answer that arrives after the wait but before the alarm ran is late too.
    expect(answerAsk(state, first.id, "Sat", first.until).outcome).toBe("chat_only");
  });

  test("ignore a second answer and an unknown ask", () => {
    const { state, ask: first } = opened();
    const once = answerAsk(state, first.id, "Friday", 2000).state;
    expect(answerAsk(once, first.id, "Saturday", 3000)).toEqual({ state: once, outcome: "ignored" });
    expect(answerAsk(once, 9, "x", 3000).outcome).toBe("ignored");
  });

  test("close the open ask when the call ends", () => {
    const { state } = opened();
    const closed = closeAsks(state);
    expect(openAsk(closed)).toBeUndefined();
    expect(answerAsk(closed, 1, "Friday", 2000).outcome).toBe("chat_only");
    expect(closeAsks(NO_ASKS)).toBe(NO_ASKS);
  });
});
