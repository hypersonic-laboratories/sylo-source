import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { NO_CARDS, type SyloContext } from "@sylo/cli/context";
import { Turns } from "@sylo/loop/chats";
import { scriptedModel, textOf } from "@sylo/loop/testing";
import type { TurnReport } from "@sylo/loop/turns";
import type { DeltaFrame, MessageFrame, StepFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { commandLineFor } from "./cli/catalog.ts";
import { commandNotesOf, doContext } from "./cli/context.ts";
import type { Message } from "./model/contract.ts";
import { OUT_OF_CREDIT, TEXT_REPLY } from "./model/openrouter-fixtures.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { checkModel, labelModel, toolModel, turnModel } from "./turn-host.ts";

describe("the second article writer's checker", () => {
  const bindings = { ...env, OPENROUTER_API_KEY: "test-key", MEPEDIA_CHECK_MODEL_ID: "google/checker-model" };
  const own = (fallback: boolean) => ({ provider: "openrouter" as const, model: "vendor/own-model", apiKey: "own-test-key", fallback });

  it("is Sylo's model, set by the binding, for a person on Sylo's model", () => {
    expect(checkModel({ ...env, OPENROUTER_API_KEY: "test-key" })).toBeUndefined();
    expect(checkModel(bindings)).toBeTypeOf("function");
    expect(checkModel({ ...bindings, own: undefined })).toBeTypeOf("function");
  });

  it("is none for a person with their own key, the fallback on or off: no page note goes to Sylo's provider or the checker's", () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    try {
      expect(checkModel({ ...bindings, own: own(true) })).toBeUndefined();
      expect(checkModel({ ...bindings, own: own(false) })).toBeUndefined();
      expect(fetched).not.toHaveBeenCalled();
    } finally {
      fetched.mockRestore();
    }
  });
});

