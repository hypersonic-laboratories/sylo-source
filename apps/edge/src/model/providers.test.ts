// The provider adapters (client protocol, rules 900, 904 and 907): which providers a deployment offers, how a provider's list becomes the models a key can run,
// what a provider's refusal means, and the fast list a phone call is judged by. Lists are made up in the shape each provider documents.

import type { ModelProvider } from "@sylo/protocol/client/model";
import { describe, expect, it } from "vitest";
import { listModels, publicList, readCapped, tryModel } from "./own-check.ts";
import { ANTHROPIC, type Answer, EXPECTED, GOOGLE, OPENAI, OPENROUTER, XAI } from "./provider-fixtures.ts";
import {
  chatgptRoute,
  chatUrl,
  classifyAnswer,
  classifyStreamError,
  codeOf,
  credentialHeaders,
  isFastModel,
  offeredProviders,
  outputCap,
  outputLimits,
  PROVIDERS,
  PUBLIC_CATALOGUE_URL,
  parseModels,
  parsePublicModels,
  readAnswer,
  SAFE_ANTHROPIC_OUTPUT,
  SPOKEN_PROVIDERS,
  shapeRequest,
} from "./providers.ts";
import type { ChatRequestBody, FetchFn } from "./request.ts";

// biome-ignore lint/security/noSecrets: a name with a control character in it, not a secret.
const NAME_WITH_BELL = "Okay\u0007Name";

describe("the providers", () => {
  it("are fixed https addresses of the providers' own, with no member for a custom one", () => {
    for (const spec of Object.values(PROVIDERS)) {
      const url = new URL(spec.baseUrl);
      expect(url.protocol).toBe("https:");
      expect(url.search + url.hash + url.username + url.password).toBe("");
    }
    expect(Object.values(PROVIDERS).map((spec) => new URL(spec.baseUrl).host)).toEqual([
      "openrouter.ai",
      "api.openai.com",
      "api.anthropic.com",
      "generativelanguage.googleapis.com",
      "api.x.ai",
      "api.openai.com",
      // A model on the person's own computer: a reserved name that never resolves, which only the keeper's way takes a request to (rule 1070).
      "local.model.invalid",
    ]);
  });

  it("offer ChatGPT by the deployment's switch: on staging (the device code) and locally (the person's own device) unless off, in production only where named, the device code never in production", () => {
    expect(chatgptRoute({ SYLO_ENV: "production" })).toBeUndefined();
    expect(chatgptRoute({ SYLO_ENV: "production", MODEL_CHATGPT_LINK: "local" })).toBe("local");
    expect(chatgptRoute({ SYLO_ENV: "production", MODEL_CHATGPT_LINK: "code" })).toBeUndefined();
    expect(chatgptRoute({ SYLO_ENV: "staging" })).toBe("code");
    expect(chatgptRoute({ SYLO_ENV: "staging", MODEL_CHATGPT_LINK: "local" })).toBe("local");
    expect(chatgptRoute({ SYLO_ENV: "staging", MODEL_CHATGPT_LINK: "code" })).toBe("code");
    expect(chatgptRoute({ SYLO_ENV: "staging", MODEL_CHATGPT_LINK: "off" })).toBeUndefined();
    expect(chatgptRoute({ SYLO_ENV: "local" })).toBe("local");
    expect(chatgptRoute({})).toBeUndefined();
    // SYLO_ENV is compared exactly and fails closed: a mis-cased, padded or unknown name offers nothing, never the device code.
    for (const env of ["Staging", "STAGING", " staging", "staging ", "stagin", "prod", ""]) {
      expect(chatgptRoute({ SYLO_ENV: env }), env).toBeUndefined();
      expect(chatgptRoute({ SYLO_ENV: env, MODEL_CHATGPT_LINK: "code" }), env).toBeUndefined();
    }
    expect(offeredProviders({ SYLO_ENV: "production" })).toEqual(["openrouter"]);
    expect(offeredProviders({ SYLO_ENV: "staging", MODEL_OWN_PROVIDERS: "openai" })).toEqual(["openai", "chatgpt"]);
    expect(offeredProviders({ SYLO_ENV: "staging", MODEL_OWN_PROVIDERS: "openai,chatgpt", MODEL_CHATGPT_LINK: "off" })).toEqual(["openai"]);
  });

  it("are offered as OpenRouter alone until a deployment names more, and never a name that is not one of them", () => {
    expect(offeredProviders({})).toEqual(["openrouter"]);
    expect(offeredProviders({ MODEL_OWN_PROVIDERS: "openrouter, openai ,google" })).toEqual(["openrouter", "openai", "google"]);
    expect(offeredProviders({ MODEL_OWN_PROVIDERS: "anthropic,evil.example,xai" })).toEqual(["anthropic", "xai"]);
    expect(offeredProviders({ MODEL_OWN_PROVIDERS: "" })).toEqual([]);
    expect(SPOKEN_PROVIDERS).toContain("anthropic");
  });

  it("send a key in the header its provider reads and in no other place", () => {
    expect(credentialHeaders("openai", "k-1234567")).toEqual([["authorization", "Bearer k-1234567"]]);
    expect(credentialHeaders("xai", "k-1234567")).toEqual([["authorization", "Bearer k-1234567"]]);
    expect(credentialHeaders("anthropic", "k-1234567")).toEqual([
      ["x-api-key", "k-1234567"],
      ["anthropic-version", "2023-06-01"],
    ]);
    expect(chatUrl("anthropic")).toBe("https://api.anthropic.com/v1/messages");
    expect(chatUrl("xai")).toBe("https://api.x.ai/v1/chat/completions");
  });
});

