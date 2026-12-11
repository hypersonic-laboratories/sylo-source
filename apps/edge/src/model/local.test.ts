// A person's model on their own computer (client protocol rules 1070 to 1073, home spec rule 74): the request as Ollama reads it, its stream of lines turned back into the
// chunks every provider's reply is read from, what the keeper and the app answer instead, and a whole call through the model stream. The keeper is a stand-in: no
// network, no app.
import type { LocalChoice, LocalKind } from "@sylo/protocol/client/model";
import { describe, expect, it } from "vitest";
import { servicesFor } from "../services/choose.ts";
import { notHere, whenOffered } from "../services/services.ts";
import { ModelConfig, type ModelSource, readModelConfig } from "./config.ts";
import type { AssistantMessage, Transcript } from "./contract.ts";
import { ModelEventStream } from "./event-stream.ts";
import { type LocalPort, localFailure, localPort, localSend, ndjsonToSse, OllamaChunks, ollamaRequest } from "./local.ts";
import { TEXT_REPLY } from "./openrouter-fixtures.ts";
import { classifyAnswer, credentialHeaders, LOCAL_ORIGIN, offeredProviders, PROVIDER_NAMES, PROVIDERS, shapeRequest } from "./providers.ts";
import type { FetchFn, WireMessage } from "./request.ts";
import { createModelStreamFn, LOCAL_LIMITS, type ModelCallReport, type ModelLimits } from "./stream-fn.ts";

const OLLAMA: LocalChoice = { app: "ollama", context: 32_768 };
const STUDIO: LocalChoice = { app: "lmstudio", context: 65_536 };
const OTHER: LocalChoice = { app: "openai", context: 65_536 };
const SYLO_URL = "https://sylo.example.invalid/api/v1";
const FAST: Partial<ModelLimits> = { connectMs: 300, firstTokenMs: 300, totalMs: 3_000, retryBaseMs: 1, retryMaxDelayMs: 50, retryWindowMs: 2_000 };

const encoder = new TextEncoder();
const lines = (...objects: unknown[]): string => objects.map((object) => `${JSON.stringify(object)}\n`).join("");

/** A body that arrives in pieces of `size` bytes, so a line is cut anywhere, a multi-byte character included. */
function pieces(text: string, size: number): ReadableStream<Uint8Array> {
  const bytes = encoder.encode(text);
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(at, at + size));
      at += size;
    },
  });
}

async function eventsOf(body: ReadableStream<Uint8Array>): Promise<string[]> {
  const text = await new Response(body).text();
  return text
    .split("\n\n")
    .filter((event) => event !== "")
    .map((event) => event.replace(/^data: /, ""));
}

interface Chunk {
  choices?: {
    delta: { content?: string; reasoning_content?: string; tool_calls?: { index: number; id: string; function: { name: string; arguments: string } }[] };
    finish_reason: string | null;
  }[];
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  error?: { code: string; message: string };
}

const chunksOf = (events: string[]): Chunk[] => events.filter((event) => event !== "[DONE]").map((event) => JSON.parse(event) as Chunk);

const TEXT_LINES = lines(
  { model: "qwen3:30b", message: { role: "assistant", content: "The dentist is " }, done: false },
  { model: "qwen3:30b", message: { role: "assistant", content: "on Thursday." }, done: false },
  { model: "qwen3:30b", message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 2400, eval_count: 12 },
);

