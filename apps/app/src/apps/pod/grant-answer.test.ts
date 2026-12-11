import { describe, expect, it, vi } from "vitest";

import { type GrantAnswerState, grantAnswer } from "./grant-answer";

const listed = (app: string, version: number) => [{ app, version, capabilities: ["net"] }];

function make(timeoutMs = 1000) {
  const states: GrantAnswerState[] = [];
  return { states, answer: grantAnswer((state) => states.push(state), timeoutMs) };
}

describe("the grant sheet's wait for the pod's answer", () => {
  it("is done, with no failure, on the frame that lists the app at the version sent", () => {
    const { answer, states } = make();
    answer.begin(2, () => true);
    answer.heard("usage", listed("usage", 2));
    expect(states).toEqual([
      { saving: true, failed: false },
      { saving: false, failed: false },
    ]);
  });

  it("says it could not save on a frame that lists the app at another version, or not at all, and the next Allow tries again", () => {
    const { answer, states } = make();
    answer.begin(2, () => true);
    answer.heard("usage", listed("usage", 1));
    answer.begin(2, () => true);
    answer.heard("usage", []);
    expect(states.filter((each) => each.failed)).toHaveLength(2);
    answer.begin(2, () => true);
    expect(states.at(-1)).toEqual({ saving: true, failed: false });
  });

  it("fails at once when the grant did not leave the device, and after the wait when nothing answers", () => {
    vi.useFakeTimers();
    const { answer, states } = make(1000);
    answer.begin(1, () => false);
    expect(states.at(-1)).toEqual({ saving: false, failed: true });
    answer.begin(1, () => true);
    vi.advanceTimersByTime(1000);
    expect(states.at(-1)).toEqual({ saving: false, failed: true });
    vi.useRealTimers();
  });

  it("ignores a frame when nothing was asked", () => {
    const { answer, states } = make();
    answer.heard("usage", []);
    expect(states).toEqual([]);
  });
});