describe("what a provider's answer means", () => {
  it("is the six kinds, by status and by what the body says of money", () => {
    expect(classifyAnswer(401, "")).toBe("refused");
    expect(classifyAnswer(403, "forbidden")).toBe("refused");
    expect(classifyAnswer(403, "Key limit exceeded (daily limit)")).toBe("no_money");
    expect(classifyAnswer(402, "")).toBe("no_money");
    expect(classifyAnswer(429, "slow down")).toBe("rate_limited");
    expect(classifyAnswer(429, "insufficient_quota")).toBe("no_money");
    expect(classifyAnswer(500, "")).toBe("down");
    expect(classifyAnswer(529, "")).toBe("overloaded");
    expect(classifyAnswer(503, "")).toBe("down");
    expect(classifyAnswer(404, "no such model")).toBe("bad_model");
    expect(classifyAnswer(200, "")).toBeUndefined();
  });

  it("is told to a device as one code each", () => {
    expect([codeOf("refused"), codeOf("no_money"), codeOf("rate_limited"), codeOf("overloaded"), codeOf("down"), codeOf("bad_model")]).toEqual([
      "key_refused",
      "no_money",
      "rate_limited",
      "overloaded",
      "provider_down",
      "bad_model",
    ]);
  });
});

describe("the models a key can run", () => {
  const listed = (id: string, extra: object = {}) => ({
    id,
    name: `Name of ${id}`,
    supported_parameters: ["tools", "temperature"],
    architecture: { output_modalities: ["text"] },
    ...extra,
  });

  it("are, at OpenRouter, those that take tools and give text, the known vendors first, the first not costly recommended", () => {
    const models = parseModels("openrouter", {
      data: [
        listed("tiny/model-a"),
        listed("openai/gpt-x-astra"),
        listed("openai/gpt-x-sol"),
        listed("vendor/no-tools", { supported_parameters: ["temperature"] }),
        listed("vendor/pictures-only", { architecture: { output_modalities: ["image"] } }),
        listed("vendor/free-one:free"),
        listed("openai/text-embedding-example"),
      ],
    });
    expect(models.map((model) => model.id)).toEqual(["openai/gpt-x-astra", "openai/gpt-x-sol", "tiny/model-a"]);
    expect(models.find((model) => model.id === "openai/gpt-x-astra")).toMatchObject({ costly: true });
    expect(models.find((model) => model.recommended === true)?.id).toBe("openai/gpt-x-sol");
    expect(models.filter((model) => model.recommended === true)).toHaveLength(1);
  });

  it("are, at OpenAI and Google, the chat families only, Google's without its models/ prefix", () => {
    expect(
      parseModels("openai", { data: [{ id: "gpt-x" }, { id: "gpt-x-realtime" }, { id: "whisper-1" }, { id: "o9-mini" }, { id: "text-embedding-3" }] }).map(
        (m) => m.id,
      ),
    ).toEqual(["gpt-x", "o9-mini"]);
    expect(
      parseModels("google", { data: [{ id: "models/gemini-9-flash" }, { id: "models/embedding-001" }, { id: "models/imagen-4" }] }).map((m) => m.id),
    ).toEqual(["gemini-9-flash"]);
  });

  it("are at most sixty, with ids and names that are safe to show", () => {
    const many = { data: Array.from({ length: 90 }, (_, at) => listed(`vendor/model-${at}`, { name: "x".repeat(300) })) };
    const models = parseModels("openrouter", many);
    expect(models).toHaveLength(60);
    expect(models.every((model) => model.name === undefined)).toBe(true);
    expect(parseModels("openrouter", { data: [listed("bad id with spaces"), listed("vendor/ok", { name: NAME_WITH_BELL })] }).map((m) => m.name)).toEqual([
      "OkayName",
    ]);
    expect(parseModels("openrouter", "not a list")).toEqual([]);
  });

  it("have a fast list for phone calls: the small and quick, never the costly", () => {
    for (const fast of ["vendor/model-flash", "gpt-x-mini", "gpt-4o-mini", "claude-haiku-x", "gpt-6-luna", "google/gemini-2.5-flash"]) {
      expect(isFastModel(fast), fast).toBe(true);
    }
    for (const slow of [
      "gpt-6-astra",
      "vendor/model-opus",
      "gpt-6.1-sol",
      "gemini-9-pro",
      "minimax/minimax-m3",
      "gemini-exp-1206",
      "google/gemini-3-deep-think",
      "o3-mini",
      "o4-mini-high",
      "reflection/beam-1.0-501b-a23b",
      "meta/llama-70b",
    ]) {
      expect(isFastModel(slow), slow).toBe(false);
    }
  });
});

