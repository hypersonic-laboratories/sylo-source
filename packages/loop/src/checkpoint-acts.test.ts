import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, test } from "vitest";
import { encodeAct } from "./act.ts";
import type { RunState } from "./agent-run.ts";
import { decodeCheckpoint, encodeCheckpoint, type TurnCheckpoint } from "./checkpoint.ts";

const person: Message = { role: "user", content: "Search from Oakland instead.", timestamp: 1 };

function state(provoked?: unknown): RunState {
  const run = {
    messages: [person],
    taken: [1],
    phase: "main",
    steps: 1,
    toolCalls: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
    answered: false,
    stopped: false,
    failed: false,
    committed: 0,
    partial: [],
    ledger: {},
    manuals: [],
    ...(provoked === undefined ? {} : { provoked }),
  };
  return run as RunState;
}

function stored(run: RunState): RunState | undefined {
  return decodeCheckpoint(encodeCheckpoint({ turnId: "turn-1", startedAt: 0, historyTo: 0, input: [1], stalls: 0, run }))?.run;
}

describe("a run saved by an older version, with a provoked step", () => {
  test("is restored, and the provoked step it carried is ignored", () => {
    for (const provoked of [
      { at: 1, mode: "closed" },
      { at: 0, mode: "person", reads: 3, person: [person] },
      { at: 4, mode: "clean" },
      "not what an older version wrote",
    ]) {
      const restored = stored(state(provoked));
      expect(restored, JSON.stringify(provoked)).toBeDefined();
      expect(restored).not.toHaveProperty("provoked");
      expect(restored?.messages).toEqual([person]);
    }
  });
});

describe("the acts a follow-up is barred from, in a checkpoint", () => {
  const sent = encodeAct({ action: "mail send", target: ["who|email|dana@example.com"], says: "body=running late" });
  const started = encodeAct({ action: "task start", target: [], says: "title=flights" });
  const turn = (extra: Record<string, unknown>): TurnCheckpoint => ({
    turnId: "turn-2",
    startedAt: 0,
    historyTo: 0,
    input: [1],
    stalls: 0,
    follows: "turn-1",
    ...extra,
  });
  const through = (checkpoint: TurnCheckpoint): TurnCheckpoint | undefined => decodeCheckpoint(encodeCheckpoint(checkpoint));

  test("a follow-up's acts survive the store, and a turn with none carries none", () => {
    expect(through(turn({ acted: [sent, started] }))?.acted).toEqual([sent, started]);
    expect(through(turn({}))).not.toHaveProperty("acted");
    expect(through(turn({ acted: [] }))).not.toHaveProperty("acted");
  });

  test("what does not read as an act is dropped, and a list of anything else refuses the checkpoint", () => {
    expect(through(turn({ acted: [sent, "mail send to dana", 7].filter((each) => typeof each === "string") }))?.acted).toEqual([sent]);
    expect(through(turn({ acted: "mail send" }))).toBeUndefined();
    expect(through(turn({ acted: [sent, 7] }))).toBeUndefined();
  });

  test("the acts a run made are kept in its saved state, beside the bar it was given", () => {
    const saved = { ...state(), barred: [started], made: [sent] };
    expect(stored(saved)).toMatchObject({ barred: [started], made: [sent] });
    expect(stored({ ...state(), made: [] })).not.toHaveProperty("made");
    expect(stored({ ...state(), made: 7 as unknown as string[] })).toBeUndefined();
  });
});
