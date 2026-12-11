import { describe, expect, test } from "vitest";
import { FAILURE_LINE, FILLER_LINE, RETRY_LINE } from "./lines.ts";
import { FILLER_MS, nextDeadline, type PaceAction, type PaceEvent, type PaceState, SILENCE_MS, startPace, stepPace } from "./pace.ts";

/** Runs events from a fresh turn at 0 and returns the final state and every action, in order. */
function run(events: readonly PaceEvent[]): { state: PaceState; actions: PaceAction[] } {
  let state = startPace(0);
  const actions: PaceAction[] = [];
  for (const event of events) {
    const step = stepPace(state, event);
    state = step.state;
    actions.push(...step.actions);
  }
  return { state, actions };
}

describe("a turn's pace", () => {
  test("says nothing extra when the model answers quickly", () => {
    const { state, actions } = run([
      { type: "token", at: 400 },
      { type: "tick", at: FILLER_MS + 10 },
      { type: "end", at: 900 },
    ]);
    expect(actions).toEqual([{ type: "finish" }]);
    expect(state.phase).toBe("done");
  });

  test("says the filler once when the first word is late, then the model's words follow", () => {
    expect(nextDeadline(startPace(0))).toBe(FILLER_MS);
    const { state, actions } = run([
      { type: "tick", at: FILLER_MS - 1 },
      { type: "tick", at: FILLER_MS },
      { type: "tick", at: FILLER_MS + 100 },
      { type: "token", at: 2000 },
      { type: "end", at: 2500 },
    ]);
    expect(actions).toEqual([{ type: "say", text: FILLER_LINE }, { type: "finish" }]);
    expect(state.fillerSaid).toBe(true);
  });

  test("retries once while the retry line is said, when the model is silent or fails", () => {
    const silent = run([
      { type: "tick", at: FILLER_MS },
      { type: "tick", at: SILENCE_MS },
    ]);
    expect(silent.actions).toEqual([{ type: "say", text: FILLER_LINE }, { type: "say", text: RETRY_LINE }, { type: "retry" }]);
    expect(silent.state).toMatchObject({ phase: "waiting", attempt: 2, attemptAt: SILENCE_MS });
    expect(nextDeadline(silent.state)).toBe(2 * SILENCE_MS);

    const failed = run([{ type: "error", at: 300 }]);
    expect(failed.actions).toEqual([{ type: "say", text: RETRY_LINE }, { type: "retry" }]);
    // The retry gets its own filler-free wait.
    expect(nextDeadline(failed.state)).toBe(300 + SILENCE_MS);
  });

  test("apologises and hangs up when the retry fails too", () => {
    const { state, actions } = run([
      { type: "error", at: 300 },
      { type: "error", at: 900 },
    ]);
    expect(actions.slice(-2)).toEqual([{ type: "say", text: FAILURE_LINE }, { type: "hangup" }]);
    expect(state.phase).toBe("failed");
    expect(nextDeadline(state)).toBeUndefined();
    const silent = run([
      { type: "error", at: 0 },
      { type: "tick", at: SILENCE_MS },
    ]);
    expect(silent.actions.slice(-1)).toEqual([{ type: "hangup" }]);
  });

  test("ends the turn with what was said when the model fails or stalls mid-answer", () => {
    expect(
      run([
        { type: "token", at: 100 },
        { type: "error", at: 200 },
      ]).actions,
    ).toEqual([{ type: "finish" }]);
    const stalled = run([
      { type: "token", at: 100 },
      { type: "tick", at: 100 + SILENCE_MS - 1 },
      { type: "tick", at: 100 + SILENCE_MS },
    ]);
    expect(stalled.actions).toEqual([{ type: "finish" }]);
  });

  test("ignores everything once the turn is over", () => {
    const over = run([{ type: "end", at: 10 }]).state;
    expect(stepPace(over, { type: "error", at: 20 })).toEqual({ state: over, actions: [] });
    expect(stepPace(over, { type: "tick", at: 99_999 })).toEqual({ state: over, actions: [] });
  });

  test("takes an answer with no words as whole", () => {
    expect(run([{ type: "end", at: 500 }]).actions).toEqual([{ type: "finish" }]);
  });
});