describe("what a provider's refusal of a key looks like", () => {
  it("reads Google's invalid key, a 400, as a refused key and not as a bad model", () => {
    expect(classifyAnswer(400, '{"error":{"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}')).toBe("refused");
    expect(classifyAnswer(400, '{"error":{"message":"Unknown model"}}')).toBe("bad_model");
    expect(classifyAnswer(302, "")).toBe("down");
  });

  it("leaves out the batch variants of a model", () => {
    const list = {
      data: [
        { id: "vendor/model-one:batch", supported_parameters: ["tools"] },
        { id: "vendor/model-one", supported_parameters: ["tools"] },
      ],
    };
    expect(parseModels("openrouter", list).map((model) => model.id)).toEqual(["vendor/model-one"]);
  });
});

describe("the one-token check of a model", () => {
  it("asks again at low effort, with room to think, of a model that will not run without thinking", async () => {
    const bodies: Record<string, unknown>[] = [];
    const send: FetchFn = (_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return Promise.resolve(
        bodies.length === 1
          ? new Response('{"error":{"message":"Reasoning is mandatory for this endpoint and cannot be disabled."}}', { status: 400 })
          : new Response("data: [DONE]\n\n"),
      );
    };
    expect(await tryModel(send, "openrouter", "sk-or-v1-NOT-REAL-0000000", "vendor/thinker")).toBe("ok");
    expect(bodies[0]).toMatchObject({ reasoning: { effort: "none" }, max_tokens: 16_384 });
    expect(bodies[1]).toMatchObject({ reasoning: { effort: "low" } });
    expect(Number(bodies[1]?.max_tokens)).toBeGreaterThanOrEqual(1024);
  });

  it("reads any other 400 as a model that will not run", async () => {
    const send: FetchFn = () => Promise.resolve(new Response('{"error":{"message":"No such model"}}', { status: 400 }));
    expect(await tryModel(send, "openrouter", "sk-or-v1-NOT-REAL-0000000", "vendor/none")).toEqual({ ok: false, code: "bad_model" });
  });
});

