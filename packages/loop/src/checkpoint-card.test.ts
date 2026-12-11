import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, test } from "vitest";
import type { LedgerEntry, RunState } from "./agent-run.ts";
import { decodeCheckpoint, encodeCheckpoint } from "./checkpoint.ts";

const person: Message = { role: "user", content: "Remind me every morning.", timestamp: 1 };

function stored(ledger: Readonly<Record<string, LedgerEntry>>): RunState | undefined {
  const run: RunState = {
    messages: [person],
    taken: [1],
    phase: "main",
    steps: 1,
    toolCalls: 1,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
    answered: false,
    stopped: false,
    failed: false,
    committed: 0,
    partial: [],
    ledger,
    manuals: [],
  };
  return decodeCheckpoint(encodeCheckpoint({ turnId: "turn-1", startedAt: 0, historyTo: 0, input: [1], stalls: 0, run }))?.run;
}

describe("a command's outcome in a checkpoint's ledger", () => {
  test("keeps the card its handler opened, so a call a restart replays is still the card that waits on the person", () => {
    const text = "pending signature: The card is on the person's device, waiting for their signature.";
    for (const card of ["approval", "routine"] as const) {
      const ledger = { "run-1:1:0": { outcome: { text, error: undefined, action: "schedule create", ran: true, card } } } as const;
      expect(stored(ledger)?.ledger["run-1:1:0"]?.outcome).toEqual({ text, action: "schedule create", ran: true, card });
    }
  });

  test("keeps no card for an outcome that had none, and none of a kind no handler marks", () => {
    const ledger = {
      "run-1:1:0": { outcome: { text: "Done.", error: undefined, action: "note add", ran: true } },
      "run-1:1:1": { outcome: { text: "Done.", error: undefined, action: "note add", ran: true, card: "anything" } },
    } as unknown as Readonly<Record<string, LedgerEntry>>;
    const read = stored(ledger)?.ledger;
    expect(read?.["run-1:1:0"]?.outcome).not.toHaveProperty("card");
    expect(read?.["run-1:1:1"]?.outcome).not.toHaveProperty("card");
  });
});
