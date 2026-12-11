// Lab's phase log (`logPhase`, `logRunPhase`): a turn's or task's step as it begins, content-free. The id is hashed, never written, and the same id gives the same hash.
import { describe, expect, test } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { idHash, logPhase, logRunPhase } from "./sylo.ts";

describe("the phase log", () => {
  test("a turn's phase names the step, its kind and a hash of its id, never the id", () => {
    const lines: [LogEvent, LogFields][] = [];
    logPhase((event, fields) => lines.push([event, fields]), { phase: "view", turnId: "t-secret-1", kind: "message", resumed: true, stalls: 2 }, 1234);
    expect(lines).toEqual([["turn.phase", { phase: "view", kind: "message", resumed: true, stalls: 2, turn: idHash("t-secret-1"), since_start_ms: 1234 }]]);
    expect(JSON.stringify(lines)).not.toContain("t-secret-1");
  });

  test("a task's phase does the same", () => {
    const lines: [LogEvent, LogFields][] = [];
    logRunPhase((event, fields) => lines.push([event, fields]), { phase: "tool", runId: "r-secret-1", resumed: false, stalls: 0, browser: true }, 5);
    expect(lines[0]?.[0]).toBe("run.phase");
    expect(lines[0]?.[1]).toMatchObject({ phase: "tool", run: idHash("r-secret-1"), browser: true });
    expect(JSON.stringify(lines)).not.toContain("r-secret-1");
  });

  test("the hash is eight hex digits, stable, and tells ids apart", () => {
    expect(idHash("a")).toMatch(/^[0-9a-f]{8}$/u);
    expect(idHash("a")).toBe(idHash("a"));
    expect(idHash("a")).not.toBe(idHash("b"));
  });
});
