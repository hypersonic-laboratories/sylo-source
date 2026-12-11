// A Hub app's AI call (the apps spec, rules 17 and 18), apart from the sandbox and the desk: the typed refusals and where each comes from, the reading of an answer
// against a schema with no second try, the per-minute breaker, and the call through the real model layer (a fake provider behind `fetch`) for what is sent, to
// whom, and what is booked.
import { env } from "cloudflare:workers";
import { checkAgainst, readAppSchema } from "@sylo/protocol/client/app-schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountSpend, type AccountSpendHost } from "../account-spend.ts";
import { isResponseFormat } from "../model/request.ts";
import type { AnswerFailure, LabelAnswer } from "../note-labels.ts";
import { labelModel } from "../turn-host.ts";
import {
  AI_CALLS_A_MINUTE,
  AiMinute,
  type AppAiCall,
  type AppAiResult,
  appAiFailure,
  askApp,
  holdsSecret,
  MAX_AI_ANSWER,
  maskAppText,
  readAnswer,
  requestOf,
  secondsToDayEnd,
} from "./ai.ts";

const ask = (instruction: string, input: string, schema?: unknown): AppAiCall => {
  const read = schema === undefined ? undefined : readAppSchema(schema);
  if (read !== undefined && !read.ok) {
    throw new Error(read.problem);
  }
  return { instruction, turns: [{ role: "user", content: input }], ...(read?.ok ? { schema: read.schema } : {}) };
};

/** Three backticks, built so the source has no fence in a string. */
const FENCE = "`".repeat(3);
const PRICE = { type: "object", properties: { price: { type: "number" } } };
const failed = (failure: AnswerFailure, rest: Partial<LabelAnswer> = {}): LabelAnswer => ({ costUsd: 0, failure, ...rest });

