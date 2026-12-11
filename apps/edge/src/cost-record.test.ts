// The cost your Sylo's record keeps (client protocol, rule 170): the record drops a fraction and keeps an entry's first 16 fields, so a cost is
// logged in whole millionths of a dollar too, early enough to stay among those 16 when every other field of the event is there.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { DiagnosticsEntry } from "@sylo/protocol/client/frames";
import { MAX_ENTRY_FIELDS } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { type LogEvent, type LogFields, microUsd } from "./log.ts";
import { emptyUsage } from "./model/assembler.ts";
import type { ModelCallReport } from "./model/stream-fn.ts";
import { TURN_WAITED_MS } from "./object-limits.ts";
import { Recorder } from "./recorder.ts";
import { logRun, logTurn, syloStub } from "./sylo.ts";
import { logModelCall } from "./turn-host.ts";

const AT = Date.UTC(2026, 9, 26, 9, 0, 0);

/** What the record keeps of the events `write` logs, oldest first; what the object recorded of its own start comes before them and is left out. */
function recorded(name: string, write: (log: (event: LogEvent, fields: LogFields) => void) => void): Promise<DiagnosticsEntry[]> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const recorder = new Recorder(state.storage, () => AT);
    const before = recorder.page().entries[0]?.n ?? 0;
    write((event, fields) => recorder.record(event, fields));
    return recorder
      .page()
      .entries.filter((entry) => entry.n > before)
      .reverse();
  });
}

function modelCall(costUsd: number): ModelCallReport {
  const usage = emptyUsage();
  return {
    purpose: "turn",
    outcome: "error",
    stopReason: "error",
    errorCode: "idle_timeout",
    status: 502,
    attempts: 2,
    durationMs: 1234,
    responseId: "gen-1",
    upstream: "Example Provider",
    toolsOffered: 1,
    toolCalls: 0,
    typedCommands: 0,
    answeredBy: "none",
    usage: { ...usage, input: 1200, output: 9, cacheRead: 1024, reasoning: 12, cost: { ...usage.cost, total: costUsd } },
    own: { provider: "openrouter", problem: "down", fellBack: true, ok: false },
  };
}

const runUsage = (costUsd: number) => ({ input: 5000, output: 40, cacheRead: 2048, cacheWrite: 0, costUsd });