describe("each provider's real error shapes are read as one of the six kinds", () => {
  const providers = { openai: OPENAI, anthropic: ANTHROPIC, google: GOOGLE, xai: XAI, openrouter: OPENROUTER } as const;
  for (const [name, answers] of Object.entries(providers)) {
    for (const [what, kind] of Object.entries(EXPECTED)) {
      it(`${name}: ${what} is ${kind}`, () => {
        const answer = (answers as Record<string, Answer>)[what];
        expect(answer, `${name} has a fixture for ${what}`).toBeDefined();
        expect(classifyAnswer(answer?.status ?? 0, answer?.body ?? "")).toBe(kind);
      });
    }
  }

  it("reads Anthropic's other ways of an empty account and Google's native wrong key", () => {
    expect(classifyAnswer(ANTHROPIC.billing.status, ANTHROPIC.billing.body)).toBe("no_money");
    expect(classifyAnswer(GOOGLE.wrongKeyNative.status, GOOGLE.wrongKeyNative.body)).toBe("refused");
  });

  it("reads an error inside a stream that had begun by its type or code", () => {
    expect(classifyStreamError("overloaded_error", "Overloaded")).toBe("overloaded");
    expect(classifyStreamError("rate_limit_error", "slow")).toBe("rate_limited");
    expect(classifyStreamError("api_error", "Internal server error")).toBe("down");
    expect(classifyStreamError("authentication_error", "invalid x-api-key")).toBe("refused");
    expect(classifyStreamError(502, "Provider returned error")).toBe("down");
    expect(classifyStreamError("something_new", "unheard of")).toBeUndefined();
  });
});

describe("the public list stands in for a provider's own", () => {
  const catalogue = {
    data: [
      { id: "anthropic/claude-sonnet-4.5", name: "Anthropic: Claude Sonnet 4.5", supported_parameters: ["tools"] },
      { id: "anthropic/claude-sonnet-4.5:batch", name: "Anthropic: Claude Sonnet 4.5 (batch)", supported_parameters: ["tools"] },
      { id: "anthropic/claude-opus-5", name: "Anthropic: Claude Opus 5", supported_parameters: ["tools"] },
      { id: "x-ai/grok-4.3", name: "SpaceXAI: Grok 4.3", supported_parameters: ["tools"] },
      { id: "openai/gpt-x", supported_parameters: ["tools"] },
      { id: "openai/gpt-no-tools", supported_parameters: ["temperature"] },
    ],
  };

  it("keeps one provider's models, in the provider's own ids, without the batch variants", () => {
    expect(parsePublicModels("anthropic", catalogue).map((model) => model.id)).toEqual(["claude-sonnet-4-5", "claude-opus-5"]);
    expect(parsePublicModels("xai", catalogue).map((model) => model.id)).toEqual(["grok-4.3"]);
    expect(parsePublicModels("openai", catalogue).map((model) => model.id)).toEqual(["gpt-x"]);
    // OpenRouter's own list is its public list, with its own ids.
    expect(parsePublicModels("openrouter", catalogue).map((model) => model.id)).toEqual([
      "anthropic/claude-sonnet-4.5",
      "anthropic/claude-opus-5",
      "x-ai/grok-4.3",
      "openai/gpt-x",
    ]);
  });

  it("puts the newest first, and starts with the balanced model of a provider rather than its smallest or its dearest", () => {
    const body = {
      data: [
        { id: "anthropic/claude-opus-5", created: 1, supported_parameters: ["tools"] },
        { id: "anthropic/claude-sonnet-5.5", created: 2, supported_parameters: ["tools"] },
        { id: "anthropic/claude-haiku-5.5", created: 3, supported_parameters: ["tools"] },
        { id: "google/gemini-3.8-flash-lite", created: 4, supported_parameters: ["tools"] },
        { id: "google/gemini-3.8-flash", created: 3, supported_parameters: ["tools"] },
        { id: "google/gemini-3.8-pro", created: 2, supported_parameters: ["tools"] },
      ],
    };
    const anthropic = parsePublicModels("anthropic", body);
    expect(anthropic.map((model) => model.id)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5"]);
    expect(anthropic.find((model) => model.recommended)?.id).toBe("claude-sonnet-5-5");
    expect(parsePublicModels("google", body).find((model) => model.recommended)?.id).toBe("gemini-3.8-flash");
  });

  it("is asked with no key, and only when the provider could not say", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    const send =
      (own: Response): FetchFn =>
      (url, init) => {
        seen.push({ url, headers: new Headers(init.headers) });
        return Promise.resolve(url.startsWith("https://openrouter.ai/api/v1/models") ? new Response(JSON.stringify(catalogue)) : own.clone());
      };
    const down = await listModels(send(new Response("{}", { status: 529 })), "anthropic", "sk-ant-NOT-REAL-0000");
    expect(down).toMatchObject({ ok: true, source: "public" });
    const publicAsk = seen.find((request) => request.url === PUBLIC_CATALOGUE_URL);
    expect(publicAsk?.headers.get("x-api-key")).toBeNull();
    expect(publicAsk?.headers.get("authorization")).toBeNull();
    seen.length = 0;
    // A refused key, an empty account and a missing model are the key's own answer: never covered by a list.
    for (const answer of [ANTHROPIC.wrongKey, ANTHROPIC.outOfCredit, ANTHROPIC.noModel]) {
      const refused = await listModels(send(new Response(answer.body, { status: answer.status })), "anthropic", "sk-ant-NOT-REAL-0000");
      expect(refused.ok).toBe(false);
    }
    expect(seen.some((request) => request.url === PUBLIC_CATALOGUE_URL)).toBe(false);
  });

  it("asks Anthropic with its own headers, and lists its models by display name", async () => {
    const seen: Headers[] = [];
    const send: FetchFn = (_url, init) => {
      seen.push(new Headers(init.headers));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: [
              { id: "claude-sonnet-4-5-20250929", display_name: "Claude Sonnet 4.5", type: "model", max_tokens: 64_000 },
              { id: "claude-opus-4-1-20250805", display_name: "Claude Opus 4.1", type: "model", max_tokens: 32_000 },
            ],
          }),
        ),
      );
    };
    const listed = await listModels(send, "anthropic", "sk-ant-NOT-REAL-0000");
    expect(listed).toEqual({
      ok: true,
      source: "live",
      models: [
        { id: "claude-sonnet-4-5-20250929", name: "Claude Sonnet 4.5", recommended: true },
        { id: "claude-opus-4-1-20250805", name: "Claude Opus 4.1", costly: true },
      ],
      limits: new Map([
        ["claude-sonnet-4-5-20250929", 64_000],
        ["claude-opus-4-1-20250805", 32_000],
      ]),
    });
    expect(seen[0]?.get("x-api-key")).toBe("sk-ant-NOT-REAL-0000");
    expect(seen[0]?.get("anthropic-version")).toBe("2023-06-01");
    expect(seen[0]?.get("authorization")).toBeNull();
  });
});

