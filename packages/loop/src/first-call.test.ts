import type { AssistantMessage, AssistantMessageEvent, Message } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { describe, expect, test } from "vitest";
import type { StreamFn } from "./agent-run.ts";
import { FirstCall, type FirstRequest, keyOf, type SpeculateReport } from "./first-call.ts";

const MODEL = { id: "m", api: "openai-completions", provider: "scripted" } as FirstRequest["model"];
const context = (text: string): FirstRequest["context"] =>
  ({ messages: [{ role: "user", content: text, timestamp: 1 } as Message] }) as FirstRequest["context"];
const request = (text = "hello", options: FirstRequest["options"] = {}): FirstRequest => ({ model: MODEL, context: context(text), options });

const message = (text: string, input = 0, output = 0): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: "openai-completions",
  provider: "scripted",
  model: "m",
  usage: { input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: "stop",
  timestamp: 1,
});

/** A model whose events the test pushes by hand; the signal it was given is kept. */
function manual() {
  const stream = createAssistantMessageEventStream();
  const seen: { signal?: AbortSignal | undefined } = {};
  const streamFn: StreamFn = (_model, _context, options) => {
    seen.signal = options?.signal;
    options?.signal?.addEventListener("abort", () => {
      stream.push({ type: "error", reason: "aborted", error: { ...message("", 7, 3), stopReason: "aborted" } });
    });
    return stream;
  };
  const delta = (text: string): AssistantMessageEvent => ({ type: "text_delta", contentIndex: 0, delta: text, partial: message(text) });
  const done = (text: string): AssistantMessageEvent => ({ type: "done", reason: "stop", message: message(text) });
  return { stream, streamFn, seen, delta, done };
}

async function drain(stream: AsyncIterable<AssistantMessageEvent>): Promise<AssistantMessageEvent[]> {
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function made(streamFn: StreamFn, text = "hello") {
  const reports: SpeculateReport[] = [];
  const call = new FirstCall(streamFn, (report) => reports.push(report));
  const req = request(text);
  call.start(req);
  return { call, reports, req };
}

describe("FirstCall.take", () => {
  test("an equal key returns every recorded event, plus those that arrive after the take, and reports adopted", async () => {
    const model = manual();
    const { call, reports, req } = made(model.streamFn);
    model.stream.push(model.delta("one"));
    await settle();
    const taken = call.take(req.model, req.context, req.options);
    expect(taken).toBeDefined();
    model.stream.push(model.delta("two"));
    model.stream.push(model.done("onetwo"));
    const events = await drain(taken as AsyncIterable<AssistantMessageEvent>);
    expect(events.map((event) => event.type)).toEqual(["text_delta", "text_delta", "done"]);
    expect(reports).toEqual([expect.objectContaining({ outcome: "adopted", wastedInput: 0, wastedOutput: 0 })]);
    expect(model.seen.signal?.aborted).toBe(false);
  });

  test("a different key returns undefined and aborts the signal; the report names the part that differed and the tokens the call used", async () => {
    const model = manual();
    const { call, reports, req } = made(model.streamFn);
    expect(call.take(req.model, context("something else"), req.options)).toBeUndefined();
    expect(model.seen.signal?.aborted).toBe(true);
    await expect.poll(() => reports.length).toBe(1);
    expect(reports[0]).toMatchObject({ outcome: "mismatch", differed: "messages", wastedInput: 7, wastedOutput: 3 });
  });

  test("a different option, tool or model is a mismatch too, naming its part", async () => {
    for (const [change, part] of [
      [{ options: { reasoning: "high" } }, "options"],
      [{ context: { ...context("hello"), tools: [{ name: "x" }] } }, "tools"],
      [{ model: { ...MODEL, id: "other" } }, "model"],
    ] as const) {
      const model2 = manual();
      const { call, reports, req } = made(model2.streamFn);
      expect(call.take(change.model ?? req.model, (change.context ?? req.context) as never, change.options ?? req.options)).toBeUndefined();
      model2.stream.push(model2.done("x"));
      await expect.poll(() => reports[0]?.differed).toBe(part);
    }
  });

  test("a second take returns undefined and does not abort the call the first took", async () => {
    const model = manual();
    const { call, req } = made(model.streamFn);
    expect(call.take(req.model, req.context, req.options)).toBeDefined();
    expect(call.take(req.model, req.context, req.options)).toBeUndefined();
    expect(model.seen.signal?.aborted).toBe(false);
  });

  test("discard, then take, returns undefined; a discard after a take does nothing", async () => {
    const model = manual();
    const { call, reports, req } = made(model.streamFn);
    call.discard("not_chat");
    expect(call.take(req.model, req.context, req.options)).toBeUndefined();
    expect(model.seen.signal?.aborted).toBe(true);
    await expect.poll(() => reports.length).toBe(1);
    expect(reports[0]).toMatchObject({ outcome: "not_chat" });
    const other = manual();
    const taken = made(other.streamFn);
    expect(taken.call.take(taken.req.model, taken.req.context, taken.req.options)).toBeDefined();
    taken.call.discard("handed");
    expect(other.seen.signal?.aborted).toBe(false);
    expect(taken.reports.map((report) => report.outcome)).toEqual(["adopted"]);
  });

  test("a stop of the run that took the call aborts it", async () => {
    const model = manual();
    const { call, req } = made(model.streamFn);
    const stop = new AbortController();
    expect(call.take(req.model, req.context, { ...req.options, signal: stop.signal })).toBeDefined();
    stop.abort();
    expect(model.seen.signal?.aborted).toBe(true);
  });

  test("the person's stop before the take discards it, and a call started after is never made", async () => {
    const stop = new AbortController();
    const model = manual();
    const reports: SpeculateReport[] = [];
    const call = new FirstCall(model.streamFn, (report) => reports.push(report), stop.signal);
    stop.abort();
    await settle();
    call.start(request());
    expect(model.seen.signal).toBeUndefined();
    await expect.poll(() => reports.length).toBe(1);
    expect(reports[0]).toMatchObject({ outcome: "stopped" });
  });

  test("a call that fails after it was taken ends the stream with an error the run reads as any failed call", async () => {
    const failing: StreamFn = async () => {
      throw new Error("provider down");
    };
    const { call, req } = made(failing);
    await settle();
    const taken = call.take(req.model, req.context, req.options);
    // Failed before the take: the recorded stream is empty and the call ends in an error.
    const events = await drain(taken as AsyncIterable<AssistantMessageEvent>);
    expect(events.at(-1)?.type).toBe("error");
  });
});

describe("keyOf", () => {
  test("ignores timestamps, the signal and functions, and tells apart anything the model reads", () => {
    const a = keyOf(MODEL, context("hello"), { reasoning: "low", signal: new AbortController().signal, onPayload: () => undefined } as never);
    const b = keyOf(
      MODEL,
      { messages: [{ role: "user", content: "hello", timestamp: 99 } as Message] } as never,
      { reasoning: "low", onResponse: () => undefined } as never,
    );
    expect(a).toEqual(b);
    expect(keyOf(MODEL, context("hello!"), { reasoning: "low" } as never)).not.toEqual(a);
    expect(keyOf(MODEL, context("hello"), { reasoning: "high" } as never)).not.toEqual(a);
  });
});