describe("a cost in the record", () => {
  it("is whole millionths of a dollar", () => {
    expect([microUsd(0.000367), microUsd(0.0012), microUsd(0), microUsd(1.5)]).toEqual([367, 1200, 0, 1_500_000]);
  });

  it("stays in a model call's entry with every field logged, the person's own model included, as a fraction or as zero", async () => {
    const entries = await recorded("cost-model-call", (log) => {
      logModelCall(modelCall(0.000367), log);
      logModelCall(modelCall(0), log);
    });
    expect(entries.map((entry) => entry.event)).toEqual(["model.call", "model.call"]);
    const [fraction, zero] = entries.map((entry) => entry.fields);
    expect(fraction).toMatchObject({ cost_micro_usd: 367, input_tokens: 1200, output_tokens: 9, duration_ms: 1234, own_fell_back: true });
    expect(fraction).not.toHaveProperty("cost_usd");
    // A zero cost is an integer the record could keep too; it goes last, so it is the field left out rather than one the person's model needs.
    expect(zero).toMatchObject({ cost_micro_usd: 0, own_provider: "openrouter", own_problem: "down", own_fell_back: true });
    expect(Object.keys(zero ?? {}).length).toBeLessThanOrEqual(MAX_ENTRY_FIELDS);
  });

  it("names a reply that typed commands where a tool call belonged as an event of its own, with the endpoint that served it", async () => {
    const entries = await recorded("cost-typed-commands", (log) => {
      logModelCall({ ...modelCall(0.0001), outcome: "done", stopReason: "stop", errorCode: undefined, status: 200, typedCommands: 2 }, log);
      logModelCall({ ...modelCall(0.0001), outcome: "done", stopReason: "stop", errorCode: undefined, status: 200, toolCalls: 1 }, log);
    });
    expect(entries.map((entry) => entry.event)).toEqual(["model.typed_commands", "model.call", "model.call"]);
    expect(entries[0]?.fields).toEqual({ purpose: "turn", upstream: "Example Provider", commands: 2, tools_offered: 1, retried: false });
  });

  it("names a reply that was asked again without its endpoint: the endpoint that typed, the one that answered next, and whether that called the tool", async () => {
    const done = {
      ...modelCall(0.0001),
      outcome: "done" as const,
      stopReason: "stop" as const,
      errorCode: undefined,
      status: 200,
      purpose: "background" as const,
    };
    const entries = await recorded("cost-typed-retry", (log) => {
      logModelCall({ ...done, upstream: "Novita", toolCalls: 2, typedRetry: { upstream: "OpenInference", commands: 1 } }, log);
      logModelCall({ ...done, upstream: "OpenInference", typedCommands: 1, typedRetry: { upstream: "OpenInference", commands: 1 } }, log);
    });
    expect(entries.map((entry) => entry.event)).toEqual(["model.typed_commands", "model.call", "model.typed_commands", "model.typed_commands", "model.call"]);
    expect(entries[0]?.fields).toEqual({
      purpose: "background",
      upstream: "OpenInference",
      commands: 1,
      tools_offered: 1,
      retried: true,
      retry_upstream: "Novita",
      recovered: true,
    });
    expect(entries[2]?.fields).toMatchObject({ retried: true, recovered: false });
    expect(entries[3]?.fields).toMatchObject({ retried: false, upstream: "OpenInference" });
  });

  it("keeps the prompt cache's cause as its own entry after a call that missed, and adds none for a call that only grew", async () => {
    const done = { ...modelCall(0.0001), outcome: "done" as const, stopReason: "stop" as const, errorCode: undefined, status: 200, own: undefined };
    const entries = await recorded("cost-cache-cause", (log) => {
      logModelCall({ ...done, cache: { hit: 40, stable: 62, changed: "message:7:user", sameEndpoint: true, gapSeconds: 12 } }, log);
      logModelCall({ ...done, cache: { hit: 96, stable: 97, changed: "none", sameEndpoint: true, gapSeconds: 3 } }, log);
      logModelCall({ ...done, cache: { hit: 0, changed: "first" } }, log);
      logModelCall({ ...done, cache: { hit: 0, stable: 98, changed: "none", sameEndpoint: false, gapSeconds: 5 } }, log);
    });
    expect(entries.map((entry) => entry.event)).toEqual(["model.call", "model.cache", "model.call", "model.call", "model.call", "model.cache"]);
    expect(entries[0]?.fields).toMatchObject({ cache_hit_pct: 40 });
    expect(entries[0]?.fields).not.toHaveProperty("cache_changed");
    expect(entries[1]?.fields).toEqual({
      purpose: "turn",
      upstream: "Example Provider",
      input_tokens: 1200,
      cache_read_tokens: 1024,
      cache_hit_pct: 40,
      cache_stable_pct: 62,
      cache_changed: "message:7:user",
      cache_same_endpoint: true,
      cache_gap_s: 12,
    });
    expect(Object.keys(entries[1]?.fields ?? {})).toEqual([
      "purpose",
      "upstream",
      "input_tokens",
      "cache_read_tokens",
      "cache_hit_pct",
      "cache_stable_pct",
      "cache_changed",
      "cache_same_endpoint",
      "cache_gap_s",
    ]);
    expect(entries[5]?.fields).toMatchObject({ cache_changed: "none", cache_same_endpoint: false, cache_hit_pct: 0 });
  });

  it("logs a task's first call to the endpoint its person's tasks were last served by, which no other first call is", async () => {
    const done = { ...modelCall(0.0001), outcome: "done" as const, stopReason: "stop" as const, errorCode: undefined, status: 200, own: undefined };
    const entries = await recorded("cost-cache-seeded", (log) => {
      logModelCall({ ...done, cache: { hit: 91, changed: "first", pinned: "seed" } }, log);
      logModelCall({ ...done, cache: { hit: 0, changed: "first", pinned: "none" } }, log);
      logModelCall({ ...done, cache: { hit: 0, changed: "first" } }, log);
      logModelCall({ ...done, cache: { hit: 0, changed: "first", pinned: "own" } }, log);
      logModelCall({ ...done, cache: { hit: 5, stable: 90, changed: "message:4:user", sameEndpoint: true, gapSeconds: 3, pinned: "own" } }, log);
    });
    expect(entries.map((entry) => entry.event)).toEqual(["model.call", "model.cache", "model.call", "model.call", "model.call", "model.call", "model.cache"]);
    expect(entries[1]?.fields).toMatchObject({ cache_changed: "first", cache_hit_pct: 91, pinned: "seed" });
    expect(entries[6]?.fields).toMatchObject({ cache_changed: "message:4:user", pinned: "own" });
  });

  it("stays in a turn's and a run's end with every field logged", async () => {
    const turn = {
      outcome: "done" as const,
      steps: 3,
      toolCalls: 2,
      messages: 1,
      answered: true,
      stopReason: "stop",
      started: "message" as const,
      taken: 1,
      durationMs: 4200,
      notice: "stuck" as const,
    };
    const entries = await recorded("cost-turn-end", (log) => {
      logTurn(log, { ...turn, usage: runUsage(0.0042) }, 1);
      logTurn(log, { ...turn, usage: runUsage(0) }, 1);
      logRun(log, { ...turn, ended: "done", usage: runUsage(0.0042) }, 1);
    });
    expect(entries.map((entry) => entry.event)).toEqual(["turn.end", "turn.end", "run.end"]);
    const [fraction, zero, run] = entries.map((entry) => entry.fields);
    expect(fraction).toMatchObject({ cost_micro_usd: 4200, input_tokens: 5000, output_tokens: 40, notice: "stuck", commands_ran: 1 });
    expect(zero).toMatchObject({ cost_micro_usd: 0, cache_read_tokens: 2048 });
    expect(run).toMatchObject({ cost_micro_usd: 4200, input_tokens: 5000, output_tokens: 40 });
    for (const fields of [fraction, zero, run]) {
      expect(Object.keys(fields ?? {}).length).toBeLessThanOrEqual(MAX_ENTRY_FIELDS);
    }
  });

  it("names what failed a turn or a run in its end, as a code", async () => {
    const failed = {
      outcome: "failed" as const,
      steps: 2,
      toolCalls: 1,
      messages: 0,
      answered: false,
      stopReason: "error",
      started: "message" as const,
      taken: 1,
      durationMs: 900,
      notice: "partway" as const,
      failure: "threw:TypeError",
      usage: runUsage(0.0042),
    };
    const entries = await recorded("turn-failure", (log) => {
      logTurn(log, failed, 1);
      logRun(log, { ...failed, ended: "failed" }, 1);
    });
    expect(entries.map((entry) => entry.event)).toEqual(["turn.end", "run.end"]);
    for (const entry of entries) {
      expect(entry.fields).toMatchObject({ outcome: "failed", failure: "threw:TypeError" });
    }
  });

  it("tells apart a turn the person's message waited long for, with how long, and only that one", async () => {
    const turn = {
      outcome: "done" as const,
      steps: 1,
      toolCalls: 0,
      messages: 1,
      answered: true,
      stopReason: "stop",
      started: "message" as const,
      taken: 2,
      durationMs: 900,
      notice: "stuck" as const,
      usage: runUsage(0.0042),
    };
    const entries = await recorded("turn-waited", (log) => {
      logTurn(log, { ...turn, waitedMs: 117_200 }, 0, "routines");
      logTurn(log, { ...turn, waitedMs: TURN_WAITED_MS - 1 }, 0);
      logTurn(log, turn, 0);
    });
    expect(entries.map((entry) => entry.event)).toEqual(["turn.end", "turn.waited", "turn.end", "turn.end"]);
    expect(entries[1]?.fields).toEqual({ ms: 117_200, taken: 2, on: "routines" });
    // The turn's end keeps every field it had: the wait is not one of them.
    expect(entries[0]?.fields).toMatchObject({ cost_micro_usd: 4200, notice: "stuck" });
  });
});