describe("the one-token check, by provider", () => {
  it("classifies each provider's refusal of the call as the code a device is told", async () => {
    const providers = { openai: OPENAI, anthropic: ANTHROPIC, google: GOOGLE, xai: XAI, openrouter: OPENROUTER } as const;
    const codes = {
      refused: "key_refused",
      no_money: "no_money",
      rate_limited: "rate_limited",
      overloaded: "overloaded",
      down: "provider_down",
      bad_model: "bad_model",
    } as const;
    for (const [name, answers] of Object.entries(providers)) {
      for (const [what, kind] of Object.entries(EXPECTED)) {
        const answer = (answers as Record<string, Answer>)[what];
        const send: FetchFn = () => Promise.resolve(new Response(answer?.body ?? "", { status: answer?.status ?? 500 }));
        const tried = await tryModel(send, name as ModelProvider, "k-NOT-REAL-00000000", "some-model");
        expect(tried, `${name} ${what}`).toEqual({ ok: false, code: codes[kind] });
      }
    }
  });

  it("calls each provider at its own address with its own headers, and Anthropic in its own shape", async () => {
    const calls: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
    const send: FetchFn = (url, init) => {
      calls.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
      return Promise.resolve(new Response("data: [DONE]\n\n"));
    };
    for (const [provider, model] of [
      ["anthropic", "claude-sonnet-4-5"],
      ["xai", "grok-4.3"],
      ["google", "gemini-9-flash"],
      ["openai", "gpt-4.1"],
    ] as const) {
      expect(await tryModel(send, provider, "k-NOT-REAL-00000000", model)).toBe("ok");
    }
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.anthropic.com/v1/messages",
      "https://api.x.ai/v1/chat/completions",
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      "https://api.openai.com/v1/chat/completions",
    ]);
    expect(calls[0]?.headers.get("x-api-key")).toBe("k-NOT-REAL-00000000");
    expect(calls[0]?.headers.get("authorization")).toBeNull();
    expect(calls[0]?.body).toMatchObject({
      model: "claude-sonnet-4-5",
      max_tokens: 8_192,
      stream: true,
      messages: [{ role: "user", content: [{ type: "text", text: "Reply with the word OK." }] }],
    });
    expect(calls[0]?.body).not.toHaveProperty("provider");
    expect(calls[1]?.headers.get("authorization")).toBe("Bearer k-NOT-REAL-00000000");
    // xAI is sent no reasoning effort for Grok 4 (it refuses the member) and no routing members.
    expect(calls[1]?.body).not.toHaveProperty("reasoning_effort");
    expect(calls[1]?.body).not.toHaveProperty("provider");
  });
});