describe("ai.typed-codes: the one place a failed call becomes a word an app is told", () => {
  const Sylo = false;
  const Own = true;
  const rows: [string, LabelAnswer, boolean, AppAiResult][] = [
    ["no model configured", failed({ code: "unconfigured" }), Sylo, { ok: false, code: "model_unavailable", counts: false, sent: false }],
    ["the account's Sparks spent on Sylo's model", failed({ code: "day_limit" }), Sylo, { ok: false, code: "out_of_sparks", counts: false, sent: false }],
    ["Sylo's provider answering 402", failed({ code: "http", status: 402 }), Sylo, { ok: false, code: "out_of_sparks", counts: false, sent: true }],
    ["the day of own-model calls spent", failed({ code: "day_limit" }), Own, { ok: false, code: "rate_limited", counts: false, sent: false }],
    [
      "a 429 with Retry-After 30",
      failed({ code: "http", status: 429, retryAfterMs: 30_000 }),
      Sylo,
      { ok: false, code: "rate_limited", retryAfter: 30, counts: false, sent: true },
    ],
    [
      "a 429 with Retry-After 1.2 s rounds up",
      failed({ code: "http", status: 429, retryAfterMs: 1200 }),
      Sylo,
      { ok: false, code: "rate_limited", retryAfter: 2, counts: false, sent: true },
    ],
    [
      "a 429 with Retry-After a week long is a day",
      failed({ code: "http", status: 429, retryAfterMs: 7 * 86_400_000 }),
      Sylo,
      { ok: false, code: "rate_limited", retryAfter: 86_400, counts: false, sent: true },
    ],
    ["a 429 that said no time", failed({ code: "http", status: 429 }), Sylo, { ok: false, code: "rate_limited", counts: false, sent: true }],
    ["Sylo's provider answering 503", failed({ code: "http", status: 503 }), Sylo, { ok: false, code: "provider_unavailable", counts: false, sent: true }],
    ["a network failure", failed({ code: "network" }), Sylo, { ok: false, code: "provider_unavailable", counts: false, sent: true }],
    ["a timeout", failed({ code: "total_timeout" }), Sylo, { ok: false, code: "provider_unavailable", counts: false, sent: true }],
    [
      "the provider's content filter",
      failed({ code: "finish_reason", refusedContent: true }),
      Sylo,
      { ok: false, code: "content_refused", counts: false, sent: true },
    ],
    ["the router's moderation refusal", failed({ code: "http", status: 403 }), Sylo, { ok: false, code: "content_refused", counts: false, sent: true }],
    ["a reply cut at the token limit", { costUsd: 0.001, answered: true, partial: "{" }, Sylo, { ok: false, code: "too_large", counts: true, sent: true }],
    ["their key refused", failed({ code: "http", status: 401, problem: "refused" }), Own, { ok: false, code: "model_unavailable", counts: false, sent: true }],
    [
      "no money at their provider",
      failed({ code: "http", status: 402, problem: "no_money" }),
      Own,
      { ok: false, code: "model_unavailable", counts: false, sent: true },
    ],
    [
      "their model not available",
      failed({ code: "http", status: 404, problem: "bad_model" }),
      Own,
      { ok: false, code: "model_unavailable", counts: false, sent: true },
    ],
    [
      "ChatGPT signed out",
      failed({ code: "http", status: 401, problem: "signed_out" }),
      Own,
      { ok: false, code: "model_unavailable", counts: false, sent: true },
    ],
    [
      "ChatGPT plan not eligible",
      failed({ code: "http", status: 403, problem: "not_eligible" }),
      Own,
      { ok: false, code: "model_unavailable", counts: false, sent: true },
    ],
    [
      "their provider rate limited",
      failed({ code: "http", status: 429, problem: "rate_limited", retryAfterMs: 5000 }),
      Own,
      { ok: false, code: "rate_limited", retryAfter: 5, counts: false, sent: true },
    ],
    ["their plan's limit", failed({ code: "http", status: 429, problem: "plan_limit" }), Own, { ok: false, code: "rate_limited", counts: false, sent: true }],
    [
      "their provider overloaded",
      failed({ code: "http", status: 529, problem: "overloaded" }),
      Own,
      { ok: false, code: "provider_unavailable", counts: false, sent: true },
    ],
    ["their provider down", failed({ code: "network", problem: "down" }), Own, { ok: false, code: "provider_unavailable", counts: false, sent: true }],
    [
      "their provider no longer offered, nothing built or sent",
      failed({ code: "request", problem: "down" }),
      Own,
      { ok: false, code: "provider_unavailable", counts: false, sent: false },
    ],
    [
      "a request that could not be built (booked as a call)",
      failed({ code: "request" }),
      Sylo,
      { ok: false, code: "provider_unavailable", counts: false, sent: true },
    ],
    ["an answer with no reason at all", { costUsd: 0 }, Sylo, { ok: false, code: "provider_unavailable", counts: false, sent: true }],
  ];

  it.each(rows)("%s", (_what, answer, own, expected) => {
    expect(appAiFailure(answer, own)).toEqual(expected);
  });

  it("carries nothing a provider or a person wrote: the result has no member but the code, the wait and whether it counts", () => {
    const words = "The model request failed with HTTP 429: sk-or-v1-SECRET quoted by upstream";
    for (const [, answer, own] of rows) {
      const result = appAiFailure({ ...answer, ...(answer.failure === undefined ? {} : { failure: { ...answer.failure } }) }, own);
      expect(Object.keys(result).every((key) => ["ok", "code", "retryAfter", "counts", "sent"].includes(key))).toBe(true);
      expect(JSON.stringify(result)).not.toContain(words);
    }
  });

  it("ai.sent: only a refusal before the request left is not sent; content_refused, provider_unavailable and a provider's rate_limited were", () => {
    for (const [what, answer, own] of rows) {
      const result = appAiFailure(answer, own);
      const neverLeft =
        answer.failure?.code === "unconfigured" ||
        answer.failure?.code === "day_limit" ||
        (answer.failure?.code === "request" && answer.failure.problem === "down");
      expect(result.sent, what).toBe(!neverLeft);
      if (["content_refused", "provider_unavailable"].includes(result.code) && !neverLeft) {
        expect(result.sent, what).toBe(true);
      }
    }
  });

  it("is a refusal for the account, never for the app, except a reply cut short", () => {
    for (const [what, answer, own] of rows) {
      const result = appAiFailure(answer, own);
      expect(result.counts, what).toBe(result.code === "too_large");
    }
  });
});