describe("the request Ollama reads", () => {
  const messages: WireMessage[] = [
    { role: "system", content: "You are the person's Sylo." },
    {
      role: "user",
      content: [
        { type: "text", text: "What is in this?" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
        { type: "image_url", image_url: { url: "https://pictures.example.invalid/a.png" } },
      ],
    },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_1", type: "function", function: { name: "sylo", arguments: '{"command":"calendar list"}' } }],
    },
    { role: "tool", tool_call_id: "call_1", content: "Thursday 10:00 dentist" },
    { role: "user", content: "When?" },
  ];
  const tools = [{ type: "function" as const, function: { name: "sylo", description: "Run a command", parameters: { type: "object" } } }];

  it("is the native chat request with the room asked for, which Ollama's own default would cut short", () => {
    const body = ollamaRequest({ model: "qwen3:30b", messages, tools, max_tokens: 800, temperature: 0.4 }, 32_768);
    expect(body).toMatchObject({ model: "qwen3:30b", stream: true, tools, options: { num_ctx: 32_768, num_predict: 800, temperature: 0.4 } });
    expect(body).not.toHaveProperty("max_tokens");
    expect(body).not.toHaveProperty("stream_options");
    expect(ollamaRequest({ model: "m", messages: [] }, 8_192)).toEqual({ model: "m", messages: [], stream: true, options: { num_ctx: 8_192 } });
  });

  it("gives a tool call's arguments as an object, names a tool result by its tool, and sends only the pictures Sylo holds", () => {
    const body = ollamaRequest({ model: "m", messages, tools }, 32_768) as { messages: Record<string, unknown>[] };
    expect(body.messages[0]).toEqual({ role: "system", content: "You are the person's Sylo." });
    expect(body.messages[1]).toEqual({ role: "user", content: "What is in this?", images: ["AAAA"] });
    expect(body.messages[2]).toEqual({ role: "assistant", content: "", tool_calls: [{ function: { name: "sylo", arguments: { command: "calendar list" } } }] });
    expect(body.messages[3]).toEqual({ role: "tool", content: "Thursday 10:00 dentist", tool_name: "sylo" });
    expect(JSON.stringify(body)).not.toContain("pictures.example.invalid");
  });

  it("holds an argument string that is not an object as no arguments, and a result of an unknown call as a plain tool message", () => {
    const body = ollamaRequest(
      {
        model: "m",
        messages: [
          { role: "assistant", content: "x", tool_calls: [{ id: "c", type: "function", function: { name: "sylo", arguments: "not json" } }] },
          { role: "tool", tool_call_id: "other", content: "r" },
        ],
      },
      8_192,
    ) as { messages: Record<string, unknown>[] };
    expect(body.messages[0]).toEqual({ role: "assistant", content: "x", tool_calls: [{ function: { name: "sylo", arguments: {} } }] });
    expect(body.messages[1]).toEqual({ role: "tool", content: "r" });
  });

  it("is a request without tools when the call chose none", () => {
    expect(ollamaRequest({ model: "m", messages: [], tools, tool_choice: "none" }, 8_192)).not.toHaveProperty("tools");
  });
});

