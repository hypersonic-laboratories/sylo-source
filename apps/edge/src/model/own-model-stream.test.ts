// A call on the person's own model (client protocol, rules 900 to 909): where it goes, what it is shaped as, how its failures are told and answered by
// Sylo's model, and what it books. The provider's replies are scripted: no network, and every key is a made-up string.
import { UNCENSORED_TERMS_SINCE } from "@sylo/protocol/client/uncensored";
import { describe, expect, it } from "vitest";
import { ModelConfig, type ModelSource, readModelConfig } from "./config.ts";
import type { AssistantMessage, Transcript } from "./contract.ts";
import { ModelEventStream } from "./event-stream.ts";
import { CUT_OFF, ERROR_AFTER_CONTENT, OUT_OF_CREDIT, RATE_LIMITED, TEXT_REPLY } from "./openrouter-fixtures.ts";
import type { FetchFn } from "./request.ts";
import type { SpendGuard } from "./spend.ts";
import { createModelStreamFn, type ModelCallReport, type ModelLimits } from "./stream-fn.ts";
import { uncensoredConfig } from "./uncensored.ts";

// biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
const KEY = "sk-or-v1-EXAMPLE-0123456789abcdef";
const SYLO_URL = "https://sylo.example.invalid/api/v1";
const FAST: Partial<ModelLimits> = {
  connectMs: 300,
  firstTokenMs: 300,
  totalMs: 3_000,
  retryBaseMs: 1,
  retryMaxDelayMs: 50,
  retryWindowMs: 0,
  turnWaitsMs: [],
};

const transcript: Transcript = {
  messages: [
    { role: "system", content: "You are the person's Sylo.", timestamp: 0 },
    { role: "user", content: "When is the dentist?", timestamp: 1 },
  ],
};

function source(own: Partial<NonNullable<ModelSource["own"]>> = {}): ModelSource {
  return {
    MODEL_ID: "deepseek/deepseek-v4.1-flash",
    MODEL_BASE_URL: SYLO_URL,
    OPENROUTER_API_KEY: "sylo-test-key",
    own: { provider: "openrouter", model: "vendor/model-one", apiKey: KEY, fallback: true, ...own },
  };
}

interface Sent {
  readonly url: string;
  readonly authorization: string | null;
  readonly body: Record<string, unknown>;
}

type Reply = () => Response;
const encoder = new TextEncoder();
const stream =
  (text: string): Reply =>
  () =>
    new Response(encoder.encode(text), { headers: { "content-type": "text/event-stream" } });
const json =
  (status: number, body: string, headers: Record<string, string> = {}): Reply =>
  () =>
    new Response(body, { status, headers });