describe("what turns run on in the Worker", () => {
  it("has no model where no key is configured, so messages wait in the queue", () => {
    expect(turnModel(env)).toBeUndefined();
    expect(turnModel({ ...env, OPENROUTER_API_KEY: "test-key" })).toBeTypeOf("function");
  });

  it("says which binding leaves your Sylo without a model, never its value", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      expect(turnModel(env)).toBeUndefined();
      expect(turnModel({ ...env, OPENROUTER_API_KEY: "test-key-123", MODEL_BASE_URL: "http://openrouter.example.com/api/v1" })).toBeUndefined();
      expect(turnModel({ ...env, OPENROUTER_API_KEY: "test-key-123" })).toBeTypeOf("function");
      const lines = log.mock.calls.map(([line]) => String(line));
      expect(lines.map((line) => JSON.parse(line))).toEqual([
        { event: "model.unconfigured", binding: "OPENROUTER_API_KEY" },
        { event: "model.unconfigured", binding: "MODEL_BASE_URL" },
      ]);
      expect(lines.join("\n")).not.toMatch(/test-key-123|openrouter\.example\.com/);
    } finally {
      log.mockRestore();
    }
  });

  it("runs a turn inside your Sylo's object: the queue drains, commands run with the object's context, and the reply streams and commits", async () => {
    const model = scriptedModel([{ commands: ["sylo help"] }, { commands: ["sylo time now"] }, { text: ["It's ", "midnight UTC."] }]);
    const commandLine = commandLineFor("local");
    const result = await runInDurableObject(syloStub(env, "quinn"), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const frames: (DeltaFrame | MessageFrame | StepFrame)[] = [];
      const reports: TurnReport[] = [];
      const turns = new Turns<SyloContext>({
        transcript: store.transcript,
        queue: store.queue,
        checkpoints: store.checkpoints,
        model: () => model.streamFn,
        tool: () => ({
          commandLine,
          ctx: doContext({
            notesPages: undefined,
            store: { notes: commandNotesOf(store.notes, false) },
            keeping: () => store.keeping.get(),
            cards: NO_CARDS,
            clock: { now: () => 0 },
          }),
        }),
        send: (frame) => frames.push(frame),
        serialize: (task) => task(),
        turning: () => undefined,
        // Past the inbox's hold on the message, so the drive below starts the turn.
        now: () => 5000,
        newId: () => "reply-1",
        driveAt: () => undefined,
        routeAt: () => undefined,
        ended: (report) => reports.push(report),
      });
      await store.transcript.admit({ from: "person", text: "What time is it?", clientMessageId: "ask-1" }, 1);
      await turns.drive({ endsAt: 5000 + 13 * 60_000, retryCount: 0 });
      await vi.waitFor(() => expect(reports).toHaveLength(1));
      return { frames, reports, pending: await store.queue.pending(), latest: await store.transcript.latest(0, 10) };
    });
    expect(textOf(model.calls[0]?.messages[0])).toContain(commandLine.index());
    expect(textOf(model.calls[1]?.messages.at(-1))).toBe(commandLine.index());
    expect(textOf(model.calls[2]?.messages.at(-1))).toContain("1970-01-01");
    expect(result.frames).toEqual([
      // The test's host gives every id as `reply-1`, the turn's among them: each frame names its turn (client protocol, rule 172).
      // A short reply is held until it is known to be the answer, so it streams as one delta.
      { type: "delta", messageId: "reply-1", text: "It's midnight UTC.", turn: "reply-1" },
      { type: "message", seq: 2, at: 5000, from: "sylo", text: "It's midnight UTC.", messageId: "reply-1", turn: "reply-1" },
    ]);
    expect(result.reports[0]).toMatchObject({ outcome: "done", steps: 3, toolCalls: 2, messages: 1, taken: 1 });
    expect(result.pending).toEqual([]);
    expect(result.latest.map((message) => message.from)).toEqual(["person", "sylo"]);
  });

  it("files an import with one call of the configured model: the instruction and the data as given, no tools, and the reply's text", async () => {
    expect(labelModel(env)).toBeUndefined();
    const sent: { readonly url: string; readonly body: Record<string, unknown> }[] = [];
    const reply = (content: string, finish: string): Response => {
      const head = { id: "gen-1", provider: "ExampleHost", model: "deepseek/deepseek-v4.1-flash" };
      const chunk = (delta: unknown, reason: string | null, spent?: unknown): string =>
        `data: ${JSON.stringify({ ...head, choices: [{ index: 0, delta, finish_reason: reason }], ...(spent === undefined ? {} : { usage: spent }) })}\n\n`;
      const usage = { prompt_tokens: 900, completion_tokens: 40, cost: 0.00006, prompt_tokens_details: { cached_tokens: 0 } };
      return new Response(`${chunk({ role: "assistant", content }, null)}${chunk({}, finish, usage)}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    };
    const finishes = ["stop", "length"];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      sent.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return reply('{"lines":[]}', finishes.shift() ?? "stop");
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const data = "the data block";
    try {
      const model = labelModel({ ...env, OPENROUTER_API_KEY: "test-key", MODEL_BASE_URL: "https://openrouter.example.com/api/v1" });
      if (model === undefined) {
        throw new Error("no model with a key");
      }
      await expect(model({ system: "the instruction", user: data, maxTokens: 6000 })).resolves.toEqual({
        text: '{"lines":[]}',
        costUsd: 0.00006,
        provider: "examplehost",
      });
      // A reply cut short answers no text: what it holds is no whole answer, though the model did answer. What it had written is kept apart, for a caller that reads what is whole.
      await expect(model({ system: "the instruction", user: data, maxTokens: 6000 })).resolves.toEqual({
        costUsd: 0.00006,
        answered: true,
        partial: '{"lines":[]}',
        provider: "examplehost",
      });
      expect(sent[0]?.body).toMatchObject({
        messages: [
          { role: "system", content: "the instruction" },
          { role: "user", content: data },
        ],
        max_tokens: 6000,
        temperature: 0,
        reasoning: { effort: "none" },
        provider: { data_collection: "deny", zdr: true },
      });
      expect(sent[0]?.body).not.toHaveProperty("tools");
      // Metered as every call is, and nothing of the words in the log.
      const lines = log.mock.calls.map(([line]) => String(line));
      expect(lines.filter((line) => line.includes('"model.call"'))).toHaveLength(2);
      expect(lines.join("\n")).not.toMatch(/instruction|data block|lines/);
    } finally {
      log.mockRestore();
    }
  });

  it("gives a label call the deadlines it asks for over the route's: a stream that never ends is cut at the total given, not at the route's 180 seconds", async () => {
    const live: number[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      const head = { id: "gen-slow", provider: "ExampleHost", model: "deepseek/deepseek-v4.1-flash" };
      const text = new TextEncoder().encode(
        `data: ${JSON.stringify({ ...head, choices: [{ index: 0, delta: { role: "assistant", content: "x".repeat(200) }, finish_reason: null }] })}\n\n`,
      );
      let beat: number | undefined;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(text);
            beat = setInterval(() => controller.enqueue(text), 20);
            live.push(beat);
          },
          cancel() {
            clearInterval(beat ?? null);
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const keyed = { ...env, OPENROUTER_API_KEY: "test-key", MODEL_BASE_URL: "https://openrouter.example.com/api/v1" };
      const model = labelModel(keyed, undefined, "background", undefined, false, { totalMs: 300 });
      if (model === undefined) {
        throw new Error("no model with a key");
      }
      const started = Date.now();
      // the call ended on the total asked for: it gave no text, and it did not wait for the route's own
      await expect(model({ system: "the instruction", user: "the data", maxTokens: 6000 })).resolves.not.toHaveProperty("text");
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(log.mock.calls.map(([line]) => String(line)).some((line) => line.includes("total_timeout"))).toBe(true);
    } finally {
      for (const beat of live) {
        clearInterval(beat);
      }
      log.mockRestore();
    }
  });

  it("sends a turn that carries tools to endpoints that support them, under zero retention", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const chunk = (delta: unknown, reason: string | null, usage?: unknown): string =>
        `data: ${JSON.stringify({ id: "gen-1", provider: "ExampleHost", model: "m", choices: [{ index: 0, delta, finish_reason: reason }], ...(usage === undefined ? {} : { usage }) })}\n\n`;
      const spent = { prompt_tokens: 10, completion_tokens: 2, cost: 0.00001, prompt_tokens_details: { cached_tokens: 0 } };
      return new Response(`${chunk({ role: "assistant", content: "ok" }, null)}${chunk({}, "stop", spent)}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const turn = toolModel({ ...env, OPENROUTER_API_KEY: "test-key", MODEL_BASE_URL: "https://openrouter.example.com/api/v1" });
    if (turn === undefined) {
      throw new Error("no model with a key");
    }
    const tool = { name: "sylo", description: "Run a sylo command", parameters: { type: "object", properties: { command: { type: "string" } } } };
    const withTools: Message[] = [
      { role: "system", content: "s", toolsAdded: [tool], timestamp: 0 },
      { role: "user", content: "hi", timestamp: 1 },
    ];
    await expect(turn(withTools, { maxTokens: 100 })).resolves.toMatchObject({ stopReason: "stop" });
    await expect(turn([{ role: "user", content: "hi", timestamp: 1 }], { maxTokens: 100 })).resolves.toMatchObject({ stopReason: "stop" });
    expect(sent[0]).toMatchObject({ model: env.MODEL_ID, provider: { zdr: true, data_collection: "deny", require_parameters: true } });
    expect(sent[1]).toMatchObject({ provider: { zdr: true, data_collection: "deny" } });
    expect(sent[1]?.provider).not.toHaveProperty("require_parameters");
  });

  it("asks the ideas model again at low effort, once, when it refuses to run with thinking off", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push(body);
      if ((body.reasoning as { effort?: string } | undefined)?.effort === "none") {
        return new Response(JSON.stringify({ error: { code: 400, message: "Reasoning is mandatory for this endpoint and cannot be disabled." } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      const chunk = (delta: unknown, reason: string | null, usage?: unknown): string =>
        `data: ${JSON.stringify({ id: "gen-1", provider: "ExampleHost", model: "m", choices: [{ index: 0, delta, finish_reason: reason }], ...(usage === undefined ? {} : { usage }) })}\n\n`;
      const spent = { prompt_tokens: 10, completion_tokens: 2, cost: 0.00001, prompt_tokens_details: { cached_tokens: 0 } };
      return new Response(`${chunk({ role: "assistant", content: "ok" }, null)}${chunk({}, "stop", spent)}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const quiet = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const keyed = { ...env, OPENROUTER_API_KEY: "test-key", MODEL_BASE_URL: "https://openrouter.example.com/api/v1" };
    const booked: number[] = [];
    const ideas = toolModel(keyed, undefined, "background", { allows: () => true, record: (usd) => booked.push(usd) }, true);
    if (ideas === undefined) {
      throw new Error("no model with a key");
    }
    const ask = { role: "user", content: "plan", timestamp: 0 } as const;
    await expect(ideas([ask], { maxTokens: 100 })).resolves.toMatchObject({ stopReason: "stop" });
    expect(sent.map((body) => (body.reasoning as { effort: string }).effort)).toEqual(["none", "low"]);
    expect(sent[1]).toMatchObject({ model: env.BACKGROUND_MODEL_ID, provider: { zdr: true, data_collection: "deny" } });
    expect(sent[1]).not.toHaveProperty("models");
    // Later calls of the same model go straight to low, and only the call that ran is booked.
    await expect(ideas([ask], { maxTokens: 100 })).resolves.toMatchObject({ stopReason: "stop" });
    expect(sent.map((body) => (body.reasoning as { effort: string }).effort)).toEqual(["none", "low", "low"]);
    expect(booked.filter((usd) => usd > 0)).toHaveLength(2);
    // Any other failure is not retried this way.
    vi.mocked(globalThis.fetch).mockImplementation(async (_input, init) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ error: { code: 400, message: "Bad request." } }), { status: 400, headers: { "content-type": "application/json" } });
    });
    const plain = toolModel(keyed, undefined, "background", undefined, true);
    const before = sent.length;
    await expect(plain?.([ask], { maxTokens: 100 })).resolves.toMatchObject({ stopReason: "error" });
    expect(sent).toHaveLength(before + 1);
    quiet.mockRestore();
  });

  it("reads for the memory with the background model alone and thinking off, and only a call that fails outright goes on to its fallback at low effort", async () => {
    const sent: Record<string, unknown>[] = [];
    const finishes: (string | "fail")[] = [];
    let cutDuring: AbortController | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const finish = finishes.shift() ?? "stop";
      if (finish === "fail") {
        cutDuring?.abort();
        return new Response(JSON.stringify({ error: { code: 400, message: "Bad request." } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      const chunk = (delta: unknown, reason: string | null, usage?: unknown): string =>
        `data: ${JSON.stringify({ id: "gen-1", provider: "ExampleHost", model: "m", choices: [{ index: 0, delta, finish_reason: reason }], ...(usage === undefined ? {} : { usage }) })}\n\n`;
      const spent = { prompt_tokens: 10, completion_tokens: 2, cost: 0.00001, prompt_tokens_details: { cached_tokens: 0 } };
      return new Response(`${chunk({ role: "assistant", content: "ok" }, null)}${chunk({}, finish, spent)}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const quiet = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const keyed = { ...env, OPENROUTER_API_KEY: "test-key", MODEL_BASE_URL: "https://openrouter.example.com/api/v1" };
    try {
      expect(labelModel(env, undefined, "background", undefined, "reading")).toBeUndefined();
      const reading = labelModel(keyed, undefined, "background", undefined, "reading");
      if (reading === undefined) {
        throw new Error("no model with a key");
      }
      const ask = { system: "s", user: "u", maxTokens: 100 };
      // The first try: the background model by itself, with no thinking and no fallback behind it.
      await expect(reading(ask)).resolves.toMatchObject({ text: "ok" });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ model: env.BACKGROUND_MODEL_ID, reasoning: { effort: "none" }, provider: { zdr: true, data_collection: "deny" } });
      expect(sent[0]).not.toHaveProperty("models");
      // Cut short is an answer about the request, not an outage: one call, and the caller reads a smaller piece.
      finishes.push("length");
      await expect(reading(ask)).resolves.toEqual({ costUsd: 0.00001, answered: true, partial: "ok", provider: "examplehost" });
      expect(sent).toHaveLength(2);
      // A call that failed outright goes once to the full background route: the fallback model behind it, at low effort, and both costs are counted.
      finishes.push("fail", "stop");
      await expect(reading(ask)).resolves.toMatchObject({ text: "ok", costUsd: 0.00001, calls: 2 });
      expect(sent).toHaveLength(4);
      expect(sent[3]).toMatchObject({
        model: env.BACKGROUND_MODEL_ID,
        models: [env.BACKGROUND_MODEL_ID, env.BACKGROUND_FALLBACK_MODEL_ID],
        reasoning: { effort: "low" },
        provider: { zdr: true, data_collection: "deny" },
      });
      // Both routes down: no text, no further try.
      finishes.push("fail", "fail");
      await expect(reading(ask)).resolves.toEqual({ costUsd: 0, calls: 2, failure: { code: "http", status: 400 } });
      expect(sent).toHaveLength(6);
      // A call the caller cut off is not asked again.
      finishes.push("fail", "stop");
      cutDuring = new AbortController();
      await expect(reading({ ...ask, signal: cutDuring.signal })).resolves.not.toHaveProperty("text");
      expect(sent).toHaveLength(7);
    } finally {
      quiet.mockRestore();
    }
  });

  // Measured on the bench, 2026-11-27: the weekly tidy's calls thought through their whole budget at low effort in 456 of 499 calls and answered nothing.
  it("asks a background call that thought through its whole budget and wrote nothing once more with thinking off, and counts both calls", async () => {
    const sent: Record<string, unknown>[] = [];
    // What each call answers: "thought" thinks until the limit and writes no word; "cut" writes words and is cut; "refuse" is the 400 of a model that must think.
    const answers: ("thought" | "cut" | "refuse" | "ok")[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const answer = answers.shift() ?? "ok";
      if (answer === "refuse") {
        return new Response(JSON.stringify({ error: { code: 400, message: "Reasoning is mandatory for this endpoint and cannot be disabled." } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      const chunk = (delta: unknown, reason: string | null, usage?: unknown): string =>
        `data: ${JSON.stringify({ id: "gen-1", provider: "ExampleHost", model: "m", choices: [{ index: 0, delta, finish_reason: reason }], ...(usage === undefined ? {} : { usage }) })}\n\n`;
      const spent = { prompt_tokens: 10, completion_tokens: 2, cost: 0.00001, prompt_tokens_details: { cached_tokens: 0 } };
      const said =
        answer === "thought" ? { role: "assistant", reasoning: "Let me think about every fact in turn" } : { role: "assistant", content: '{"merge":[]}' };
      const finish = answer === "thought" || answer === "cut" ? "length" : "stop";
      return new Response(`${chunk(said, null)}${chunk({}, finish, spent)}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    });
    const quiet = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const keyed = { ...env, OPENROUTER_API_KEY: "test-key", MODEL_BASE_URL: "https://openrouter.example.com/api/v1" };
    try {
      const tidy = labelModel(keyed, undefined, "background");
      if (tidy === undefined) {
        throw new Error("no model with a key");
      }
      const ask = { system: "s", user: "u", maxTokens: 600 };
      const efforts = (): string[] => sent.map((body) => (body.reasoning as { effort: string }).effort);
      // Thought through: asked again on the same model and route with thinking off and the caller's own cap; the answer costs both calls.
      answers.push("thought", "ok");
      await expect(tidy(ask)).resolves.toEqual({ text: '{"merge":[]}', costUsd: 0.00002, calls: 2, provider: "examplehost" });
      expect(efforts()).toEqual(["low", "none"]);
      expect(sent[0]).toMatchObject({ max_tokens: 1624, models: [env.BACKGROUND_MODEL_ID, env.BACKGROUND_FALLBACK_MODEL_ID] });
      expect(sent[1]).toMatchObject({
        max_tokens: 600,
        models: [env.BACKGROUND_MODEL_ID, env.BACKGROUND_FALLBACK_MODEL_ID],
        provider: { zdr: true, data_collection: "deny" },
      });
      // A reply that wrote words before it was cut is no thought-through call: one call, and the caller reads what is whole.
      answers.push("cut");
      await expect(tidy(ask)).resolves.toEqual({ costUsd: 0.00001, answered: true, partial: '{"merge":[]}', provider: "examplehost" });
      expect(sent).toHaveLength(3);
      // Thought through again, and the model will not run with thinking off: the stream asks it at low, and later calls of this model skip the second try.
      answers.push("thought", "refuse", "thought");
      await expect(tidy(ask)).resolves.toMatchObject({ answered: true, calls: 2 });
      expect(efforts().slice(3)).toEqual(["low", "none", "low"]);
      answers.push("thought");
      await expect(tidy(ask)).resolves.toMatchObject({ answered: true });
      expect(sent).toHaveLength(7);
      // A call the caller cut off is not asked again.
      const cut = new AbortController();
      cut.abort();
      const before = sent.length;
      await expect(tidy({ ...ask, signal: cut.signal })).resolves.not.toHaveProperty("text");
      expect(sent.length - before).toBeLessThanOrEqual(1);
      // A config that thinks only when asked (a turn's model, here the filing's) is one call, as before.
      const filing = labelModel(keyed);
      answers.push("thought");
      await expect(filing?.(ask)).resolves.toMatchObject({ answered: true });
      expect(sent.at(-1)).toMatchObject({ model: env.MODEL_ID, reasoning: { effort: "none" } });
      expect(answers).toEqual([]);
    } finally {
      quiet.mockRestore();
    }
  });

  it("sends feed calls to the background model with its fallback under zero retention, and turns and filing to the main model", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const chunk = (delta: unknown, reason: string | null, usage?: unknown): string =>
        `data: ${JSON.stringify({ id: "gen-1", provider: "ExampleHost", model: "m", choices: [{ index: 0, delta, finish_reason: reason }], ...(usage === undefined ? {} : { usage }) })}\n\n`;
      const spent = { prompt_tokens: 10, completion_tokens: 2, cost: 0.00001, prompt_tokens_details: { cached_tokens: 0 } };
      return new Response(`${chunk({ role: "assistant", content: "ok" }, null)}${chunk({}, "stop", spent)}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const keyed = { ...env, OPENROUTER_API_KEY: "test-key", MODEL_BASE_URL: "https://openrouter.example.com/api/v1" };
    try {
      const feed = toolModel(keyed, undefined, "background");
      const filing = labelModel(keyed);
      if (feed === undefined || filing === undefined) {
        throw new Error("no model with a key");
      }
      await expect(feed([{ role: "user", content: "plan", timestamp: 0 }], { maxTokens: 100 })).resolves.toMatchObject({ stopReason: "stop" });
      await expect(filing({ system: "s", user: "u", maxTokens: 100 })).resolves.toMatchObject({ text: "ok" });
      expect(sent[0]).toMatchObject({
        model: env.BACKGROUND_MODEL_ID,
        models: [env.BACKGROUND_MODEL_ID, env.BACKGROUND_FALLBACK_MODEL_ID],
        reasoning: { effort: "low" },
        provider: { zdr: true, data_collection: "deny", require_parameters: true, sort: "latency", preferred_min_throughput: 100 },
      });
      expect(sent[1]).toMatchObject({ model: env.MODEL_ID, provider: { data_collection: "deny", zdr: true } });
      expect(sent[1]).not.toHaveProperty("models");
      const calls = log.mock.calls
        .map(([line]) => JSON.parse(String(line)) as { event: string; purpose?: string })
        .filter((line) => line.event === "model.call");
      expect(calls.map((line) => line.purpose)).toEqual(["background", "turn"]);
      // The ideas round's calls (the background model alone, thinking off) name no fallback and ask for no reasoning; a retry runs on the same model again, with
      // the provider that served the first call left out.
      const retried = toolModel(keyed, undefined, "background", undefined, true);
      if (retried === undefined) {
        throw new Error("no model with a key");
      }
      await expect(retried([{ role: "user", content: "plan", timestamp: 0 }], { maxTokens: 100 })).resolves.toMatchObject({ stopReason: "stop" });
      await expect(retried([{ role: "user", content: "again", timestamp: 0 }], { maxTokens: 100, retry: true })).resolves.toMatchObject({ stopReason: "stop" });
      expect(sent[2]).toMatchObject({ model: env.BACKGROUND_MODEL_ID, reasoning: { effort: "none" } });
      expect(sent[2]).not.toHaveProperty("models");
      expect(sent[2]?.provider).toMatchObject({ zdr: true, data_collection: "deny", require_parameters: true });
      // the one endpoint measured to answer the model's background calls with nothing is left out of every one of them (`backgroundEndpointsToSkip`)
      expect(sent[2]?.provider).toMatchObject({ ignore: ["wafer"] });
      expect(sent[3]).toMatchObject({
        model: env.BACKGROUND_MODEL_ID,
        reasoning: { effort: "none" },
        provider: { zdr: true, data_collection: "deny", require_parameters: true, ignore: ["wafer", "examplehost"] },
      });
      expect(sent[3]).not.toHaveProperty("models");
      // Given the account's guard, the ideas round's call asks it first and books what it cost.
      const booked: number[] = [];
      const guarded = toolModel(keyed, undefined, "background", { allows: () => true, record: (usd) => booked.push(usd) }, true);
      const refused = toolModel(keyed, undefined, "background", { allows: () => false, record: (usd) => booked.push(usd) }, true);
      if (guarded === undefined || refused === undefined) {
        throw new Error("no model with a key");
      }
      await expect(guarded([{ role: "user", content: "plan", timestamp: 0 }], { maxTokens: 100 })).resolves.toMatchObject({ stopReason: "stop" });
      expect(booked).toHaveLength(1);
      const before = sent.length;
      await expect(refused([{ role: "user", content: "plan", timestamp: 0 }], { maxTokens: 100 })).resolves.toMatchObject({ stopReason: "error" });
      expect(sent).toHaveLength(before);
    } finally {
      log.mockRestore();
    }
  });
});

describe("what answers when the person's own model fails (client protocol, rule 924)", () => {
  // biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
  const Key = "sk-or-v1-EXAMPLE-0123456789abcdef";
  const Sylo = "https://sylo.example.invalid/api/v1";
  const sourceOf = (fallback: boolean) => ({
    ...env,
    OPENROUTER_API_KEY: "sylo-test-key",
    MODEL_BASE_URL: Sylo,
    own: { provider: "openrouter" as const, model: "vendor/model-one", apiKey: Key, fallback },
  });
  const reply = (): Response =>
    new Response(
      `data: ${JSON.stringify({ id: "gen-1", model: "m", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
  /** Their provider is out of credit; whatever else is asked answers. Says the address of every request. */
  function outOfCredit(): string[] {
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      urls.push(url);
      return url.startsWith("https://openrouter.ai/")
        ? new Response(JSON.stringify({ error: { code: 402, message: "Insufficient credits" } }), { status: 402 })
        : reply();
    });
    return urls;
  }
  const ask = { role: "user", content: "hi", timestamp: 0 } as const;
  const quiet = () => vi.spyOn(console, "log").mockImplementation(() => undefined);

  it("lets a turn fall back to Sylo's model while the person allows it, and not when they turned it off", async () => {
    const log = quiet();
    try {
      for (const [fallback, expected] of [
        [true, ["https://openrouter.ai/api/v1/chat/completions", `${Sylo}/chat/completions`]],
        [false, ["https://openrouter.ai/api/v1/chat/completions"]],
      ] as const) {
        const urls = outOfCredit();
        const model = turnModel(sourceOf(fallback), () => undefined, "turn", { allows: () => true, allowsOwn: () => true, record: () => undefined });
        if (model === undefined) {
          throw new Error("no model with a key");
        }
        const result = await Promise.resolve(model(undefined as never, { messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never, {})).then(
          (made) => made.result(),
        );
        expect(result.stopReason, `fallback ${fallback}`).toBe(fallback ? "stop" : "error");
        expect(urls, `fallback ${fallback}`).toEqual(expected);
        vi.restoreAllMocks();
        quiet();
      }
    } finally {
      log.mockRestore();
    }
  });

  it("never lets a label call or a tool call (a quick reply, the memory sweep, the feed) fall back, whatever the setting or the purpose it names", async () => {
    const log = quiet();
    try {
      for (const purpose of ["turn", "background"] as const) {
        const urls = outOfCredit();
        const label = labelModel(sourceOf(true), () => undefined, purpose, { allows: () => true, allowsOwn: () => true, record: () => undefined });
        await expect(label?.({ system: "s", user: "u", maxTokens: 50 })).resolves.toMatchObject({});
        const tool = toolModel(sourceOf(true), () => undefined, purpose, { allows: () => true, allowsOwn: () => true, record: () => undefined });
        await expect(tool?.([ask], { maxTokens: 50 })).resolves.toMatchObject({ stopReason: "error" });
        expect(
          urls.every((url) => url.startsWith("https://openrouter.ai/")),
          purpose,
        ).toBe(true);
        expect(urls.length, purpose).toBeGreaterThanOrEqual(2);
        vi.restoreAllMocks();
        quiet();
      }
    } finally {
      log.mockRestore();
    }
  });

  it("tells a background call's failure to their Sylo as a background one, so it says nothing in the chat", async () => {
    const log = quiet();
    try {
      outOfCredit();
      const told: unknown[] = [];
      const own = { ...sourceOf(true).own, onOutcome: (outcome: unknown) => told.push(outcome) };
      const tool = toolModel({ ...sourceOf(true), own }, () => undefined, "background", undefined);
      if (tool === undefined) {
        throw new Error("no model with a key");
      }
      await expect(tool([ask], { maxTokens: 50 })).resolves.toMatchObject({ stopReason: "error" });
      expect(told).toContainEqual({ provider: "openrouter", problem: "no_money", fellBack: false, background: true, ok: false });
    } finally {
      log.mockRestore();
    }
  });
});

// Measured 2026-11-06: Sylo's model account answered 402 to a person's turn, which waited 118 s and then said the model was unreachable. The path below is the
// real one: a person's message, the turn's own model call to the configured endpoint (answering 402 for the first model), and what the person is shown.
describe("a turn whose first model is out of credit", () => {
  it("shows the person the second model's words within seconds, with no frame waiting on a timer, and tells the error tracker once", async () => {
    const bindings = {
      ...env,
      OPENROUTER_API_KEY: "test-key",
      MODEL_BASE_URL: "https://openrouter.example.com/api/v1",
      MODEL_ID: "vendor/primary",
      TURN_FALLBACK_MODEL_ID: "vendor/second",
      SYLO_ENV: "production",
      GLITCHTIP_DSN: "https://testkey@errors.sylo.im/7",
    };
    const asked: string[] = [];
    const tracker: string[] = [];
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://errors.sylo.im/")) {
        tracker.push(String(init?.body));
        return new Response("{}", { status: 200 });
      }
      const model = (JSON.parse(String(init?.body)) as { readonly model: string }).model;
      asked.push(model);
      return model === "vendor/primary"
        ? new Response(OUT_OF_CREDIT, { status: 402, headers: { "content-type": "application/json" } })
        : new Response(TEXT_REPLY, { headers: { "content-type": "text/event-stream" } });
    });
    try {
      const commandLine = commandLineFor("local");
      const startedAt = Date.now();
      const result = await runInDurableObject(syloStub(env, "quinn-credit"), async (_instance, state) => {
        const store = new PlainStore(state.storage, "local");
        const frames: (DeltaFrame | MessageFrame | StepFrame)[] = [];
        const reports: TurnReport[] = [];
        const turns = new Turns<SyloContext>({
          transcript: store.transcript,
          queue: store.queue,
          checkpoints: store.checkpoints,
          model: () => turnModel(bindings),
          tool: () => ({
            commandLine,
            ctx: doContext({
              notesPages: undefined,
              store: { notes: commandNotesOf(store.notes, false) },
              keeping: () => store.keeping.get(),
              cards: NO_CARDS,
              clock: { now: () => 0 },
            }),
          }),
          send: (frame) => frames.push(frame),
          serialize: (task) => task(),
          turning: () => undefined,
          now: () => 5000,
          newId: () => "reply-1",
          driveAt: () => undefined,
          routeAt: () => undefined,
          ended: (report) => reports.push(report),
        });
        await store.transcript.admit({ from: "person", text: "When is the dentist?", clientMessageId: "ask-1" }, 1);
        await turns.drive({ endsAt: 5000 + 13 * 60_000, retryCount: 0 });
        await vi.waitFor(() => expect(reports).toHaveLength(1));
        return { frames, reports };
      });
      // Default limits: a model call that waited out the old minute of patience would not have come back inside this.
      expect(Date.now() - startedAt).toBeLessThan(10_000);
      expect(asked.slice(0, 2)).toEqual(["vendor/primary", "vendor/second"]);
      expect(result.reports[0]).toMatchObject({ outcome: "done", answered: true });
      const said = result.frames.flatMap((frame) => (frame.type === "message" ? [frame.text] : []));
      expect(said).toEqual(["Your dentist moved to Thursday."]);
      // The call's own log line says the second model answered and the first was refused payment: codes and a model id, nothing of the provider's words.
      const lines = logged.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(lines).toContainEqual(
        expect.objectContaining({ event: "model.call", fell_back: true, model: "vendor/second", credit_refused: true, outcome: "done" }),
      );
      expect(JSON.stringify(lines)).not.toMatch(/Insufficient|test-key/);
      await vi.waitFor(() => expect(tracker).toHaveLength(1));
      expect(tracker[0]).toContain('"error_code":"refused"');
      expect(tracker[0]).not.toMatch(/test-key|vendor\/|openrouter\.example/);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