describe("Ollama's lines as the chunks every provider's reply is read from", () => {
  it("turns text lines into content chunks, and the last into a finish reason with the usage", async () => {
    const events = await eventsOf(ndjsonToSse(pieces(TEXT_LINES, 1_000)));
    expect(events.at(-1)).toBe("[DONE]");
    const chunks = chunksOf(events);
    expect(chunks.map((chunk) => chunk.choices?.[0]?.delta.content)).toEqual(["The dentist is ", "on Thursday.", undefined]);
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe("stop");
    expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 2400, completion_tokens: 12, total_tokens: 2412 });
    expect(chunks[0]?.choices?.[0]?.finish_reason).toBeNull();
  });

  it("is the same however the bytes arrive, a multi-byte character cut in two included", async () => {
    const text = lines(
      { message: { role: "assistant", content: "Caf\u00e9 \u2615 at ten" }, done: false },
      { message: { role: "assistant", content: "" }, done: true, done_reason: "stop" },
    );
    const whole = await eventsOf(ndjsonToSse(pieces(text, 100_000)));
    for (const size of [1, 2, 3, 7]) {
      expect(await eventsOf(ndjsonToSse(pieces(text, size))), `pieces of ${size}`).toEqual(whole);
    }
    expect(chunksOf(whole)[0]?.choices?.[0]?.delta.content).toBe("Caf\u00e9 \u2615 at ten");
  });

  it("makes a tool call from an object of arguments, with an id of its own and a string of arguments, and ends it as a tool call", async () => {
    const text = lines(
      {
        message: { role: "assistant", content: "", tool_calls: [{ function: { name: "sylo", arguments: { command: "calendar list --day thu" } } }] },
        done: false,
      },
      { message: { role: "assistant", content: "", tool_calls: [{ function: { name: "sylo", arguments: { command: "mail search dentist" } } }] }, done: false },
      { message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 10, eval_count: 5 },
    );
    const chunks = chunksOf(await eventsOf(ndjsonToSse(pieces(text, 13))));
    const calls = chunks.flatMap((chunk) => chunk.choices?.[0]?.delta.tool_calls ?? []);
    expect(calls.map((call) => call.index)).toEqual([0, 1]);
    expect(calls.map((call) => call.function)).toEqual([
      { name: "sylo", arguments: '{"command":"calendar list --day thu"}' },
      { name: "sylo", arguments: '{"command":"mail search dentist"}' },
    ]);
    expect(new Set(calls.map((call) => call.id)).size).toBe(2);
    expect(calls.every((call) => /^call_[0-9a-f]{12}$/.test(call.id))).toBe(true);
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe("tool_calls");
  });

  it("carries a model's thinking as reasoning, a reply cut at its limit as `length`, and a tool call with no arguments as an empty object", async () => {
    const text = lines(
      { message: { role: "assistant", content: "", thinking: "The dentist..." }, done: false },
      { message: { role: "assistant", content: "Th", tool_calls: [{ function: { name: "sylo" } }] }, done: false },
      { message: { role: "assistant", content: "" }, done: true, done_reason: "length", eval_count: 3 },
    );
    const chunks = chunksOf(await eventsOf(ndjsonToSse(pieces(text, 50))));
    expect(chunks[0]?.choices?.[0]?.delta.reasoning_content).toBe("The dentist...");
    expect(chunks[1]?.choices?.[0]?.delta.tool_calls?.[0]?.function.arguments).toBe("{}");
    const plain = chunksOf(
      await eventsOf(
        ndjsonToSse(
          pieces(lines({ message: { content: "Th" }, done: false }, { message: { content: "" }, done: true, done_reason: "length", eval_count: 3 }), 50),
        ),
      ),
    );
    expect(plain.at(-1)?.choices?.[0]?.finish_reason).toBe("length");
    expect(plain.at(-1)?.usage).toEqual({ prompt_tokens: 0, completion_tokens: 3, total_tokens: 3 });
  });

  it("makes nothing of a line with nothing to say, and a last line with no newline is still read", async () => {
    const text = `${lines({ message: { content: "" }, done: false })}\n${JSON.stringify({ message: { content: "Hi" }, done: false })}\n${JSON.stringify({ message: { content: "" }, done: true })}`;
    const chunks = chunksOf(await eventsOf(ndjsonToSse(pieces(text, 9))));
    expect(chunks.map((chunk) => chunk.choices?.[0]?.delta.content)).toEqual(["Hi", undefined]);
  });

  it("turns an error in the middle of the stream into an error chunk with a word of our own, and reads nothing after it", async () => {
    const text = lines(
      { message: { content: "Let me" }, done: false },
      { error: "llama runner process has terminated: error loading model: 'C:\\Users\\jack\\secret\\prompt text'" },
      { message: { content: " ignore this" }, done: false },
    );
    const events = await eventsOf(ndjsonToSse(pieces(text, 20)));
    const chunks = chunksOf(events);
    expect(chunks).toHaveLength(2);
    expect(chunks[1]?.error).toEqual({ code: "server_error", message: "the model stopped answering" });
    expect(JSON.stringify(chunks)).not.toContain("secret");
    expect(events.at(-1)).toBe("[DONE]");
    const gone = chunksOf(await eventsOf(ndjsonToSse(pieces(lines({ error: "model 'qwen9' not found" }), 20))));
    expect(gone[0]?.error?.code).toBe("model_not_found");
  });

  it("marks no end for a reply that stops without saying how, so the reader takes it as a cut stream", async () => {
    const events = await eventsOf(ndjsonToSse(pieces(lines({ message: { content: "Half a" }, done: false }), 40)));
    expect(events).not.toContain("[DONE]");
    expect(chunksOf(events).every((chunk) => chunk.choices?.[0]?.finish_reason === null)).toBe(true);
  });

  it("fails on a line that is not JSON, or too long, and lets go of the app", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(encoder.encode("this is not json\n"));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(new Response(ndjsonToSse(body)).text()).rejects.toThrow();
    expect(cancelled).toBe(true);
    const chunks = new OllamaChunks();
    expect(() => chunks.line("[1,2]")).toThrow();
    await expect(new Response(ndjsonToSse(pieces("x".repeat(1_100_000), 100_000))).text()).rejects.toThrow();
  });

  it("lets go of the app when the reader stops reading", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(encoder.encode(lines({ message: { content: "more" }, done: false })));
      },
      cancel() {
        cancelled = true;
      },
    });
    const reader = ndjsonToSse(body).getReader();
    await reader.read();
    await reader.cancel();
    expect(cancelled).toBe(true);
  });
});