// What each provider says of a request its model's window cannot hold, as documented; a made-up count in each.
const TOO_LONG_BODIES: Readonly<Record<string, { status: number; body: string }>> = {
  openai: {
    status: 400,
    body: '{"error":{"message":"This model\'s maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens. Please reduce the length of the messages.","type":"invalid_request_error","code":"context_length_exceeded"}}',
  },
  anthropic: { status: 400, body: '{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 215000 tokens > 200000 maximum"}}' },
  anthropicBytes: {
    status: 413,
    body: '{"type":"error","error":{"type":"request_too_large","message":"Request exceeds the maximum allowed number of bytes."}}',
  },
  google: {
    status: 400,
    body: '[{"error":{"code":400,"message":"The input token count (1100000) exceeds the maximum number of tokens allowed (1048576).","status":"INVALID_ARGUMENT"}}]',
  },
  xai: {
    status: 400,
    body: '{"code":"Client specified an invalid argument","error":"This model\'s maximum prompt length is 131072 but the request contains 150000 tokens."}',
  },
  openrouter: {
    status: 400,
    body: '{"error":{"message":"This endpoint\'s maximum context length is 200000 tokens. However, you requested about 250000 tokens. Please reduce the length of either one.","code":400}}',
  },
};

describe("a request the model cannot take is not a model that is gone (M4)", () => {
  it("reads a context window exceeded, at every provider, as its own kind and not as a bad model", () => {
    for (const [name, answer] of Object.entries(TOO_LONG_BODIES)) {
      expect(readAnswer(answer.status, answer.body), name).toBe("too_long");
      // It is no trouble of the connection, so it has none of the six kinds: no state moves and no episode starts.
      expect(classifyAnswer(answer.status, answer.body), name).toBeUndefined();
    }
  });

  it("reads a 400 or 422 of a request's own shape as no trouble of the model's", () => {
    for (const body of [
      '{"error":{"message":"Unsupported parameter: \'temperature\' is not supported with this model.","type":"invalid_request_error"}}',
      '{"type":"error","error":{"type":"invalid_request_error","message":"max_tokens: 16384 > 8192, which is the maximum allowed number of output tokens for claude-3-5-haiku-20241022"}}',
      '{"type":"error","error":{"type":"invalid_request_error","message":"tools.0.input_schema: JSON schema is invalid"}}',
      '{"type":"error","error":{"type":"invalid_request_error","message":"messages: roles must alternate between \\"user\\" and \\"assistant\\""}}',
      '{"error":{"message":"Invalid schema for function \'sylo\': schema must be a JSON Schema of type object","type":"invalid_request_error"}}',
      "",
    ]) {
      for (const status of [400, 422]) {
        expect(readAnswer(status, body), `${status} ${body.slice(0, 40)}`).toBeUndefined();
      }
    }
  });

  it("still reads a model the provider does not run as a bad model: a 404, or a body that names the model", () => {
    expect(readAnswer(404, "{}")).toBe("bad_model");
    expect(readAnswer(404, '{"type":"error","error":{"type":"not_found_error","message":"model: claude-gone"}}')).toBe("bad_model");
    for (const body of [
      '{"error":{"message":"The model `gpt-gone` does not exist or you do not have access to it.","code":"model_not_found"}}',
      '{"error":{"message":"gone/model is not a valid model ID","code":400}}',
      '{"error":{"message":"Unknown model"}}',
      '{"error":{"message":"No endpoints found for vendor/gone."}}',
      '{"code":"invalid-argument","error":"The model grok-gone does not exist"}',
    ]) {
      expect(readAnswer(400, body), body).toBe("bad_model");
    }
  });

  it("keeps a wrong key, an empty account and a context window apart when one body says more than one thing", () => {
    expect(readAnswer(400, "Incorrect API key provided. The prompt is too long")).toBe("refused");
    expect(readAnswer(400, '{"error":{"message":"Your credit balance is too low to access the Anthropic API."}}')).toBe("no_money");
    // A context error that mentions a limit is still a context error, not an empty account.
    expect(readAnswer(400, "prompt is too long: limit exceeded")).toBe("too_long");
    // A rate limit that speaks of a request too large (OpenAI's tokens per minute) stays a rate limit.
    expect(readAnswer(429, "Request too large for gpt-x: Limit 30000 tokens per min (TPM), Requested 45000.")).toBe("rate_limited");
  });

  it("reads a stream error of a context window as none of the six", () => {
    expect(classifyStreamError("invalid_request_error", "prompt is too long: 215000 tokens > 200000 maximum")).toBeUndefined();
    expect(classifyStreamError("overloaded_error", "Overloaded")).toBe("overloaded");
  });
});