describe("ai.schema-valid and ai.schema-invalid: an answer read against the schema, once", () => {
  it("returns the parsed value of an answer that matches, bare or in one fenced block", () => {
    const schema = readAppSchema(PRICE);
    if (!schema.ok) {
      throw new Error(schema.problem);
    }
    expect(readAnswer('{"price": 12.5}', schema.schema)).toEqual({ ok: true, value: { price: 12.5 } });
    expect(readAnswer('  \n{"price":12.5}\n ', schema.schema)).toEqual({ ok: true, value: { price: 12.5 } });
    expect(readAnswer(`${FENCE}json\n{"price":12.5}\n${FENCE}`, schema.schema)).toEqual({ ok: true, value: { price: 12.5 } });
    expect(readAnswer(`${FENCE}\n{"price":12.5}\n${FENCE}`, schema.schema)).toEqual({ ok: true, value: { price: 12.5 } });
  });

  it("refuses text that is not JSON or does not match, and prose around the JSON", () => {
    const schema = readAppSchema(PRICE);
    if (!schema.ok) {
      throw new Error(schema.problem);
    }
    for (const bad of [
      '{"price":"12"}',
      "not json",
      '{"price":1,"x":2}',
      "{}",
      "",
      `${FENCE}json\n{"price":1}\n${FENCE} and more`,
      `${FENCE}json\n{"price":1}\n${FENCE}\n${FENCE}json\n{"price":2}\n${FENCE}`,
      'Here you go: {"price":1}',
      '{"price":1}{"price":2}',
      `{"price":1,"pad":"${"x".repeat(MAX_AI_ANSWER)}"}`,
    ]) {
      expect(readAnswer(bad, schema.schema), bad.slice(0, 40)).toEqual({ ok: false });
    }
  });

  it("holds a hostile answer to the schema as parsed: __proto__ is a key like any other", () => {
    const schema = readAppSchema(PRICE);
    if (!schema.ok) {
      throw new Error(schema.problem);
    }
    expect(readAnswer('{"price":1,"__proto__":{"price":2}}', schema.schema)).toEqual({ ok: false });
    expect(checkAgainst(schema.schema, JSON.parse('{"price":1}'))).toBe(true);
  });
});

describe("requestOf: what the model is sent for a call", () => {
  it("is the app's words as the system message, its turns, and the schema in the strict form: nothing else", () => {
    const sent = requestOf(ask("Find the price", "the data", PRICE));
    expect(sent).toEqual({
      system: "Find the price",
      messages: [{ role: "user", content: "the data" }],
      schema: {
        name: "app_answer",
        schema: { type: "object", properties: { price: { type: "number" } }, required: ["price"], additionalProperties: false },
      },
    });
    expect(Object.keys(sent).sort()).toEqual(["messages", "schema", "system"]);
  });

  it("sends a short word where an ask has no input, as a provider refuses an empty message", () => {
    expect(requestOf(ask("Say hi", "")).messages).toEqual([{ role: "user", content: "(none)" }]);
  });

  it("stays inside what the model layer takes on the wire for the biggest schema a call may give", () => {
    // 3 objects of 32 properties with the longest names and the smallest nodes: the bytes are mostly names, which the strict form lists twice.
    const name = (at: number) => `${"n".repeat(61)}${String(at).padStart(3, "0")}`;
    const object = (from: number) => ({
      type: "object",
      properties: Object.fromEntries(Array.from({ length: 32 }, (_, at) => [name(from + at), { type: "null" }])),
    });
    const biggest = { type: "object", properties: { a: object(0), b: object(100), c: object(200) } };
    const read = readAppSchema(biggest);
    expect(read.ok).toBe(true);
    const wire = requestOf(ask("i", "x", biggest)).schema;
    expect(isResponseFormat({ type: "json_schema", json_schema: { name: wire?.name, strict: true, schema: wire?.schema } })).toBe(true);
  });
});