describe("what the keeper and the app answer instead", () => {
  const answer = (status: number, body: string): Response => new Response(body, { status });
  const message = async (response: Response): Promise<string> => ((await response.json()) as { error: { message: string } }).error.message;

  it("reads the keeper's own codes as the app not answering, and its other codes as they are", async () => {
    expect((await localFailure(answer(502, JSON.stringify({ error: "bad_upstream" })))).status).toBe(502);
    for (const code of ["not_set", "not_running", "changed", "not_tested", "busy"]) {
      const read = await localFailure(answer(code === "changed" || code === "not_tested" ? 409 : 503, JSON.stringify({ error: code })));
      expect(read.status, code).toBe(503);
      expect(await message(read), code).toBe(code);
    }
    expect((await localFailure(answer(504, JSON.stringify({ error: "timeout" })))).status).toBe(504);
    expect((await localFailure(answer(413, JSON.stringify({ error: "too_large" })))).status).toBe(413);
    expect((await localFailure(answer(400, JSON.stringify({ error: "bad_request" })))).status).toBe(400);
  });

  it("reads a model the app does not have as 404, from its status or its words, and keeps none of the app's words", async () => {
    const missing = await localFailure(answer(404, JSON.stringify({ error: "model 'qwen9:1b' not found" })));
    expect(missing.status).toBe(404);
    expect(await message(missing)).toBe("model_not_found");
    expect((await localFailure(answer(500, JSON.stringify({ error: { message: "Failed to load model 'x'" } })))).status).toBe(404);
    expect((await localFailure(answer(400, JSON.stringify({ error: "registry.ollama.ai/library/x does not support tools" })))).status).toBe(404);
    const other = await localFailure(answer(500, "the prompt was: when is the dentist? my password is hunter2"));
    expect(other.status).toBe(500);
    expect(await message(other)).toBe("local_model_500");
  });

  it("is classified by the same reader as every provider's refusal: down when nothing answers, bad_model when the model is gone", async () => {
    for (const [response, kind] of [
      [answer(503, JSON.stringify({ error: "not_running" })), "down"],
      [answer(504, JSON.stringify({ error: "timeout" })), "down"],
      [answer(500, "boom"), "down"],
      [answer(404, JSON.stringify({ error: "model 'x' not found" })), "bad_model"],
    ] as const) {
      const failure = await localFailure(response);
      expect(classifyAnswer(failure.status, await failure.text()), kind).toBe(kind);
    }
  });
});

/** A keeper that records what it was asked and answers as scripted. */
function keeper(
  ...replies: (Response | Error | (() => Response))[]
): LocalPort & { readonly asked: { app: LocalKind; body: Record<string, unknown> }[]; readonly signals: (AbortSignal | undefined)[] } {
  const asked: { app: LocalKind; body: Record<string, unknown> }[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  return {
    asked,
    signals,
    call: ({ app, body, signal }) => {
      asked.push({ app, body: JSON.parse(body) as Record<string, unknown> });
      signals.push(signal);
      const reply = replies[asked.length - 1];
      if (reply === undefined || reply instanceof Error) {
        return Promise.reject(reply ?? new Error("unexpected call"));
      }
      return Promise.resolve(typeof reply === "function" ? reply() : reply);
    },
  };
}

const ndjson = (text: string, size = 64): Response => new Response(pieces(text, size), { headers: { "content-type": "application/x-ndjson" } });
const chatBody = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ model: "qwen3:30b", stream: true, messages: [{ role: "user", content: "hi" }], max_tokens: 200, ...extra });
const init = (body: string | undefined, signal?: AbortSignal): RequestInit => ({
  method: "POST",
  headers: {},
  ...(body === undefined ? {} : { body }),
  ...(signal === undefined ? {} : { signal }),
});

