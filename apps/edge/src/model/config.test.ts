import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ModelConfig, ModelConfigError, readCheckConfig, readModelConfig, readQuickConfig } from "./config.ts";
import { buildChatRequest } from "./request.ts";

const bindings = { MODEL_ID: "deepseek/deepseek-v4.1-flash", MODEL_BASE_URL: "https://openrouter.example.com/api/v1/", OPENROUTER_API_KEY: "test-key" };

describe("the model config", () => {
  it("reads the model, endpoint and key from the bindings", () => {
    const config = readModelConfig(bindings);
    expect(config.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(config.chatCompletionsUrl).toBe("https://openrouter.example.com/api/v1/chat/completions");
    expect(config.authorization()).toBe("Bearer test-key");
  });

  it("sends a turn's reply no temperature unless TURN_TEMPERATURE names one, and never gives it to a helper call, a background call or a caller that named one", () => {
    const transcript = { messages: [{ role: "user" as const, content: "Hi", timestamp: 0 }] };
    const reply = { replies: true };
    expect(readModelConfig(bindings).temperature).toBeUndefined();
    expect(buildChatRequest(readModelConfig(bindings), transcript, {}, reply)).not.toHaveProperty("temperature");
    const set = readModelConfig({ ...bindings, TURN_TEMPERATURE: "0.3", TURN_FALLBACK_MODEL_ID: "vendor/second" });
    expect(buildChatRequest(set, transcript, {}, reply).temperature).toBe(0.3);
    expect(set.fallback === undefined ? undefined : buildChatRequest(set.fallback, transcript, {}, reply).temperature).toBe(0.3);
    expect(buildChatRequest(set, transcript, { temperature: 0 }, reply).temperature).toBe(0);
    // a helper call on the turn's model (a look at a picture, a label) is no reply to the person
    expect(buildChatRequest(set, transcript, {})).not.toHaveProperty("temperature");
    expect(buildChatRequest(set, transcript, {}, { replies: false })).not.toHaveProperty("temperature");
    const background = readModelConfig({ ...bindings, TURN_TEMPERATURE: "0.3", BACKGROUND_MODEL_ID: "openai/gpt-oss-120b" }, "background");
    expect(buildChatRequest(background, transcript, {}, reply)).not.toHaveProperty("temperature");
    expect(readModelConfig({ ...bindings, TURN_TEMPERATURE: "0" }).temperature).toBe(0);
    for (const bad of ["warm", "-0.1", "2.5", "NaN", " "]) {
      expect(() => readModelConfig({ ...bindings, TURN_TEMPERATURE: bad })).toThrow(new ModelConfigError("TURN_TEMPERATURE", "is not a number from 0 to 2"));
    }
    const own = readModelConfig({
      ...bindings,
      TURN_TEMPERATURE: "0.3",
      own: { provider: "openrouter", model: "vendor/model-one", apiKey: "own-test-key", fallback: true },
    });
    expect(buildChatRequest(own, transcript, {}, reply)).not.toHaveProperty("temperature");
  });

  it("names a missing binding", () => {
    const { OPENROUTER_API_KEY: _key, ...withoutKey } = bindings;
    expect(() => readModelConfig(withoutKey)).toThrow(new ModelConfigError("OPENROUTER_API_KEY", "is not set"));
    expect(() => readModelConfig({ ...bindings, MODEL_ID: "" })).toThrow(new ModelConfigError("MODEL_ID", "is not set"));
  });

  it("matches the Worker's own vars, which carry no key", () => {
    expect(() => readModelConfig(env)).toThrow(new ModelConfigError("OPENROUTER_API_KEY", "is not set"));
    expect(readModelConfig({ ...env, OPENROUTER_API_KEY: "test-key" }).model).toBe(env.MODEL_ID);
  });

  it("takes only a plain https endpoint and a model id", () => {
    const withCredentials = new URL("https://openrouter.example.com/api");
    withCredentials.username = "user";
    withCredentials.password = "pass";
    for (const baseUrl of ["http://openrouter.example.com/api/v1", withCredentials.href, "https://example.com/?q=1", "not a url"]) {
      expect(() => readModelConfig({ ...bindings, MODEL_BASE_URL: baseUrl })).toThrow(expect.objectContaining({ binding: "MODEL_BASE_URL" }));
    }
    for (const model of ["has space", "x".repeat(201), "semi;colon"]) {
      expect(() => readModelConfig({ ...bindings, MODEL_ID: model })).toThrow(expect.objectContaining({ binding: "MODEL_ID" }));
    }
  });

  it("gives a turn MODEL_ID whatever background models are set", () => {
    const config = readModelConfig({ ...bindings, BACKGROUND_MODEL_ID: "openai/gpt-oss-120b", BACKGROUND_FALLBACK_MODEL_ID: "vendor/fallback" });
    expect(config).toMatchObject({ model: "deepseek/deepseek-v4.1-flash", purpose: "turn", fallbackModel: undefined, defaultReasoning: undefined });
    expect(config.model).toBe(readModelConfig(bindings, "turn").model);
  });

  describe("the quick config", () => {
    const quick = { ...bindings, BACKGROUND_MODEL_ID: "deepseek/deepseek-v4.1-flash-1017", BACKGROUND_FALLBACK_MODEL_ID: "openai/gpt-oss-120b" };
    const ask = { messages: [{ role: "user" as const, content: "Is this private?", timestamp: 0 }] };

    it("is the background model and its fallback at low thinking when it thinks, and with no default thinking when it does not", () => {
      const thinks = readQuickConfig(quick, true);
      expect(thinks).toMatchObject({
        model: "deepseek/deepseek-v4.1-flash-1017",
        purpose: "background",
        fallbackModel: "openai/gpt-oss-120b",
        defaultReasoning: "low",
      });
      expect(thinks).toEqual(readModelConfig(quick, "background"));
      const silent = readQuickConfig(quick, false);
      expect(silent).toMatchObject({ model: "deepseek/deepseek-v4.1-flash-1017", purpose: "background", fallbackModel: "openai/gpt-oss-120b" });
      expect(silent.defaultReasoning).toBeUndefined();
    });

    it("sends effort none to the first model with the fallback listed behind it, and low where thinking is asked", () => {
      const silent = buildChatRequest(readQuickConfig(quick, false), ask, { maxTokens: 2_000 });
      expect(silent.reasoning).toEqual({ effort: "none" });
      expect(silent.models).toEqual(["deepseek/deepseek-v4.1-flash-1017", "openai/gpt-oss-120b"]);
      // No headroom is added for thinking that never happens.
      expect(silent.max_tokens).toBe(2_000);
      const thinks = buildChatRequest(readQuickConfig(quick, true), ask, { maxTokens: 2_000 });
      expect(thinks.reasoning).toEqual({ effort: "low" });
      expect(thinks.max_tokens).toBeGreaterThan(2_000);
    });

    it("is a turn's model where no background model is set, as the other background reads are", () => {
      expect(readQuickConfig(bindings, false)).toMatchObject({ model: "deepseek/deepseek-v4.1-flash", purpose: "turn" });
    });
  });

  describe("a turn's second model", () => {
    it("is TURN_FALLBACK_MODEL_ID, else BACKGROUND_FALLBACK_MODEL_ID, on the same endpoint and key, at low thinking, with no endpoint pinned", () => {
      const named = readModelConfig({ ...bindings, TURN_FALLBACK_MODEL_ID: "vendor/second", BACKGROUND_FALLBACK_MODEL_ID: "vendor/background-fallback" });
      expect(named.fallback).toMatchObject({
        model: "vendor/second",
        purpose: "turn",
        defaultReasoning: "low",
        alternate: true,
        fallback: undefined,
        own: undefined,
      });
      expect(named.fallback?.chatCompletionsUrl).toBe(named.chatCompletionsUrl);
      expect(named.fallback?.authorization()).toBe("Bearer test-key");
      expect(named.alternate).toBe(false);
      const stood = readModelConfig({ ...bindings, BACKGROUND_FALLBACK_MODEL_ID: "vendor/background-fallback" });
      expect(stood.fallback).toMatchObject({ model: "vendor/background-fallback", defaultReasoning: "low", alternate: true });
    });

    it("is none when it is the first model itself, when neither id is set, or when the id is malformed (the first model still answers)", () => {
      expect(readModelConfig({ ...bindings, TURN_FALLBACK_MODEL_ID: bindings.MODEL_ID }).fallback).toBeUndefined();
      expect(readModelConfig(bindings).fallback).toBeUndefined();
      expect(readModelConfig({ ...bindings, TURN_FALLBACK_MODEL_ID: "has space" }).fallback).toBeUndefined();
    });

    it("belongs to a turn only: background work keeps its fallback inside the one request", () => {
      const background = readModelConfig(
        { ...bindings, BACKGROUND_MODEL_ID: "openai/gpt-oss-120b", BACKGROUND_FALLBACK_MODEL_ID: "vendor/fallback", TURN_FALLBACK_MODEL_ID: "vendor/second" },
        "background",
      );
      expect(background.fallback).toBeUndefined();
      expect(background.fallbackModel).toBe("vendor/fallback");
    });

    it("sits behind Sylo's model for a person's own model, and never carries their key", () => {
      const own = { provider: "openrouter" as const, model: "vendor/own", apiKey: "own-key", fallback: true };
      const config = readModelConfig({ ...bindings, TURN_FALLBACK_MODEL_ID: "vendor/second", own }, "turn", false, true);
      expect(config.own?.fallback?.model).toBe(bindings.MODEL_ID);
      expect(config.own?.fallback?.fallback?.model).toBe("vendor/second");
      expect(config.own?.fallback?.fallback?.authorization()).toBe("Bearer test-key");
      const off = readModelConfig({ ...bindings, TURN_FALLBACK_MODEL_ID: "vendor/second", own: { ...own, fallback: false } }, "turn", false, true);
      expect(off.own?.fallback).toBeUndefined();
    });
  });

  it("gives background work the background model, its fallback and low thinking", () => {
    const config = readModelConfig({ ...bindings, BACKGROUND_MODEL_ID: "openai/gpt-oss-120b", BACKGROUND_FALLBACK_MODEL_ID: "vendor/fallback" }, "background");
    expect(config).toMatchObject({ model: "openai/gpt-oss-120b", purpose: "background", fallbackModel: "vendor/fallback", defaultReasoning: "low" });
    expect(config.chatCompletionsUrl).toBe("https://openrouter.example.com/api/v1/chat/completions");
    expect(config.authorization()).toBe("Bearer test-key");
  });

  it("falls back to MODEL_ID for background work when no background model is set, with no fallback and no changed thinking", () => {
    for (const unset of [{}, { BACKGROUND_MODEL_ID: "" }, { BACKGROUND_FALLBACK_MODEL_ID: "vendor/fallback" }]) {
      const config = readModelConfig({ ...bindings, ...unset }, "background");
      expect(config).toMatchObject({ model: "deepseek/deepseek-v4.1-flash", purpose: "turn", fallbackModel: undefined, defaultReasoning: undefined });
    }
  });

  it("runs background work with a background model alone, and names a malformed background binding", () => {
    expect(readModelConfig({ ...bindings, BACKGROUND_MODEL_ID: "openai/gpt-oss-120b" }, "background").fallbackModel).toBeUndefined();
    expect(() => readModelConfig({ ...bindings, BACKGROUND_MODEL_ID: "has space" }, "background")).toThrow(
      expect.objectContaining({ binding: "BACKGROUND_MODEL_ID" }),
    );
    expect(() => readModelConfig({ ...bindings, BACKGROUND_MODEL_ID: "vendor/model", BACKGROUND_FALLBACK_MODEL_ID: "semi;colon" }, "background")).toThrow(
      expect.objectContaining({ binding: "BACKGROUND_FALLBACK_MODEL_ID" }),
    );
  });

  it("can pick the background model alone, with thinking off, and is the turn's model where no background model is set", () => {
    const both = { ...bindings, BACKGROUND_MODEL_ID: "openai/gpt-oss-120b", BACKGROUND_FALLBACK_MODEL_ID: "vendor/fallback" };
    const alone = readModelConfig(both, "background", true);
    expect(alone).toMatchObject({ model: "openai/gpt-oss-120b", purpose: "background", fallbackModel: undefined, defaultReasoning: undefined });
    expect(readModelConfig(both, "background")).toMatchObject({ fallbackModel: "vendor/fallback", defaultReasoning: "low" });
    expect(readModelConfig(bindings, "background", true).model).toBe(bindings.MODEL_ID);
    expect(readModelConfig(both, "turn", true).model).toBe(bindings.MODEL_ID);
    expect(() => readModelConfig({ ...both, BACKGROUND_MODEL_ID: "semi;colon" }, "background", true)).toThrow(
      expect.objectContaining({ binding: "BACKGROUND_MODEL_ID" }),
    );
  });

  it("ships the Worker's background models, served by the same key", () => {
    const config = readModelConfig({ ...env, OPENROUTER_API_KEY: "test-key" }, "background");
    expect(config.model).toBe(env.BACKGROUND_MODEL_ID);
    expect(config.fallbackModel).toBe(env.BACKGROUND_FALLBACK_MODEL_ID);
    expect(config.authorization()).toBe(readModelConfig({ ...env, OPENROUTER_API_KEY: "test-key" }).authorization());
  });

  it("reads the second writer's checker model only when it is named, through the same endpoint and key", () => {
    expect(readCheckConfig(bindings)).toBeUndefined();
    const config = readCheckConfig({ ...bindings, MEPEDIA_CHECK_MODEL_ID: "google/checker-model" });
    expect(config?.model).toBe("google/checker-model");
    expect(config?.purpose).toBe("background");
    expect(config?.defaultReasoning).toBe("low");
    expect(config?.authorization()).toBe(readModelConfig(bindings).authorization());
    expect(() => readCheckConfig({ ...bindings, MEPEDIA_CHECK_MODEL_ID: "not a model id" })).toThrow(
      new ModelConfigError("MEPEDIA_CHECK_MODEL_ID", "must be a model id such as vendor/model-name"),
    );
  });

  it("keeps the key out of serialization and error messages", () => {
    const config = new ModelConfig({ model: "vendor/model", baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key-123" });
    expect(JSON.stringify(config)).not.toContain("test-key-123");
    expect(String(Object.values(config))).not.toContain("test-key-123");
    try {
      readModelConfig({ ...bindings, MODEL_BASE_URL: "http://example.com", OPENROUTER_API_KEY: "test-key-123" });
    } catch (error) {
      expect(String(error)).not.toContain("test-key-123");
    }
  });
});
