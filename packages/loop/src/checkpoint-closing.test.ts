// A run's closing line is decided once, as its end is kept (`closingOf`), and read back with that end: a restart says the line the end owes, under the
// same id, and an older or newer build's cause it does not know drops the line, never the end.
import { expect, test } from "vitest";
import type { AgentRunResult } from "./agent-run.ts";
import { decodeCheckpoint, decodeRunCheckpoint, encodeCheckpoint, encodeRunCheckpoint, notices, type RunEnd } from "./checkpoint.ts";

const result: AgentRunResult = {
  outcome: "stopped",
  steps: 1,
  toolCalls: 0,
  messages: 0,
  answered: false,
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
};

const readBack = (end: RunEnd): RunEnd | undefined =>
  decodeRunCheckpoint(encodeRunCheckpoint({ runId: "run1", brief: "Find it.", startedAt: 0, stalls: 0, end }))?.end;

test("a restored end keeps the closing line it owes, cause and id", () => {
  expect(readBack({ result, closing: { cause: "person", id: "end-run1" } })?.closing).toEqual({ cause: "person", id: "end-run1" });
  expect(readBack({ result, closing: { cause: "browser_gone", id: "end-run1" } })?.closing).toEqual({ cause: "browser_gone", id: "end-run1" });
});

test("a restored end with a cause this build does not know keeps the end and drops only the line", () => {
  const read = readBack({ result, closing: { cause: "later_cause", id: "end-run1" } } as unknown as RunEnd);
  expect(read?.result.outcome).toBe("stopped");
  expect(read?.closing).toBeUndefined();
});

test("the cap-after-acting notices are kept with a turn's end and a run's end, and an older checkpoint decodes as it did", () => {
  expect(notices).toContain("day_limit_partway");
  expect(notices).toContain("sparks_out_partway");
  for (const notice of ["day_limit_partway", "sparks_out_partway"] as const) {
    expect(readBack({ result, notice, noticeId: "n1" })?.notice).toBe(notice);
    const turn = { turnId: "turn-1", startedAt: 0, historyTo: 0, input: [1], stalls: 0, end: { result, taken: 1, notice, noticeId: "n1" } };
    expect(decodeCheckpoint(encodeCheckpoint(turn))?.end?.notice).toBe(notice);
  }
  expect(readBack({ result, notice: "day_limit", noticeId: "n1" })?.notice).toBe("day_limit");
});