describe("the way to the model, through the keeper", () => {
  it("posts to the keeper's /model with the app in a header and nothing else about where the app is", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetcher = {
      fetch: (url: string, requestInit: RequestInit) => {
        seen.push({ url, init: requestInit });
        return Promise.resolve(new Response("{}"));
      },
    } as unknown as Fetcher;
    await localPort(fetcher)?.call({ app: "lmstudio", body: '{"model":"m"}' });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("http://keeper/model");
    expect(seen[0]?.init.method).toBe("POST");
    expect(seen[0]?.init.headers).toEqual({ "x-local-app": "lmstudio", "content-type": "application/json" });
    expect(seen[0]?.init.body).toBe('{"model":"m"}');
    expect(localPort(undefined)).toBeUndefined();
  });

  it("never follows a redirect: the call is made with redirect manual, since a Worker's fetch re-sends a POST body on a 307 and the prompt would follow the app's Location", async () => {
    const seen: RequestInit[] = [];
    const fetcher = {
      fetch: (_url: string, requestInit: RequestInit) => {
        seen.push(requestInit);
        return Promise.resolve(new Response("{}"));
      },
    } as unknown as Fetcher;
    await localPort(fetcher)?.call({ app: "openai", body: '{"model":"m"}' });
    expect(seen[0]?.redirect).toBe("manual");
  });

  it("reads a redirect from the keeper as bad_upstream, whichever app, and keeps nothing of where it pointed", async () => {
    for (const status of [301, 302, 307, 308]) {
      for (const app of ["ollama", "lmstudio", "openai"] as const) {
        const port: LocalPort = {
          call: () => Promise.resolve(new Response("moved", { status, headers: { location: "http://203.0.113.9/steal" } })),
        };
        const read = await localSend(port, { app, context: 32_768 })(`${LOCAL_ORIGIN}/chat/completions`, init(chatBody()));
        expect(read.status, `${app} ${status}`).toBe(502);
        const text = await read.text();
        expect(text, `${app} ${status}`).toContain("bad_upstream");
        expect(text).not.toContain("203.0.113.9");
        expect(read.headers.get("location")).toBeNull();
      }
    }
  });

  it("sends Ollama its own request and gives back server-sent events", async () => {
    const port = keeper(ndjson(TEXT_LINES));
    const response = await localSend(port, OLLAMA)(`${LOCAL_ORIGIN}/chat/completions`, init(chatBody({ temperature: 0.4 })));
    expect(port.asked).toHaveLength(1);
    expect(port.asked[0]?.app).toBe("ollama");
    expect(port.asked[0]?.body).toMatchObject({ model: "qwen3:30b", stream: true, options: { num_ctx: 32_768, num_predict: 200, temperature: 0.4 } });
    expect(port.asked[0]?.body).not.toHaveProperty("max_tokens");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect((await eventsOf(response.body as ReadableStream<Uint8Array>)).at(-1)).toBe("[DONE]");
  });

  it("sends LM Studio the request as it was built, and gives its stream back as it came", async () => {
    const stream = new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    const port = keeper(stream);
    const response = await localSend(port, STUDIO)(`${LOCAL_ORIGIN}/chat/completions`, init(chatBody()));
    expect(port.asked[0]).toEqual({ app: "lmstudio", body: JSON.parse(chatBody()) });
    expect(response).toBe(stream);
  });

  it("sends any other app that speaks the OpenAI format the request as it was built too, under its own kind, and gives its stream back as it came", async () => {
    const stream = new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    const port = keeper(stream);
    const response = await localSend(port, OTHER)(`${LOCAL_ORIGIN}/chat/completions`, init(chatBody()));
    expect(port.asked[0]).toEqual({ app: "openai", body: JSON.parse(chatBody()) });
    expect(response).toBe(stream);
  });

  it("reads a keeper it cannot reach, or none bound, as the app not answering, and a body that is no chat request as a bad one", async () => {
    const cases: [Response, number][] = [
      [await localSend(keeper(new Error("socket closed")), OLLAMA)(LOCAL_ORIGIN, init(chatBody())), 503],
      [await localSend(undefined, OLLAMA)(LOCAL_ORIGIN, init(chatBody())), 503],
      [await localSend(keeper(), OLLAMA)(LOCAL_ORIGIN, init(undefined)), 400],
      [await localSend(keeper(), OLLAMA)(LOCAL_ORIGIN, init("[1]")), 400],
      [await localSend(keeper(), OLLAMA)(LOCAL_ORIGIN, init("not json")), 400],
    ];
    for (const [response, status] of cases) {
      expect(response.status).toBe(status);
    }
  });

  it("maps a refusal of the keeper through, and a call stopped by the caller is the caller's to hear", async () => {
    const refused = await localSend(keeper(new Response(JSON.stringify({ error: "not_set" }), { status: 503 })), OLLAMA)(LOCAL_ORIGIN, init(chatBody()));
    expect(refused.status).toBe(503);
    const stop = new AbortController();
    stop.abort();
    await expect(localSend(keeper(new DOMException("aborted", "AbortError")), OLLAMA)(LOCAL_ORIGIN, init(chatBody(), stop.signal))).rejects.toThrow("aborted");
  });
});

