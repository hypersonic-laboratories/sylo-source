// The thinking effort a call was sent at and the kind of call the loop named, in its `model.call` line: content-free, after every field the person's record
// keeps (a frame keeps an entry's first 16). And a chat turn set to off goes out with effort none, through the real run, the real model layer and the wire.
import { FRONT_TURN_LIMITS, newModelEventStream, startAgentRun, type ThinkingLevel } from "@sylo/loop/agent-run";
import { LOOP_TURNS_OPTIONS } from "@sylo/loop/loop-ways";
import { messageThinking } from "@sylo/loop/turns";
import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { type ModelSource, readModelConfig } from "./model/config.ts";
import type { ModelStreamOptions, Transcript } from "./model/contract.ts";
import { ModelEventStream } from "./model/event-stream.ts";
import { TEXT_REPLY } from "./model/openrouter-fixtures.ts";
import type { FetchFn } from "./model/request.ts";
import { createModelStreamFn, type ModelCallReport, type ModelLimits } from "./model/stream-fn.ts";
import { logModelCall } from "./turn-host.ts";

const FAST: Partial<ModelLimits> = {
  connectMs: 300,
  firstTokenMs: 300,
  totalMs: 3_000,
  maxRetries: 0,
  retryBaseMs: 1,
  retryMaxDelayMs: 5,
  retryWindowMs: 0,
  turnWaitsMs: [],
};

// As staging names them.
const SYLO: ModelSource = {
  MODEL_ID: "deepseek/deepseek-v4.1-flash-1017",
  BACKGROUND_MODEL_ID: "deepseek/deepseek-v4.1-flash-1017",
  BACKGROUND_FALLBACK_MODEL_ID: "openai/gpt-oss-120b",
  TURN_FALLBACK_MODEL_ID: "openai/gpt-oss-120b",
  MODEL_BASE_URL: "https://openrouter.example.com/api/v1",
  OPENROUTER_API_KEY: "sylo-test-key",
};

const transcript: Transcript = { messages: [{ role: "user", content: "When is the dentist?", timestamp: 1 }] };

/** A provider that answers every request with a whole reply and keeps the efforts the requests carried. */
function provider(): { readonly send: FetchFn; readonly efforts: unknown[] } {
  const efforts: unknown[] = [];
  const send: FetchFn = (_url, init) => {
    efforts.push((JSON.parse(String(init.body)) as { readonly reasoning?: { readonly effort?: unknown } }).reasoning?.effort);
    return Promise.resolve(new Response(TEXT_REPLY, { headers: { "content-type": "text/event-stream" } }));
  };
  return { send, efforts };
}

/** One call on the turn model `model`, with these options: its report. */
async function reported(model: string, options: ModelStreamOptions): Promise<ModelCallReport> {
  const reports: ModelCallReport[] = [];
  const config = readModelConfig({ ...SYLO, MODEL_ID: model }, "turn", false, true);
  const stream = createModelStreamFn({
    config,
    newStream: () => new ModelEventStream(),
    fetch: provider().send,
    limits: FAST,
    onCallEnd: (ended) => reports.push(ended),
  });
  await stream(undefined, transcript, options).result();
  const [report] = reports;
  if (report === undefined) {
    throw new Error("the call ended with no report");
  }
  return report;
}

/** The fields of the `model.call` line a report is logged as. */
function logged(report: ModelCallReport): LogFields {
  const lines: [LogEvent, LogFields][] = [];
  logModelCall(report, (event, fields) => lines.push([event, fields]));
  const call = lines.find(([event]) => event === "model.call");
  if (call === undefined) {
    throw new Error("no model.call line");
  }
  return call[1];
}

describe("a model call's line", () => {
  // Breaks if the line leaves out the effort the request carried (or logs the level asked, not the one sent), or the kind of call the loop named.
  it("says the effort its request was sent at and the kind of call the loop named", async () => {
    const chat = logged(await reported("deepseek/deepseek-v4.1-flash-1017", { reasoning: "medium", metadata: { callKind: "message" } }));
    expect(chat).toMatchObject({ effort: "low", call_kind: "message" });
    const task = logged(await reported("anthropic/claude-haiku-5.5", { reasoning: "high", metadata: { callKind: "task" } }));
    expect(task).toMatchObject({ effort: "high", call_kind: "task" });
    // a call the loop named no kind for (a background read, a judge) says the effort and no kind
    const unnamed = logged(await reported("deepseek/deepseek-v4.1-flash-1017", {}));
    expect(unnamed).toMatchObject({ effort: "none" });
    expect(unnamed).not.toHaveProperty("call_kind");
  });

  // Breaks if either field is put before one the person's record already kept: the record keeps an entry's first fields, so each earlier field must keep its place.
  it("puts both after every field it logged before, so the record keeps what it kept", async () => {
    const report = await reported("deepseek/deepseek-v4.1-flash-1017", { reasoning: "high", metadata: { callKind: "question" } });
    const { effort: _effort, kind: _kind, ...bare } = report as ModelCallReport & { readonly effort?: unknown; readonly kind?: unknown };
    const withBoth = Object.keys(logged(report));
    const without = Object.keys(logged(bare as ModelCallReport));
    expect(withBoth).toContain("effort");
    expect(withBoth.slice(0, without.length)).toEqual(without);
  });
});

describe("a chat turn's thinking, from the loop to the wire", () => {
  /** The efforts a chat turn's run at `thinking` sends `model`, through a real run and the model layer. */
  async function sent(thinking: ThinkingLevel, model: string): Promise<unknown[]> {
    const { send, efforts } = provider();
    const config = readModelConfig({ ...SYLO, MODEL_ID: model }, "turn", false, true);
    const streamFn = createModelStreamFn({ config, newStream: newModelEventStream, fetch: send, limits: FAST });
    let next = 0;
    await startAgentRun({
      streamFn,
      systemPrompt: "You're the person's Sylo.",
      history: [],
      input: [{ seq: 1, text: "When is the dentist?", at: 1 }],
      limits: FRONT_TURN_LIMITS,
      thinking,
      reply: { send: () => undefined, commit: async () => undefined, newMessageId: () => `m${++next}` },
    }).done;
    return efforts;
  }

  // Breaks if off reaches the wire as anything but none.
  it("goes out with effort none when thinking is off", async () => {
    expect(await sent("off", "deepseek/deepseek-v4.1-flash-1017")).toEqual(["none"]);
    expect(await sent("off", "anthropic/claude-haiku-5.5")).toEqual(["none"]);
  });

  // Breaks if the loop's medium is sent to DeepSeek, which does not list it; Haiku lists it and is sent it.
  it("goes out at the loop's medium as the level each model lists: low for DeepSeek, medium for Haiku", async () => {
    const medium = messageThinking(LOOP_TURNS_OPTIONS.message);
    expect(medium).toBe("medium");
    expect(await sent(medium, "deepseek/deepseek-v4.1-flash-1017")).toEqual(["low"]);
    expect(await sent(medium, "anthropic/claude-haiku-5.5")).toEqual(["medium"]);
  });
});
