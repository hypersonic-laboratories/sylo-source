import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { placeSample, SAMPLE_CALL_ID } from "./sample";
import { useCall } from "./store";

// the sample plays only in a dev build; the tests run as one
const dev = globalThis as { __DEV__?: boolean };
beforeAll(() => {
  dev.__DEV__ = true;
});
afterAll(() => {
  dev.__DEV__ = undefined;
});

describe("the sample call's driver", () => {
  test("takes an answer only for the question it holds: another question number is not an answer to it", () => {
    placeSample("asking");
    const held = useCall.getState().calls[SAMPLE_CALL_ID];
    expect(held?.call.state).toBe("asking");
    const ask = held?.call.ask?.id;
    expect(ask).toBe(1);
    // question 2 (not asked) and question 0 (closed): refused, and the call is still asking
    expect(useCall.getState().answer(SAMPLE_CALL_ID, { ask: 2, words: "Thursday" })).toBe(false);
    expect(useCall.getState().answer(SAMPLE_CALL_ID, { ask: 0, reply: "Friday 2 PM" })).toBe(false);
    expect(useCall.getState().calls[SAMPLE_CALL_ID]?.call.state).toBe("asking");
    // the right one is taken
    expect(useCall.getState().answer(SAMPLE_CALL_ID, { ask: 1, words: "Thursday" })).toBe(true);
    expect(useCall.getState().calls[SAMPLE_CALL_ID]?.call.state).not.toBe("asking");
    // and once the question is gone there is nothing to answer
    expect(useCall.getState().answer(SAMPLE_CALL_ID, { ask: 1, words: "Thursday" })).toBe(false);
  });
});