function scripted(...replies: Reply[]): { fetch: FetchFn; sent: Sent[] } {
  const sent: Sent[] = [];
  const send: FetchFn = (url, init) => {
    sent.push({ url, authorization: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
    const reply = replies[sent.length - 1];
    return reply === undefined ? Promise.reject(new Error("unexpected request")) : Promise.resolve(reply());
  };
  return { fetch: send, sent };
}

interface Booking {
  usd: number;
  calls: number;
}

function guard(over: Partial<{ allows: boolean; allowsOwn: boolean }> = {}): SpendGuard & { readonly booked: Booking[] } {
  const booked: Booking[] = [];
  return {
    booked,
    allows: () => over.allows ?? true,
    allowsOwn: () => over.allowsOwn ?? true,
    record: (usd, calls = 1) => {
      booked.push({ usd, calls });
    },
  };
}

async function call(
  env: ModelSource,
  send: FetchFn,
  spend: SpendGuard | undefined = undefined,
  purpose: "turn" | "background" = "turn",
  options: { reasoning?: "low"; maxTokens?: number } = {},
  // A reply to the person, which may fall back to Sylo's model; a background or helper call (`false`) never does (rule 924).
  asReply = true,
): Promise<{ message: AssistantMessage; report: ModelCallReport | undefined }> {
  const reports: ModelCallReport[] = [];
  const streamFn = createModelStreamFn({
    config: readModelConfig(env, purpose, false, asReply),
    newStream: () => new ModelEventStream(),
    fetch: send,
    limits: FAST,
    onCallEnd: (report) => reports.push(report),
    guard: spend,
  });
  const reply = streamFn(undefined, transcript, { temperature: 0.4, maxTokens: 200, ...options });
  return { message: await reply.result(), report: reports[0] };
}

describe("a call on the person's own model", () => {
  it("goes to the provider's fixed address with their key, privacy routing kept, and books no Sparks but one call", async () => {
    const { fetch: send, sent } = scripted(stream(TEXT_REPLY));
    const spend = guard();
    const { message, report } = await call(source(), send, spend);
    expect(message.stopReason).toBe("stop");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(sent[0]?.authorization).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.body.model).toBe("vendor/model-one");
    expect(sent[0]?.body.provider).toMatchObject({ zdr: true, data_collection: "deny" });
    expect(spend.booked).toEqual([{ usd: 0, calls: 1 }]);
    expect(report?.own).toEqual({ provider: "openrouter", fellBack: false, ok: true });
  });

  it("is never sent anywhere else: the address is the provider's, whatever the deployment's base address is", () => {
    const config = readModelConfig(source());
    expect(config.chatCompletionsUrl).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(readModelConfig(source({ provider: "openai" })).chatCompletionsUrl).toBe("https://api.openai.com/v1/chat/completions");
    expect(readModelConfig(source({ provider: "google" })).chatCompletionsUrl).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(readModelConfig(source({ provider: "xai" })).chatCompletionsUrl).toBe("https://api.x.ai/v1/chat/completions");
    expect(readModelConfig(source({ provider: "anthropic" })).chatCompletionsUrl).toBe("https://api.anthropic.com/v1/messages");
    expect(readModelConfig({ ...source(), own: undefined }).chatCompletionsUrl).toBe(`${SYLO_URL}/chat/completions`);
  });

  it("is shaped for OpenAI: no OpenRouter members, max_completion_tokens and no temperature on a reasoning model", async () => {
    const { fetch: send, sent } = scripted(stream(TEXT_REPLY));
    await call(source({ provider: "openai", model: "gpt-6.1-sol" }), send);
    const body = sent[0]?.body ?? {};
    expect(sent[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
    for (const member of ["provider", "models", "reasoning", "max_tokens", "temperature", "user", "session_id"]) {
      expect(body, member).not.toHaveProperty(member);
    }
    expect(body.max_completion_tokens).toBe(200);
  });

  it("keeps the temperature on a model that takes one, and shapes Google's the same way", async () => {
    const { fetch: send, sent } = scripted(stream(TEXT_REPLY));
    await call(source({ provider: "google", model: "gemini-9-flash" }), send);
    expect(sent[0]?.body).toMatchObject({ model: "gemini-9-flash", max_tokens: 200, temperature: 0.4 });
    expect(sent[0]?.body).not.toHaveProperty("provider");
  });

  it("puts a cache breakpoint after the system prompt for a Claude model through OpenRouter, and not for another", async () => {
    const claude = scripted(stream(TEXT_REPLY));
    await call(source({ model: "anthropic/claude-example" }), claude.fetch);
    const messages = claude.sent[0]?.body.messages as { role: string; content: unknown }[];
    expect(messages[0]).toEqual({ role: "system", content: [{ type: "text", text: "You are the person's Sylo.", cache_control: { type: "ephemeral" } }] });
    expect(messages[1]).toEqual({ role: "user", content: "When is the dentist?" });
    const other = scripted(stream(TEXT_REPLY));
    await call(source({ model: "vendor/model-one" }), other.fetch);
    const sentMessages = (other.sent[0]?.body.messages ?? []) as { content: unknown }[];
    expect(sentMessages[0]?.content).toBe("You are the person's Sylo.");
  });

  it("answers an account out of money with Sylo's model in its place, once, and says why", async () => {
    const { fetch: send, sent } = scripted(json(402, OUT_OF_CREDIT), stream(TEXT_REPLY));
    const spend = guard();
    const { message, report } = await call(source(), send, spend);
    expect(message.stopReason).toBe("stop");
    expect(sent.map((request) => request.url)).toEqual(["https://openrouter.ai/api/v1/chat/completions", `${SYLO_URL}/chat/completions`]);
    expect(sent[1]?.authorization).toBe("Bearer sylo-test-key");
    expect(sent[1]?.body.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(report?.own).toEqual({ provider: "openrouter", problem: "no_money", fellBack: true, ok: false });
    expect(spend.booked).toHaveLength(1);
    expect(spend.booked[0]?.usd).toBeGreaterThan(0);
  });

  it("keeps what the provider said out of the reply when Sylo's model answers in its place", async () => {
    const quoted = JSON.stringify({ error: { code: 401, message: `Incorrect API key provided: ${KEY}` } });
    const { fetch: send, sent } = scripted(json(401, quoted), stream(TEXT_REPLY));
    const { message, report } = await call(source(), send, guard());
    expect(message.stopReason).toBe("stop");
    expect(sent).toHaveLength(2);
    expect(report?.own).toEqual({ provider: "openrouter", problem: "refused", fellBack: true, ok: false });
    expect(JSON.stringify(message)).not.toContain(KEY);
  });

  it("gives a person who turned the fallback off the failure and its reason, and sends their words to no provider of Sylo's", async () => {
    const { fetch: send, sent } = scripted(json(402, OUT_OF_CREDIT), stream(TEXT_REPLY));
    const spend = guard();
    const { message, report } = await call(source({ fallback: false }), send, spend);
    expect(message.stopReason).toBe("error");
    expect(message.rawStopReason).toBe("problem:no_money");
    expect(sent.map((request) => request.url)).toEqual(["https://openrouter.ai/api/v1/chat/completions"]);
    expect(report?.own).toEqual({ provider: "openrouter", problem: "no_money", fellBack: false, ok: false });
    // The own-key call books one call and no Sparks; nothing is booked for a call to Sylo's model that was never made.
    expect(spend.booked).toEqual([{ usd: 0, calls: 1 }]);
  });

  it("never falls back for a background or helper call, whatever the setting, and tells the report so", async () => {
    for (const fallback of [true, false]) {
      const { fetch: send, sent } = scripted(json(402, OUT_OF_CREDIT), stream(TEXT_REPLY));
      const spend = guard();
      const { message, report } = await call(source({ fallback }), send, spend, "turn", {}, false);
      expect(message.stopReason, `fallback ${fallback}`).toBe("error");
      expect(sent, `fallback ${fallback}`).toHaveLength(1);
      expect(report?.own, `fallback ${fallback}`).toEqual({ provider: "openrouter", problem: "no_money", fellBack: false, background: true, ok: false });
      expect(spend.booked, `fallback ${fallback}`).toEqual([{ usd: 0, calls: 1 }]);
    }
  });

  it("reads trouble with Sylo's own provider as unreachable, never as the person's key, money or model (E15)", async () => {
    const sylo = { ...source(), own: undefined };
    for (const [status, body] of [
      [401, "{}"],
      [402, OUT_OF_CREDIT],
      [403, '{"error":{"message":"Your account has no credits"}}'],
      [400, '{"error":{"message":"deepseek/gone is not a valid model ID","code":400}}'],
      [404, '{"error":{"message":"No endpoints found for deepseek/gone."}}'],
    ] as const) {
      const { fetch: send, sent } = scripted(json(status, body), json(status, body), json(status, body));
      const { message, report } = await call(sylo, send, guard());
      expect(message.stopReason, `HTTP ${status}`).toBe("error");
      expect(message.rawStopReason, `HTTP ${status}`).toBe("problem:down");
      // With the turn's patience off (FAST), each is asked once: how a turn waits out trouble that passes is stream-fn.test.ts's, this one reads the words.
      expect(sent, `HTTP ${status}`).toHaveLength(1);
      expect(report?.own, `HTTP ${status}`).toBeUndefined();
    }
    // What is Sylo's pace or its provider's load keeps its own words.
    const busy = scripted(...Array.from({ length: 8 }, () => json(529, "{}")));
    expect((await call(sylo, busy.fetch, guard())).message.rawStopReason).toBe("problem:overloaded");
  });

  it("reads trouble with the Uncensored provider as it is: a 402 is out of credits and a 401 a refused key", async () => {
    const env = {
      SYLO_ENV: "staging",
      UNCENSORED_MODEL_ID: "deepseek-v4.1-flash-1017-uncensored",
      UNCENSORED_API_KEY: "key-not-real",
      UNCENSORED_DEV_ACCOUNTS: "dev-1",
    };
    const answer = uncensoredConfig(
      env,
      { id: "dev-1", modeCarriesIt: true, on: true, accepted: { termsVersion: UNCENSORED_TERMS_SINCE, at: 1 } },
      { store: false, country: "US" },
    );
    if (!answer.ok) {
      throw new Error(answer.refused);
    }
    for (const [status, problem] of [
      [402, "no_money"],
      [401, "refused"],
    ] as const) {
      const { fetch: send } = scripted(json(status, "{}"), json(status, "{}"), json(status, "{}"));
      const streamFn = createModelStreamFn({ config: answer.config, newStream: () => new ModelEventStream(), fetch: send, limits: FAST, guard: guard() });
      const message = await streamFn(undefined, transcript, {}).result();
      expect(message.rawStopReason, `HTTP ${status}`).toBe(`problem:${problem}`);
    }
  });

  it("keeps the minute of patience for Sylo's own model: the person's own trouble is answered by Sylo's model soon (rule 903)", async () => {
    const { fetch: send, sent } = scripted(json(503, "{}"), json(503, "{}"), json(503, "{}"), stream(TEXT_REPLY));
    const reports: ModelCallReport[] = [];
    const streamFn = createModelStreamFn({
      config: readModelConfig(source(), "turn", false, true),
      newStream: () => new ModelEventStream(),
      fetch: send,
      limits: { ...FAST, retryWindowMs: 2_000 },
      onCallEnd: (report) => reports.push(report),
      guard: guard(),
    });
    const message = await streamFn(undefined, transcript, {}).result();
    expect(message.stopReason).toBe("stop");
    expect(sent.map((each) => each.authorization)).toEqual([`Bearer ${KEY}`, `Bearer ${KEY}`, `Bearer ${KEY}`, "Bearer sylo-test-key"]);
    expect(reports[0]?.own).toMatchObject({ problem: "down", fellBack: true });
  });

  it("walks the whole chain for a turn: the person's model, Sylo's, then Sylo's second model, each only once nothing was shown", async () => {
    const { fetch: send, sent } = scripted(json(401, "{}"), json(402, OUT_OF_CREDIT), stream(TEXT_REPLY));
    const reports: ModelCallReport[] = [];
    const streamFn = createModelStreamFn({
      config: readModelConfig({ ...source(), TURN_FALLBACK_MODEL_ID: "openai/gpt-oss-120b" }, "turn", false, true),
      newStream: () => new ModelEventStream(),
      fetch: send,
      limits: { ...FAST, retryWindowMs: 2_000 },
      onCallEnd: (report) => reports.push(report),
      guard: guard(),
    });
    const message = await streamFn(undefined, transcript, {}).result();
    expect(message.stopReason).toBe("stop");
    expect(sent.map((each) => each.authorization)).toEqual([`Bearer ${KEY}`, "Bearer sylo-test-key", "Bearer sylo-test-key"]);
    expect(sent.map((each) => each.body.model)).toEqual(["vendor/model-one", "deepseek/deepseek-v4.1-flash", "openai/gpt-oss-120b"]);
    expect(reports[0]).toMatchObject({ outcome: "done", fellBack: true, model: "openai/gpt-oss-120b", creditRefused: true });
    expect(reports[0]?.own).toMatchObject({ fellBack: true });
  });

  it("never reaches Sylo's models for a person who turned the fallback off, whatever Sylo's second model is", async () => {
    const { fetch: send, sent } = scripted(json(401, "{}"), stream(TEXT_REPLY));
    const { message, report } = await call({ ...source({ fallback: false }), TURN_FALLBACK_MODEL_ID: "openai/gpt-oss-120b" }, send, guard());
    expect(message.stopReason).toBe("error");
    expect(sent).toHaveLength(1);
    expect(report?.fellBack).toBeUndefined();
  });

  it("fails a call on a provider that is no longer offered, with nothing sent anywhere and Sylo's model not asked (rule 924)", async () => {
    const { fetch: send, sent } = scripted(stream(TEXT_REPLY));
    const { message, report } = await call(source({ apiKey: "", fallback: false, unoffered: true }), send, guard());
    expect(message.stopReason).toBe("error");
    expect(message.rawStopReason).toBe("problem:down");
    expect(sent).toHaveLength(0);
    expect(report?.own).toEqual({ provider: "openrouter", problem: "down", fellBack: false, ok: false });
  });

  it("holds a reply to the model's own limit when the list gave one, and to a safe figure at Anthropic when it did not (M2)", async () => {
    const limited = scripted(stream(TEXT_REPLY));
    await call(source({ provider: "openrouter", maxOutput: 100 }), limited.fetch, undefined, "turn", { maxTokens: 16_384 });
    expect(limited.sent[0]?.body.max_tokens).toBe(100);
    const unknown = scripted(stream(TEXT_REPLY));
    await call(source({ provider: "anthropic", model: "claude-example" }), unknown.fetch, undefined, "turn", { maxTokens: 16_384 });
    expect(unknown.sent[0]?.body.max_tokens).toBe(8_192);
    const known = scripted(stream(TEXT_REPLY));
    await call(source({ provider: "anthropic", model: "claude-example", maxOutput: 64_000 }), known.fetch, undefined, "turn", { maxTokens: 16_384 });
    expect(known.sent[0]?.body.max_tokens).toBe(16_384);
  });

  it("fails in words of ours, with the kind, when Sylo's model cannot answer in its place (no Sparks left)", async () => {
    const quoted = JSON.stringify({ error: { code: 401, message: `Incorrect API key provided: ${KEY}` } });
    const { fetch: send, sent } = scripted(json(401, quoted));
    const { message, report } = await call(source(), send, guard({ allows: false }));
    expect(message.stopReason).toBe("error");
    expect(sent).toHaveLength(1);
    expect(report?.own).toEqual({ provider: "openrouter", problem: "refused", fellBack: false, ok: false });
    expect(JSON.stringify(message)).not.toContain(KEY);
    expect(JSON.stringify(message)).not.toContain("Incorrect API key");
    expect(message.errorMessage).toBe("Your own model's provider answered HTTP 401");
    expect(message.rawStopReason).toBe("problem:refused");
  });

  it("never asks again after a refusal or an empty account", async () => {
    for (const [status, reply] of [
      [401, "{}"],
      [402, OUT_OF_CREDIT],
    ] as const) {
      const { fetch: send, sent } = scripted(json(status, reply));
      await call(source(), send, guard({ allows: false }));
      expect(sent, `HTTP ${status}`).toHaveLength(1);
    }
  });

  it("tries a rate limit again, and falls back once the tries are used", async () => {
    const limited = json(429, RATE_LIMITED, { "retry-after-ms": "1" });
    const { fetch: send, sent } = scripted(limited, limited, limited, stream(TEXT_REPLY));
    const { report } = await call(source(), send, guard());
    expect(sent.map((request) => new URL(request.url).host)).toEqual(["openrouter.ai", "openrouter.ai", "openrouter.ai", "sylo.example.invalid"]);
    expect(report?.own).toEqual({ provider: "openrouter", problem: "rate_limited", fellBack: true, ok: false });
  });

  it("reads a 429 that says the account has no credit as out of money, not as a rate limit", async () => {
    const { fetch: send, sent } = scripted(
      json(
        429,
        JSON.stringify({ error: { code: "insufficient_quota", message: "You exceeded your current quota, please check your plan and billing details" } }),
      ),
    );
    const { report } = await call(source(), send, guard({ allows: false }));
    expect(sent).toHaveLength(1);
    expect(report?.own?.problem).toBe("no_money");
  });

  it("tells a provider that is down, a stream that never came and a network that failed as down", async () => {
    const nobody = guard({ allows: false });
    const { fetch: down } = scripted(json(503, "{}"), json(503, "{}"), json(503, "{}"));
    expect((await call(source(), down, nobody)).report?.own?.problem).toBe("down");
    const { fetch: busy } = scripted(json(529, "{}"), json(529, "{}"), json(529, "{}"));
    expect((await call(source(), busy, nobody)).report?.own?.problem).toBe("overloaded");
    const lost: FetchFn = () => Promise.reject(new TypeError("Network connection lost."));
    expect((await call(source(), lost, nobody)).report?.own?.problem).toBe("down");
  });

  it("does not answer in Sylo's place when Sparks are spent, or when a reply had already begun", async () => {
    const spent = scripted(json(402, OUT_OF_CREDIT));
    const { message, report } = await call(source(), spent.fetch, guard({ allows: false }));
    expect(message.stopReason).toBe("error");
    expect(spent.sent).toHaveLength(1);
    expect(report?.own).toEqual({ provider: "openrouter", problem: "no_money", fellBack: false, ok: false });

    const begun = scripted(stream(ERROR_AFTER_CONTENT), stream(TEXT_REPLY));
    await call(source(), begun.fetch, guard());
    expect(begun.sent).toHaveLength(1);
    const cut = scripted(stream(CUT_OFF), stream(TEXT_REPLY));
    await call(source(), cut.fetch, guard());
    expect(cut.sent).toHaveLength(1);
  });

  it("is held to the day's calls and not to its Sparks", async () => {
    const full = scripted(stream(TEXT_REPLY));
    const none = await call(source(), full.fetch, guard({ allows: false, allowsOwn: true }));
    expect(none.message.stopReason).toBe("stop");
    const capped = scripted(stream(TEXT_REPLY));
    const stopped = await call(source(), capped.fetch, guard({ allows: true, allowsOwn: false }));
    expect(stopped.message.stopReason).toBe("error");
    expect(capped.sent).toHaveLength(0);
    expect(stopped.report?.errorCode).toBe("day_limit");
  });

  it("asks again at low effort of a model that will not run without thinking", async () => {
    const mandatory = json(400, JSON.stringify({ error: { message: "Reasoning is mandatory for this endpoint and cannot be disabled." } }));
    const { fetch: send, sent } = scripted(mandatory, stream(TEXT_REPLY));
    const { message } = await call(source(), send);
    expect(message.stopReason).toBe("stop");
    expect(sent[0]?.body.reasoning).toEqual({ effort: "none" });
    expect(sent[1]?.body.reasoning).toEqual({ effort: "low" });
  });

  it("runs a background call under a turn's limits and routing, with no second model listed", async () => {
    const { fetch: send, sent } = scripted(stream(TEXT_REPLY));
    const env = { ...source(), BACKGROUND_MODEL_ID: "deepseek/deepseek-v4.1-flash-1017", BACKGROUND_FALLBACK_MODEL_ID: "openai/gpt-oss-120b" };
    await call(env, send, undefined, "background");
    expect(sent[0]?.body).not.toHaveProperty("models");
    expect(sent[0]?.body.provider).not.toHaveProperty("sort");
  });

  it("keeps nothing of what the provider said inside its stream, which can quote the key", async () => {
    const quoted = ERROR_AFTER_CONTENT.replace("Provider disconnected", `Incorrect API key ${KEY}`);
    const { fetch: send } = scripted(stream(quoted));
    const { message } = await call(source(), send, guard({ allows: false }));
    expect(message.stopReason).toBe("error");
    expect(JSON.stringify(message)).not.toContain(KEY);
    expect(message.errorMessage ?? "").not.toContain("Incorrect API key");
  });

  it("says a call that was stopped or never made is no answer from their model", async () => {
    const { fetch: send } = scripted(json(401, "{}"));
    const { report } = await call(source(), send, guard({ allows: false }));
    expect(report?.own).toMatchObject({ problem: "refused", ok: false });
    const { fetch: ok } = scripted(stream(TEXT_REPLY));
    expect((await call(source(), ok)).report?.own).toEqual({ provider: "openrouter", fellBack: false, ok: true });
    const controller = new AbortController();
    controller.abort();
    const stoppedReports: ModelCallReport[] = [];
    const stopped = createModelStreamFn({
      config: readModelConfig(source(), "turn"),
      newStream: () => new ModelEventStream(),
      fetch: scripted(stream(TEXT_REPLY)).fetch,
      limits: FAST,
      onCallEnd: (ended) => stoppedReports.push(ended),
    });
    await stopped(undefined, transcript, { signal: controller.signal }).result();
    expect(stoppedReports[0]?.own?.ok).toBe(false);
  });

  it("sends a reasoning effort to OpenAI only for a model that reasons, and never follows a redirect", async () => {
    const { fetch: send, sent } = scripted(stream(TEXT_REPLY), stream(TEXT_REPLY));
    await call(source({ provider: "openai", model: "gpt-4.1" }), send, undefined, "turn", { reasoning: "low" });
    expect(sent[0]?.body).not.toHaveProperty("reasoning_effort");
    await call(source({ provider: "openai", model: "gpt-6.1-sol" }), send, undefined, "turn", { reasoning: "low" });
    expect(sent[1]?.body.reasoning_effort).toBe("low");
    let init: RequestInit | undefined;
    const spy: FetchFn = (_url, request) => {
      init = request;
      return Promise.resolve(stream(TEXT_REPLY)());
    };
    await call(source(), spy);
    expect(init?.redirect).toBe("manual");
  });

  it("is Sylo's own model with no choice made, and without a key in the deployment a person with theirs is still served", () => {
    expect(readModelConfig({ ...source(), own: undefined }).own).toBeUndefined();
    const bare = { own: source().own, MODEL_BASE_URL: SYLO_URL };
    const config = readModelConfig(bare, "turn", false, true);
    expect(config.own?.fallback).toBeUndefined();
    expect(config).toBeInstanceOf(ModelConfig);
  });
});