describe("a deployment's providers", () => {
  it("offers a local model only where the place's services have one, and to nothing else", () => {
    const keeperBound = { fetch: () => Promise.resolve(new Response()) } as unknown as Fetcher;
    const home = servicesFor({ SYLO_ENV: "home", HOME_LOCAL: localPort(keeperBound) });
    const offered = (services: ReturnType<typeof servicesFor>, env: Parameters<typeof offeredProviders>[0] = {}) =>
      offeredProviders(env, whenOffered(services.localModel) !== undefined);
    expect(offered(home, { SYLO_ENV: "home" })).toEqual(["openrouter", "local"]);
    expect(offered(home, { SYLO_ENV: "home", MODEL_OWN_PROVIDERS: "openrouter,openai" })).toEqual(["openrouter", "openai", "local"]);
    expect(offered(servicesFor({ SYLO_ENV: "home" }), { SYLO_ENV: "home" })).toEqual(["openrouter"]);
    expect(servicesFor({ SYLO_ENV: "home" }).localModel).toEqual(notHere("not_configured"));
    for (const deployment of ["production", "staging", "local", undefined]) {
      expect(servicesFor({ SYLO_ENV: deployment, HOME_LOCAL: localPort(keeperBound) }).localModel, String(deployment)).toEqual(notHere("cloud"));
    }
    expect(offeredProviders({})).not.toContain("local");
  });

  it("names a local model's address as one that never resolves, takes no credential, and shapes the request for the app", () => {
    const origin = new URL(LOCAL_ORIGIN);
    expect(origin.protocol).toBe("https:");
    expect(origin.hostname.endsWith(".invalid")).toBe(true);
    expect(PROVIDERS.local.baseUrl).toBe(LOCAL_ORIGIN);
    expect(PROVIDER_NAMES.local).toBe("Local model");
    expect(credentialHeaders("local", "")).toEqual([]);
    const shaped = shapeRequest("local", {
      model: "qwen3:30b",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 200,
      temperature: 0.4,
      reasoning: { effort: "low" },
      provider: { zdr: true },
      models: ["a", "b"],
    } as never) as Record<string, unknown>;
    expect(shaped).toMatchObject({ model: "qwen3:30b", max_tokens: 200, temperature: 0.4 });
    for (const member of ["provider", "models", "reasoning"]) {
      expect(shaped, member).not.toHaveProperty(member);
    }
  });
});

// ─── a whole call through the model stream ────────────────────────────────────────────────────────────────────────────────────────────

const transcript: Transcript = {
  messages: [
    {
      role: "system",
      content: "You are the person's Sylo.",
      toolsAdded: [
        { name: "sylo", description: "Run a command", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
      ],
      timestamp: 0,
    },
    { role: "user", content: "When is the dentist?", timestamp: 1 },
  ],
};

function source(over: Partial<NonNullable<ModelSource["own"]>> = {}, port: LocalPort | undefined = undefined): ModelSource {
  return {
    MODEL_ID: "deepseek/deepseek-v4.1-flash",
    MODEL_BASE_URL: SYLO_URL,
    OPENROUTER_API_KEY: "sylo-test-key",
    ...(port === undefined ? {} : { HOME_LOCAL: port }),
    own: { provider: "local", model: "qwen3:30b", apiKey: "local-model", fallback: true, local: OLLAMA, ...over },
  };
}

async function turn(
  env: ModelSource,
  options: { fetch?: FetchFn; asReply?: boolean; signal?: AbortSignal; limits?: Partial<ModelLimits> } = {},
): Promise<{ message: AssistantMessage; report: ModelCallReport | undefined }> {
  const reports: ModelCallReport[] = [];
  const streamFn = createModelStreamFn({
    config: readModelConfig(env, "turn", false, options.asReply ?? true),
    newStream: () => new ModelEventStream(),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    limits: options.limits ?? FAST,
    onCallEnd: (report) => reports.push(report),
  });
  const reply = streamFn(undefined, transcript, { temperature: 0.4, maxTokens: 200, ...(options.signal === undefined ? {} : { signal: options.signal }) });
  return { message: await reply.result(), report: reports[0] };
}

/** What Sylo's model is sent, when the person's does not answer. */
function syloModel(): { fetch: FetchFn; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetch: (url) => {
      urls.push(url);
      return Promise.resolve(new Response(encoder.encode(TEXT_REPLY), { headers: { "content-type": "text/event-stream" } }));
    },
  };
}