describe("the per-minute breaker", () => {
  it("allows 60 calls in a sliding minute and refuses the 61st with the seconds until the oldest leaves", () => {
    const minute = new AiMinute();
    expect(AI_CALLS_A_MINUTE).toBe(60);
    const start = 1_000_000;
    for (let at = 0; at < 60; at += 1) {
      expect(minute.take("probe", start + at * 100)).toBeUndefined();
    }
    // The oldest was at `start`: at start + 10 s it leaves 50 s later.
    expect(minute.take("probe", start + 10_000)).toBe(50);
    // Another app has a minute of its own.
    expect(minute.take("other", start + 10_000)).toBeUndefined();
    // Once the oldest has left, one more is allowed.
    expect(minute.take("probe", start + 60_000)).toBeUndefined();
    expect(minute.take("probe", start + 60_000)).toBeGreaterThanOrEqual(1);
  });

  it("gives back the entry of the call that was never made, not the newest one", () => {
    const minute = new AiMinute(2, 60_000);
    expect(minute.take("probe", 0)).toBeUndefined();
    expect(minute.take("probe", 10_000)).toBeUndefined();
    expect(minute.take("probe", 20_000)).toBeGreaterThanOrEqual(1);
    // The call taken at 0 was refused before it left while a later one went on: only its own place goes, so the oldest left is the one at 10 s.
    minute.give("probe", 0);
    expect(minute.take("probe", 30_000)).toBeUndefined();
    expect(minute.take("probe", 40_000)).toBe(30);
    // Giving back a time nothing took, or one already given, changes nothing.
    minute.give("probe", 5);
    minute.give("probe", 0);
    expect(minute.take("probe", 40_000)).toBe(30);
  });

  it("says the seconds to the end of the UTC day, at least 1 and at most a day", () => {
    expect(secondsToDayEnd(Date.UTC(2026, 10, 8, 23, 59, 0))).toBe(60);
    expect(secondsToDayEnd(Date.UTC(2026, 10, 8, 0, 0, 0))).toBe(86_400);
    expect(secondsToDayEnd(Date.UTC(2026, 10, 8, 23, 59, 59, 999))).toBe(1);
  });
});