describe("how many tokens a reply may be asked for (M2)", () => {
  const body = (over: Partial<ChatRequestBody> = {}): ChatRequestBody => ({
    model: "some-model",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    stream_options: { include_usage: true },
    provider: { zdr: true, data_collection: "deny", allow_fallbacks: false, require_parameters: false } as ChatRequestBody["provider"],
    reasoning: { effort: "none" },
    ...over,
  });

  it("is held to the model's own limit when the provider's list gave one, and never raised above what was asked", () => {
    expect(outputCap("anthropic", 16_384, 4_096)).toBe(4_096);
    expect(outputCap("anthropic", 16_384, 64_000)).toBe(16_384);
    expect(outputCap("openai", 16_384, 8_192)).toBe(8_192);
    expect(outputCap("openrouter", 300, 64_000)).toBe(300);
  });

  it("is a safe figure for Anthropic when the list gave none, and what was asked for the others", () => {
    expect(outputCap("anthropic", 16_384, undefined)).toBe(SAFE_ANTHROPIC_OUTPUT);
    expect(outputCap("anthropic", 300, undefined)).toBe(300);
    expect(outputCap("openai", 16_384, undefined)).toBe(16_384);
    expect(outputCap("google", 16_384, undefined)).toBe(16_384);
  });

  it("is applied to the request in the shape each provider reads", () => {
    expect((shapeRequest("anthropic", body({ max_tokens: 16_384 }), 4_096) as { max_tokens: number }).max_tokens).toBe(4_096);
    expect((shapeRequest("anthropic", body({ max_tokens: 16_384 })) as { max_tokens: number }).max_tokens).toBe(SAFE_ANTHROPIC_OUTPUT);
    // Anthropic needs a number on every request, so one that asked for none is given the safe one.
    expect((shapeRequest("anthropic", body()) as { max_tokens: number }).max_tokens).toBe(SAFE_ANTHROPIC_OUTPUT);
    expect((shapeRequest("openai", body({ model: "gpt-6", max_tokens: 16_384 }), 8_192) as { max_completion_tokens: number }).max_completion_tokens).toBe(
      8_192,
    );
    expect((shapeRequest("openrouter", body({ max_tokens: 16_384 }), 4_096) as { max_tokens: number }).max_tokens).toBe(4_096);
    expect((shapeRequest("xai", body({ max_tokens: 16_384 })) as { max_tokens: number }).max_tokens).toBe(16_384);
    // A call that asked for none at a provider that does not need one still asks for none.
    expect(shapeRequest("openai", body())).not.toHaveProperty("max_tokens");
  });

  it("is read from the lists that give it: Anthropic's max_tokens, OpenRouter's top provider, Google's native limit", () => {
    expect(outputLimits("anthropic", { data: [{ id: "claude-a", max_tokens: 64_000 }, { id: "claude-b" }, { id: "claude-c", max_tokens: -1 }] })).toEqual(
      new Map([["claude-a", 64_000]]),
    );
    expect(
      outputLimits("openrouter", {
        data: [
          { id: "v/m", top_provider: { max_completion_tokens: 32_768 } },
          { id: "v/n", top_provider: { max_completion_tokens: null } },
        ],
      }),
    ).toEqual(new Map([["v/m", 32_768]]));
    expect(outputLimits("google", { data: [{ id: "models/gemini-9-flash", outputTokenLimit: 65_536 }] })).toEqual(new Map([["gemini-9-flash", 65_536]]));
    expect(outputLimits("openai", { data: [{ id: "gpt-6" }] }).size).toBe(0);
    expect(outputLimits("anthropic", { data: [{ id: "x", max_tokens: 1.5 }, { id: "y", max_tokens: "9" }, null, 3] }).size).toBe(0);
  });

  it("is what the connect check asks for, so a model that cannot write that much is refused at connect and not at the first turn", async () => {
    const asked: number[] = [];
    const refuseOver =
      (limit: number): FetchFn =>
      (_url, init) => {
        const sent = JSON.parse(String(init.body)) as { max_tokens: number };
        asked.push(sent.max_tokens);
        return Promise.resolve(
          sent.max_tokens > limit
            ? new Response(
                `{"type":"error","error":{"type":"invalid_request_error","message":"max_tokens: ${sent.max_tokens} > ${limit}, which is the maximum allowed number of output tokens for claude-old"}}`,
                { status: 400 },
              )
            : new Response("data: [DONE]\n\n"),
        );
      };
    // The list said 4,096: the check asks for 4,096 and the model runs.
    expect(await tryModel(refuseOver(4_096), "anthropic", "sk-ant-NOT-REAL-0000", "claude-old", 4_096)).toBe("ok");
    // The list said nothing: the check asks for the safe figure, which this model cannot write, and says so.
    expect(await tryModel(refuseOver(4_096), "anthropic", "sk-ant-NOT-REAL-0000", "claude-old")).toEqual({ ok: false, code: "bad_model" });
    expect(asked).toEqual([4_096, SAFE_ANTHROPIC_OUTPUT]);
  });
});