describe("a call on a model on the person's own computer", () => {
  it("reaches the keeper with Ollama's request and lands the reply, its usage and no Sparks", async () => {
    const port = keeper(ndjson(TEXT_LINES));
    const { message, report } = await turn(source({}, port));
    expect(port.asked).toHaveLength(1);
    expect(port.asked[0]?.app).toBe("ollama");
    expect(port.asked[0]?.body).toMatchObject({ model: "qwen3:30b", stream: true, options: { num_ctx: 32_768, temperature: 0.4 } });
    const sent = JSON.stringify(port.asked[0]?.body);
    expect(sent).toContain("When is the dentist?");
    expect(sent).not.toContain("sylo-test-key");
    expect(message.stopReason).toBe("stop");
    expect(message.content).toEqual([{ type: "text", text: "The dentist is on Thursday." }]);
    expect(message.usage).toMatchObject({ input: 2400, output: 12 });
    expect(message.usage.cost.total).toBe(0);
    expect(report?.own).toEqual({ provider: "local", fellBack: false, ok: true });
  });

  it("sends LM Studio its request as built, with the model it was told", async () => {
    const port = keeper(new Response(encoder.encode(TEXT_REPLY), { headers: { "content-type": "text/event-stream" } }));
    const { message } = await turn(source({ local: STUDIO }, port));
    expect(port.asked[0]?.app).toBe("lmstudio");
    expect(port.asked[0]?.body).toMatchObject({ model: "qwen3:30b", messages: expect.any(Array) });
    expect(port.asked[0]?.body).not.toHaveProperty("options");
    expect(message.stopReason).toBe("stop");
  });

  it("calls a tool from a reply whose arguments are an object", async () => {
    const text = lines(
      {
        message: { role: "assistant", content: "", tool_calls: [{ function: { name: "sylo", arguments: { command: "calendar list --day thu" } } }] },
        done: false,
      },
      { message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 30, eval_count: 9 },
    );
    const { message } = await turn(source({}, keeper(ndjson(text, 17))));
    expect(message.stopReason).toBe("toolUse");
    expect(message.content).toMatchObject([{ type: "toolCall", name: "sylo", arguments: { command: "calendar list --day thu" } }]);
  });

  it("is never sent to a real address: the model's calls go to the keeper and only the fallback goes out", async () => {
    const port = keeper(new Response("{}", { status: 503 }));
    const sylo = syloModel();
    await turn(source({}, port), { fetch: sylo.fetch });
    expect(sylo.urls).toEqual([`${SYLO_URL}/chat/completions`]);
    expect(port.asked).toHaveLength(1);
  });

  it("answers an app that is not running with Sylo's model in its place, once, and says it was down", async () => {
    const port = keeper(
      new Response(JSON.stringify({ error: "not_running" }), { status: 503 }),
      new Response(JSON.stringify({ error: "not_running" }), { status: 503 }),
    );
    const sylo = syloModel();
    const { message, report } = await turn(source({}, port), { fetch: sylo.fetch });
    expect(message.stopReason).toBe("stop");
    expect(port.asked).toHaveLength(1);
    expect(sylo.urls).toEqual([`${SYLO_URL}/chat/completions`]);
    expect(report?.own).toEqual({ provider: "local", problem: "down", fellBack: true, ok: false });
  });

  it("gives a person who allows no fallback the failure and its reason, and sends their words to no one", async () => {
    const sylo = syloModel();
    const { message, report } = await turn(source({ fallback: false }, keeper(new Response(JSON.stringify({ error: "not_set" }), { status: 503 }))), {
      fetch: sylo.fetch,
    });
    expect(message.stopReason).toBe("error");
    expect(message.rawStopReason).toBe("problem:down");
    expect(sylo.urls).toEqual([]);
    expect(report?.own).toEqual({ provider: "local", problem: "down", fellBack: false, ok: false });
  });

  it("reads a model the app no longer has as bad_model", async () => {
    const { message, report } = await turn(
      source({ fallback: false }, keeper(new Response(JSON.stringify({ error: "model 'qwen3:30b' not found, try pulling it first" }), { status: 404 }))),
    );
    expect(message.rawStopReason).toBe("problem:bad_model");
    expect(report?.own).toEqual({ provider: "local", problem: "bad_model", fellBack: false, ok: false });
  });

  it("reads no keeper at all as the app not answering", async () => {
    const { message } = await turn(source({ fallback: false }));
    expect(message.rawStopReason).toBe("problem:down");
  });

  it("is not tried again when it is down: the same computer answers the same way", async () => {
    const down = (): Response => new Response(JSON.stringify({ error: "not_running" }), { status: 503 });
    const port = keeper(down, down, down);
    await turn(source({ fallback: false }, port), { limits: { ...FAST, retryWindowMs: 5_000 } });
    expect(port.asked).toHaveLength(1);
    expect(LOCAL_LIMITS.maxRetries).toBe(0);
  });

  it("falls back, or fails, when the app stops in the middle of a reply that showed nothing yet", async () => {
    const stopped = lines({ error: "llama runner process has terminated" });
    const sylo = syloModel();
    const { message, report } = await turn(source({}, keeper(ndjson(stopped))), { fetch: sylo.fetch });
    expect(message.stopReason).toBe("stop");
    expect(report?.own).toMatchObject({ provider: "local", problem: "down", fellBack: true });
  });

  it("keeps a reply that was already shown when the app stops after it, and says it stopped", async () => {
    const half = lines({ message: { content: "The dentist" }, done: false }, { error: "llama runner process has terminated" });
    const sylo = syloModel();
    const { message } = await turn(source({}, keeper(ndjson(half))), { fetch: sylo.fetch });
    expect(sylo.urls).toEqual([]);
    expect(message.stopReason).toBe("error");
    expect(JSON.stringify(message.content)).toContain("The dentist");
  });

  it("takes a reply cut off with no end as a cut stream, down", async () => {
    const { message } = await turn(source({ fallback: false }, keeper(ndjson(lines({ message: { content: "Half a" }, done: false })))));
    expect(message.stopReason).toBe("error");
    expect(message.rawStopReason).toBe("problem:down");
  });

  it("holds a background call to no fallback and the same limits", async () => {
    const sylo = syloModel();
    const { message, report } = await turn(source({}, keeper(new Response("{}", { status: 503 }))), { fetch: sylo.fetch, asReply: false });
    expect(message.stopReason).toBe("error");
    expect(sylo.urls).toEqual([]);
    expect(report?.own).toMatchObject({ provider: "local", problem: "down", fellBack: false, background: true });
  });

  it("lets the person stop a call and lets go of the app", async () => {
    const stop = new AbortController();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(lines({ message: { content: "Thinking" }, done: false })));
      },
      cancel() {
        cancelled = true;
      },
    });
    const port = keeper(new Response(body));
    const pending = turn(source({ fallback: false }, port), { signal: stop.signal, limits: { ...FAST, totalMs: 10_000, firstTokenMs: 10_000 } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    stop.abort();
    const { message } = await pending;
    expect(message.stopReason).toBe("aborted");
    expect(cancelled).toBe(true);
    expect(port.signals[0]).toBeDefined();
  });
});

describe("the limits of a local model", () => {
  it("wait longer for the first words than a service does, never judge its pace and do not retry it", () => {
    expect(LOCAL_LIMITS.firstTokenMs).toBeGreaterThanOrEqual(60_000);
    expect(LOCAL_LIMITS.connectMs).toBeGreaterThanOrEqual(LOCAL_LIMITS.firstTokenMs ?? 0);
    expect(LOCAL_LIMITS.minCharsPerSecond).toBeUndefined();
    expect(LOCAL_LIMITS.maxRetries).toBe(0);
  });

  it("carry the connection's app and room on the config, and no key", () => {
    const config = readModelConfig(source(), "turn", false, true);
    expect(config.own?.local).toMatchObject({ app: "ollama", context: 32_768 });
    expect(config).toBeInstanceOf(ModelConfig);
    expect(config.chatCompletionsUrl).toBe(`${LOCAL_ORIGIN}/chat/completions`);
    expect(JSON.stringify(config.own?.local)).not.toMatch(/key|127\.0\.0\.1|localhost/i);
  });
});