// The call through the real model layer, with a fake provider behind `fetch`.
describe("an app's AI call on the real model layer", () => {
  const Sylo = "https://sylo.example.invalid/api/v1";
  // biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
  const Key = "sk-or-v1-EXAMPLE-0123456789abcdef";
  const synthetic = { OPENROUTER_API_KEY: "sylo-test-key", MODEL_BASE_URL: Sylo };
  const own = (fallback = true) => ({ provider: "openrouter" as const, model: "vendor/own-model", apiKey: Key, fallback });
  const Fast = { maxRetries: 0, retryWindowMs: 0, retryBaseMs: 1, retryMaxDelayMs: 1 } as const;
  const signal = new AbortController().signal;

  interface Sent {
    readonly url: string;
    readonly body: { readonly messages: { readonly role: string; readonly content: unknown }[]; readonly response_format?: unknown };
  }
  const sent: Sent[] = [];

  /** An OpenRouter stream of one text reply that ends with `finish` and costs `cost`. */
  const reply = (content: string, finish = "stop", cost = 0.0004): Response => {
    const head = { id: "gen-1", provider: "ExampleHost", model: "vendor/m" };
    const chunk = (delta: unknown, reason: string | null, counted?: unknown) =>
      `data: ${JSON.stringify({ ...head, choices: [{ index: 0, delta, finish_reason: reason }], ...(counted === undefined ? {} : { usage: counted }) })}\n\n`;
    const usage = { prompt_tokens: 100, completion_tokens: 10, cost };
    return new Response(`${chunk({ role: "assistant", content }, null)}${chunk({}, finish, usage)}data: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  };
  const status = (code: number, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify({ error: { code, message: "words of the provider, never the app's" } }), { status: code, headers });

  /** The provider answers `answer(url, n)` to the nth request, and every request is kept. */
  function provider(answer: (url: string, at: number) => Response): void {
    sent.length = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      sent.push({ url, body: JSON.parse(String(init?.body)) as Sent["body"] });
      return answer(url, sent.length);
    });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  }
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const guard = (open = true) => ({ allows: () => open, allowsOwn: () => open, record: vi.fn() });

  async function run(call: AppAiCall, options: { own?: ReturnType<typeof own>; open?: boolean } = {}) {
    const source = { ...env, ...synthetic, ...(options.own === undefined ? {} : { own: options.own }) };
    const spend = guard(options.open);
    const model = labelModel(source, () => undefined, "background", spend, false, Fast);
    const result = await askApp(model, options.own !== undefined, { ...requestOf(call), system: `FRAME ${call.instruction}` }, 3000, signal);
    return { result, spend };
  }

  it('ai.schema-valid: a model answering {"price": 12.5} gives the object to the app, in one request', async () => {
    provider(() => reply('{"price": 12.5}'));
    const call = ask("Find the price", "the data", PRICE);
    const { result } = await run(call);
    expect(result).toEqual({ ok: true, text: '{"price": 12.5}' });
    expect(call.schema !== undefined && result.ok && readAnswer(result.text, call.schema)).toEqual({ ok: true, value: { price: 12.5 } });
    expect(sent).toHaveLength(1);
  });

  it("ai.schema-no-retry: an answer that does not match is not asked again, whatever it is", async () => {
    for (const bad of ['{"price":"12"}', "not json", '{"price":1,"x":2}']) {
      provider(() => reply(bad));
      const call = ask("Find the price", "the data", PRICE);
      const { result } = await run(call);
      expect(result.ok && call.schema !== undefined && readAnswer(result.text, call.schema), bad).toEqual({ ok: false });
      // The provider saw exactly one request: no repair prompt, no second call.
      expect(sent, bad).toHaveLength(1);
      vi.restoreAllMocks();
    }
  });

  it("ai.provider-schema-strict: Sylo's model gets the schema as a strict response format, and the person's own model gets none", async () => {
    provider(() => reply('{"price":1}'));
    await run(ask("Find the price", "the data", PRICE));
    expect(sent[0]?.url).toBe(`${Sylo}/chat/completions`);
    expect(sent[0]?.body.response_format).toEqual({
      type: "json_schema",
      json_schema: {
        name: "app_answer",
        strict: true,
        schema: { type: "object", properties: { price: { type: "number" } }, required: ["price"], additionalProperties: false },
      },
    });
    vi.restoreAllMocks();
    provider(() => reply('{"price":1}'));
    await run(ask("Find the price", "the data", PRICE), { own: own() });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(sent[0]?.body).not.toHaveProperty("response_format");
  });

  it("ai.chat-shape: three messages reach the provider as the frame and three turns, in order, and nothing else", async () => {
    provider(() => reply("fine"));
    const call: AppAiCall = {
      instruction: "",
      turns: [
        { role: "user", content: "one" },
        { role: "assistant", content: "two" },
        { role: "user", content: "three" },
      ],
    };
    const source = { ...env, ...synthetic };
    const model = labelModel(source, () => undefined, "background", guard(), false, Fast);
    await askApp(model, false, { ...requestOf(call), system: "THE FRAME" }, 3000, signal);
    const text = (content: unknown) => (typeof content === "string" ? content : JSON.stringify(content));
    expect(sent[0]?.body.messages.map((message) => [message.role, text(message.content)])).toEqual([
      ["system", expect.stringContaining("THE FRAME")],
      ["user", "one"],
      ["assistant", "two"],
      ["user", "three"],
    ]);
  });

  it("ai.masked: a one-time code, a card number and a token in an app's words never reach the provider, in the frame, the turns or a long text", async () => {
    provider(() => reply("fine"));
    // biome-ignore lint/security/noSecrets: made-up values for the test.
    const token = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";
    const long = `${"filler line of an ordinary page\n".repeat(700)}your verification code is 482913\n${"more\n".repeat(10)}`;
    const call: AppAiCall = {
      instruction: `Use ${token} to read it`,
      turns: [
        { role: "user", content: `card 4111 1111 1111 1111 and password: hunter2hunter2` },
        { role: "assistant", content: "ok" },
        { role: "user", content: long },
      ],
    };
    await run(call);
    const body = JSON.stringify(sent[0]?.body);
    for (const leaked of [token, "4111 1111 1111 1111", "hunter2hunter2", "482913"]) {
      expect(body).not.toContain(leaked);
    }
    // Nothing else is lost: the plain lines of the long text arrive whole.
    expect(body.match(/filler line of an ordinary page/g)?.length).toBe(700);
  });

  it("ai.masked: a text of any length is masked whole and a plain one is unchanged", () => {
    expect(maskAppText("A plain note about lunch.")).toBe("A plain note about lunch.");
    const big = `${"a ".repeat(20_000)}\nyour login code is 123456\n${"b ".repeat(20_000)}`;
    const out = maskAppText(big);
    expect(out).not.toContain("123456");
    expect(out.length).toBeGreaterThanOrEqual(big.length - 10);
  });

  it("ai.no-context: a request holds the app's words and nothing of the person, whatever the Sylo remembers", async () => {
    provider(() => reply("fine"));
    const canary = "the person's secret canary fact";
    const call = ask("Summarize", "the notes");
    await run(call);
    const body = JSON.stringify(sent[0]?.body);
    expect(body).not.toContain(canary);
    expect(sent[0]?.body.messages).toHaveLength(2);
    expect(sent[0]?.body).not.toHaveProperty("tools");
  });

  it("ai.model-follows-choice: Sylo's model is called for a person on Sylo's, their own provider for a person on their key, and the app's arguments change neither", async () => {
    provider(() => reply("ok"));
    await run(ask("i", "x"));
    await run(ask("i", "x"), { own: own(false) });
    expect(sent.map((each) => each.url)).toEqual([`${Sylo}/chat/completions`, "https://openrouter.ai/api/v1/chat/completions"]);
    // An app's call has no argument that names a model, a provider or a temperature: the request type has none.
    expect(Object.keys(requestOf(ask("i", "x"))).sort()).toEqual(["messages", "system"]);
  });

  it("ai.no-fallback: their own model refusing its key tells the app model_unavailable, asks nothing of Sylo's model and books no dollars", async () => {
    provider((url) => (url.startsWith("https://openrouter.ai/") ? status(401) : reply("from Sylo's model")));
    const { result, spend } = await run(ask("i", "x"), { own: own(true) });
    expect(result).toEqual({ ok: false, code: "model_unavailable", counts: false, sent: true });
    expect(sent.every((each) => each.url.startsWith("https://openrouter.ai/"))).toBe(true);
    for (const [usd] of spend.record.mock.calls as [number][]) {
      expect(usd).toBe(0);
    }
  });

  it("ai.typed-codes: the real layer's failures reach the app as the words of the table", async () => {
    const cases: [string, () => Response, boolean, AppAiResult][] = [
      ["402 on Sylo's account", () => status(402), false, { ok: false, code: "out_of_sparks", counts: false, sent: true }],
      ["429 on Sylo's account", () => status(429), false, { ok: false, code: "rate_limited", counts: false, sent: true }],
      ["503 on Sylo's account", () => status(503), false, { ok: false, code: "provider_unavailable", counts: false, sent: true }],
      ["a content filter", () => reply("", "content_filter"), false, { ok: false, code: "content_refused", counts: false, sent: true }],
      ["a reply cut at the limit", () => reply('{"price":', "length"), false, { ok: false, code: "too_large", counts: true, sent: true }],
      ["their provider's 429", () => status(429), true, { ok: false, code: "rate_limited", counts: false, sent: true }],
      ["their provider's 503", () => status(503), true, { ok: false, code: "provider_unavailable", counts: false, sent: true }],
      ["their key refused", () => status(401), true, { ok: false, code: "model_unavailable", counts: false, sent: true }],
      ["their balance empty", () => status(402), true, { ok: false, code: "model_unavailable", counts: false, sent: true }],
    ];
    for (const [what, answer, ownModel, expected] of cases) {
      provider(() => answer());
      const { result } = await run(ask("i", "x"), ownModel ? { own: own(false) } : {});
      expect(result, what).toMatchObject(expected);
      expect(JSON.stringify(result), what).not.toContain("words of the provider");
      vi.restoreAllMocks();
    }
  });

  it("ai.typed-codes: a day whose Sparks are spent leaves nothing, and says out_of_sparks (own model: rate_limited)", async () => {
    provider(() => reply("never asked"));
    const spent = await run(ask("i", "x"), { open: false });
    expect(spent.result).toEqual({ ok: false, code: "out_of_sparks", counts: false, sent: false });
    const ownSpent = await run(ask("i", "x"), { open: false, own: own(false) });
    expect(ownSpent.result).toEqual({ ok: false, code: "rate_limited", counts: false, sent: false });
    expect(sent).toEqual([]);
    // A refusal before the request left books nothing.
    expect(spent.spend.record).not.toHaveBeenCalled();
  });

  it("ai.typed-codes: no model configured is model_unavailable, with no request", async () => {
    provider(() => reply("x"));
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const model = labelModel({ ...env, OPENROUTER_API_KEY: undefined } as never, () => undefined, "background", guard(), false, Fast);
    expect(model).toBeUndefined();
    await expect(askApp(model, false, requestOf(ask("i", "x")), 3000, signal)).resolves.toEqual({
      ok: false,
      code: "model_unavailable",
      counts: false,
      sent: false,
    });
    expect(sent).toEqual([]);
  });

  it("sparks.apps-booked: an ask and a chat on Sylo's model book under the app, and on an own model each books no dollars and one call", async () => {
    const values = new Map<string, unknown>();
    const spend = new AccountSpend({
      storage: {
        kv: {
          get: (key: string) => values.get(key),
          put: (key: string, value: unknown) => void values.set(key, value),
          delete: (key: string) => values.delete(key),
        },
      } as unknown as AccountSpendHost["storage"],
      now: () => Date.UTC(2026, 10, 8, 12),
      ceiling: () => ({ usd: 1, calls: 100 }),
      plan: () => ({ id: "free", sparksPerWeek: 1e15 }),
      log: () => undefined,
      alert: () => undefined,
      wakeAt: () => undefined,
      changed: () => undefined,
    });
    const chat: AppAiCall = { instruction: "", turns: [{ role: "user", content: "one" }] };
    provider(() => reply("fine", "stop", 0.002));
    const booked = (source: object) =>
      labelModel({ ...env, ...synthetic, ...source }, () => undefined, "background", spend.booker("meeting-notes")("other"), false, Fast);
    await askApp(booked({}), false, requestOf(ask("i", "x")), 3000, signal);
    await askApp(booked({}), false, requestOf(chat), 3000, signal);
    const { apps } = spend.split();
    expect(apps.map((each) => each.app)).toEqual(["meeting-notes"]);
    expect(spend.today()).toMatchObject({ usd: 0.004, calls: 2 });
    expect(spend.appSparks("meeting-notes").today).toBeGreaterThan(0);
    const before = spend.today();
    await askApp(booked({ own: own(false) }), true, requestOf(ask("i", "x")), 3000, signal);
    await askApp(booked({ own: own(false) }), true, requestOf(chat), 3000, signal);
    expect(spend.today().usd).toBe(before.usd);
    expect(spend.today().calls).toBe(before.calls + 2);
  });
});

describe("holdsSecret: an app's key never goes to a provider", () => {
  const request = requestOf(ask("Be brief.", "my token is sk-ant-oat01-SECRETSECRET today"));
  it("finds a key in the instruction or any turn, and ignores a value too short to be a token", () => {
    expect(holdsSecret(request, ["sk-ant-oat01-SECRETSECRET"])).toBe(true);
    expect(holdsSecret(requestOf(ask("use sk-ant-oat01-SECRETSECRET", "hi")), ["sk-ant-oat01-SECRETSECRET"])).toBe(true);
    expect(holdsSecret(request, ["nothing-like-it", "ab"])).toBe(false);
    expect(holdsSecret(request, [])).toBe(false);
  });
});