/** A body that sends `chunks` pieces of `size` bytes and says how many were taken from it. */
function endless(chunks: number, size: number): { response: Response; pulled: () => number; cancelled: () => boolean } {
  let pulled = 0;
  let cancelled = false;
  const piece = new Uint8Array(size).fill(32);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      if (pulled > chunks) {
        controller.close();
        return;
      }
      controller.enqueue(piece);
    },
    cancel() {
      cancelled = true;
    },
  });
  return { response: new Response(body), pulled: () => pulled, cancelled: () => cancelled };
}

describe("a list is cut off while it streams (M5)", () => {
  it("reads a body up to the limit and fails past it, without taking the rest", async () => {
    const small = endless(3, 1_000);
    expect(await readCapped(small.response, 10_000)).toHaveLength(3_000);
    const big = endless(10_000, 100_000);
    await expect(readCapped(big.response, 2_000_000)).rejects.toThrow();
    // 21 pieces of 100 KB pass the 2 MB mark; the stream was cancelled there, not read to its 1 GB end.
    expect(big.pulled()).toBeLessThan(40);
    expect(big.cancelled()).toBe(true);
  });

  it("cuts an error's body at the limit and keeps what came before, for it is only classified", async () => {
    const big = endless(10_000, 1_000);
    const text = await readCapped(big.response, 4_000, true);
    expect(text).toHaveLength(4_000);
    expect(big.pulled()).toBeLessThan(20);
    expect(big.cancelled()).toBe(true);
  });

  it("takes no list from a provider whose answer never ends, and the public list stands in for the key's own", async () => {
    let pulls = 0;
    const streams: Array<ReturnType<typeof endless>> = [];
    const send: FetchFn = (url, init) => {
      if (url === PUBLIC_CATALOGUE_URL && new Headers(init.headers).get("authorization") === null) {
        return Promise.resolve(new Response(JSON.stringify({ data: [{ id: "vendor/model-one", supported_parameters: ["tools"] }] })));
      }
      const made = endless(10_000, 100_000);
      streams.push(made);
      pulls += 1;
      return Promise.resolve(made.response);
    };
    const listed = await listModels(send, "openrouter", "sk-or-v1-NOT-REAL-0000000");
    expect(pulls).toBeGreaterThan(0);
    // The cut is at about 2 MB (20 chunks of 100 KB), never the whole body.
    for (const made of streams) {
      expect(made.pulled()).toBeLessThan(40);
    }
    // The key's own list never ends, so it fails as an unreachable provider, and the public list, with no key sent, stands in for it.
    expect(listed).toMatchObject({ ok: true, source: "public", because: "provider_down" });
  });

  it("takes no public list from a catalogue whose answer never ends", async () => {
    const send: FetchFn = () => Promise.resolve(endless(10_000, 100_000).response);
    expect(await publicList(send, "anthropic")).toEqual([]);
  });
});
