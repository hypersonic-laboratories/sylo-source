// A run's one line of what it found is kept whole (client protocol 1.147, rule 634), so the end a checkpoint keeps reads back with one as long as the
// protocol allows, and not with a line the protocol would not carry.
import { MAX_RUN_SUMMARY } from "@sylo/protocol/client/journal";
import { expect, test } from "vitest";
import type { AgentRunResult } from "./agent-run.ts";
import { decodeRunCheckpoint, encodeRunCheckpoint, type RunEnd } from "./checkpoint.ts";

const result: AgentRunResult = {
  outcome: "done",
  steps: 1,
  toolCalls: 0,
  messages: 1,
  answered: true,
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
};

const readBack = (summary: string): string | undefined => {
  const end: RunEnd = { result, summary };
  const read = decodeRunCheckpoint(encodeRunCheckpoint({ runId: "run1", brief: "Find it.", startedAt: 0, stalls: 0, end }));
  return read?.end?.summary;
};

test("a restored end keeps a summary past 160 characters, up to the protocol's bound, and refuses one over it", () => {
  const long = "I put together a plan for the lease renewal and the repairs. ".repeat(5).trim();
  expect(long.length).toBeGreaterThan(160);
  expect(readBack(long)).toBe(long);
  expect(readBack("s".repeat(MAX_RUN_SUMMARY))).toBe("s".repeat(MAX_RUN_SUMMARY));
  expect(readBack("s".repeat(MAX_RUN_SUMMARY + 1))).toBeUndefined();
});
