import { describe, expect, it } from "vitest";
import { ModelConfig, readModelConfig } from "./config.ts";
import type { AssistantMessage, ModelStreamOptions, SystemMessage, Transcript, Usage } from "./contract.ts";
import {
  assertPrivateRequest,
  BACKGROUND_ROUTING,
  backgroundEndpointsToSkip,
  backgroundRoutingFor,
  buildChatRequest,
  type ChatRequestBody,
  DEFAULT_MAX_TOKENS,
  type FetchFn,
  NOTE_MARK,
  PrivacyOptionsError,
  type PrivateChatRequest,
  postChatRequest,
  requestChars,
  TOOL_TURN_ROUTING,
  TURN_MIN_THROUGHPUT,
  toolEndpointsToSkip,
  turnRoutingFor,
  UNKNOWN_RESULT,
} from "./request.ts";

const config = new ModelConfig({ model: "deepseek/deepseek-v4.1-flash", baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key" });
const bindings = { MODEL_ID: "deepseek/deepseek-v4.1-flash", MODEL_BASE_URL: "https://openrouter.example.com/api/v1", OPENROUTER_API_KEY: "test-key" };
const background = new ModelConfig({
  model: "openai/gpt-oss-120b",
  baseUrl: "https://openrouter.example.com/api/v1",
  apiKey: "test-key",
  purpose: "background",
  fallbackModel: "deepseek/deepseek-v4.1-flash",
  defaultReasoning: "low",
});
const otherModel = new ModelConfig({ model: "vendor/other-model", baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key" });

const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function reply(content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "toolUse"): AssistantMessage {
  return { role: "assistant", content, api: "openai-completions", provider: "openrouter", model: config.model, usage, stopReason, timestamp: 0 };
}

const tool = (name: string) => ({ name, description: `The ${name} tool`, parameters: { type: "object", properties: {} } });

const transcript: Transcript = { messages: [{ role: "user", content: "Hi", timestamp: 0 }] };

// A copy that went through JSON, so the test can break what the types forbid.
function tampered(body: ChatRequestBody, patch: Record<string, unknown>): ChatRequestBody {
  return JSON.parse(JSON.stringify({ ...body, ...patch }));
}

describe("privacy options", () => {
  it("are on every request, and no identifier is, whatever pi passes", () => {
    const fromPi: ModelStreamOptions & Record<string, unknown> = { sessionId: "session-1", metadata: { user_id: "u-1" }, apiKey: "other-key", headers: {} };
    const body = buildChatRequest(config, transcript, fromPi);
    expect(body.provider).toEqual({ data_collection: "deny", zdr: true });
    for (const field of ["user", "session_id", "metadata", "sessionId", "apiKey", "headers"]) {
      expect(body).not.toHaveProperty(field);
    }
    expect(JSON.stringify(body)).not.toContain("u-1");
    expect(JSON.stringify(body)).not.toContain("session-1");
  });

  it("can't be dropped or loosened at runtime", () => {
    const body = buildChatRequest(config, transcript, {});
    const broken = [
      tampered(body, { provider: undefined }),
      tampered(body, { provider: { zdr: true } }),
      tampered(body, { provider: { data_collection: "allow", zdr: true } }),
      tampered(body, { provider: { data_collection: "deny" } }),
      tampered(body, { provider: { data_collection: "deny", zdr: false } }),
      tampered(body, { user: "u-1" }),
      tampered(body, { session_id: "session-1" }),
      tampered(body, { metadata: { user_id: "u-1" } }),
    ];
    for (const request of broken) {
      expect(() => assertPrivateRequest(request)).toThrow(PrivacyOptionsError);
    }
    expect(() => assertPrivateRequest(tampered(body, {}))).not.toThrow();
  });

  it("are checked again on the way out, so a tampered request never reaches the network", async () => {
    let calls = 0;
    const send: FetchFn = () => {
      calls += 1;
      return Promise.resolve(new Response("{}"));
    };
    const body = buildChatRequest(config, transcript, {});
    const mutated: PrivateChatRequest = Object.assign(JSON.parse(JSON.stringify(body)), { provider: { data_collection: "allow", zdr: true } });
    await expect(postChatRequest(send, config, mutated, new AbortController().signal)).rejects.toThrow(PrivacyOptionsError);
    expect(calls).toBe(0);
    await postChatRequest(send, config, body, new AbortController().signal);
    expect(calls).toBe(1);
  });

  it("can't be left out in the types either", () => {
    const routing = (provider: ChatRequestBody["provider"]): ChatRequestBody["provider"] => provider;
    // @ts-expect-error data collection must be denied
    routing({ data_collection: "allow", zdr: true });
    // @ts-expect-error zero data retention is required
    routing({ data_collection: "deny" });
    // @ts-expect-error a user id can't be set
    const withUser: Pick<ChatRequestBody, "user"> = { user: "u-1" };
    const plain: ChatRequestBody = { ...buildChatRequest(config, transcript, {}) };
    // @ts-expect-error only a request that passed the check reaches the network
    const unchecked = (send: FetchFn): Promise<Response> => postChatRequest(send, config, plain, new AbortController().signal);
    expect([withUser, unchecked]).toHaveLength(2);
  });
});

describe("a turn that carries tools", () => {
  const withTools: Transcript = { messages: [{ role: "system", content: "", toolsAdded: [tool("sylo")], timestamp: 0 }, ...transcript.messages] };

  it("requires endpoints that support every parameter, with zero retention kept, and a turn with no tools does not", () => {
    const body = buildChatRequest(otherModel, withTools, {});
    expect(body.provider).toEqual({ data_collection: "deny", zdr: true, require_parameters: true });
    expect(body.tools).toHaveLength(1);
    expect(body).not.toHaveProperty("models");
    expect(buildChatRequest(config, transcript, {}).provider).toEqual({ data_collection: "deny", zdr: true });
    // Once the tools are removed again the request is a plain one.
    const removed: Transcript = { messages: [...withTools.messages, { role: "system", content: "", toolsRemoved: [tool("sylo")], timestamp: 0 }] };
    expect(buildChatRequest(config, removed, {}).provider).toEqual({ data_collection: "deny", zdr: true });
  });

  it("leaves out the endpoints measured to drop that model's tool calls, which list tools and so pass the requirement", () => {
    // `deepseek/deepseek-v4.1-flash` and `-1017`: OpenInference called the tool 3 times in 20 and typed the commands as text for the rest.
    for (const model of ["deepseek/deepseek-v4.1-flash-1017", "deepseek/deepseek-v4.1-flash"]) {
      const body = buildChatRequest(new ModelConfig({ model, baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key" }), withTools, {});
      expect(body.provider).toEqual({ data_collection: "deny", zdr: true, require_parameters: true, ignore: ["open-inference"] });
    }
    // Only for the models it was measured with: not another model, not another DeepSeek model, and not a request that carries no tools, which cannot lose one.
    for (const model of ["deepseek/deepseek-v4", "deepseek/deepseek-v4.1-flash-lite", "deepseek/deepseek-r1", "z-ai/glm-5.3-flash"]) {
      const body = buildChatRequest(new ModelConfig({ model, baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key" }), withTools, {});
      expect(body.provider, model).not.toHaveProperty("ignore");
    }
    expect(buildChatRequest(otherModel, withTools, {}).provider).not.toHaveProperty("ignore");
    expect(buildChatRequest(config, transcript, {}).provider).not.toHaveProperty("ignore");
    expect(toolEndpointsToSkip("z-ai/glm-5.3-flash")).toEqual([]);
  });

  it("keeps the skip list inside the checked shape when stalled endpoints are added, without repeating one", () => {
    expect(toolEndpointsToSkip("deepseek/deepseek-v4.1-flash-1017", ["open-inference", "morph"])).toEqual(["open-inference", "morph"]);
    expect(toolEndpointsToSkip("vendor/other-model", ["morph"])).toEqual(["morph"]);
    const crowded = Array.from({ length: 12 }, (_, at) => `p${at}`);
    expect(toolEndpointsToSkip("deepseek/deepseek-v4.1-flash-1017", crowded)).toHaveLength(8);
    const body = buildChatRequest(
      new ModelConfig({
        model: "deepseek/deepseek-v4.1-flash-1017",
        baseUrl: "https://openrouter.example.com/api/v1",
        apiKey: "test-key",
        purpose: "background",
      }),
      withTools,
      {},
      { avoid: crowded },
    );
    // a background call of the model leaves out the endpoint measured to answer it with nothing first (`backgroundEndpointsToSkip`)
    expect(body.provider).toMatchObject({ ignore: ["wafer", "open-inference", "p0", "p1", "p2", "p3", "p4", "p5"] });
    expect(() => assertPrivateRequest(body)).not.toThrow();
  });

  it("asks the endpoint that served the conversation last first when the turn carries tools, leaving the pool open for failover, and never an endpoint it skips", () => {
    const deepseek = new ModelConfig({ model: "deepseek/deepseek-v4.1-flash-1017", baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key" });
    const pinned = buildChatRequest(otherModel, withTools, {}, { prefer: "near-ai" });
    expect(pinned.provider).toEqual({ ...TOOL_TURN_ROUTING, order: ["near-ai"] });
    expect(pinned.provider).not.toHaveProperty("only");
    expect(() => assertPrivateRequest(pinned)).not.toThrow();
    // An endpoint measured to drop the model's tool calls is skipped, so it is not asked for first either.
    expect(buildChatRequest(deepseek, withTools, {}, { prefer: "open-inference" }).provider).toEqual({ ...TOOL_TURN_ROUTING, ignore: ["open-inference"] });
    expect(buildChatRequest(deepseek, withTools, {}, { prefer: "near-ai", avoid: ["near-ai"] }).provider).not.toHaveProperty("order");
    // Not a slug OpenRouter would not take.
    expect(turnRoutingFor("vendor/other-model", true, [], "Near AI")).toEqual(TOOL_TURN_ROUTING);
    // It is the same bytes every time the same endpoint is named.
    expect(JSON.stringify(buildChatRequest(otherModel, withTools, {}, { prefer: "near-ai" }))).toBe(JSON.stringify(pinned));
  });

  it("can't send an order that is not one endpoint slug, whatever else the provider block says", () => {
    const body = buildChatRequest(otherModel, withTools, {});
    for (const order of ["near-ai", [1], ["Near AI"], ["a", "b"]]) {
      expect(() => assertPrivateRequest(tampered(body, { provider: { ...TOOL_TURN_ROUTING, order } }))).toThrow(PrivacyOptionsError);
    }
    expect(() => assertPrivateRequest(tampered(body, { provider: { ...TOOL_TURN_ROUTING, order: ["near-ai"] } }))).not.toThrow();
  });

  it("leaves out the endpoints a turn's caller names when the turn carries tools, after the ones measured to drop them", () => {
    const deepseek = new ModelConfig({ model: "deepseek/deepseek-v4.1-flash-1017", baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key" });
    const again = buildChatRequest(deepseek, withTools, {}, { avoid: ["near-ai"] });
    expect(again.provider).toEqual({ data_collection: "deny", zdr: true, require_parameters: true, ignore: ["open-inference", "near-ai"] });
    expect(() => assertPrivateRequest(again)).not.toThrow();
    expect(buildChatRequest(otherModel, withTools, {}, { avoid: ["near-ai"] }).provider).toEqual({ ...TOOL_TURN_ROUTING, ignore: ["near-ai"] });
    expect(buildChatRequest(otherModel, withTools, {}, { avoid: [] }).provider).toEqual(TOOL_TURN_ROUTING);
    // The same one named twice is sent once, and the list stays inside the checked shape.
    expect(turnRoutingFor("deepseek/deepseek-v4.1-flash-1017", true, ["open-inference"])).toEqual({ ...TOOL_TURN_ROUTING, ignore: ["open-inference"] });
    const crowded = Array.from({ length: 12 }, (_, at) => `p${at}`);
    expect(() => assertPrivateRequest(buildChatRequest(deepseek, withTools, {}, { avoid: crowded }))).not.toThrow();
    // Without tools it is the plain routing, with the same skip list: the requirement and the measured endpoints are only for a turn that could lose a tool call.
    expect(turnRoutingFor("deepseek/deepseek-v4.1-flash-1017", false, ["near-ai"])).toEqual({ data_collection: "deny", zdr: true, ignore: ["near-ai"] });
    expect(turnRoutingFor("deepseek/deepseek-v4.1-flash-1017", false)).toEqual({ data_collection: "deny", zdr: true });
  });

  it("orders the endpoint a call without tools was last served by first, as a turn with tools does (a judge, a label)", () => {
    expect(turnRoutingFor("vendor/other-model", false, [], "near-ai")).toEqual({ data_collection: "deny", zdr: true, order: ["near-ai"] });
    expect(turnRoutingFor("vendor/other-model", false, ["x"], "y")).toEqual({ data_collection: "deny", zdr: true, ignore: ["x"], order: ["y"] });
    // not one that is skipped, and not a name OpenRouter would not take as a slug
    expect(turnRoutingFor("vendor/other-model", false, ["near-ai"], "near-ai")).toEqual({ data_collection: "deny", zdr: true, ignore: ["near-ai"] });
    expect(turnRoutingFor("vendor/other-model", false, [], "Near AI")).toEqual({ data_collection: "deny", zdr: true });
    const ordered = buildChatRequest(config, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] }, {}, { prefer: "near-ai", avoid: ["x"] });
    expect(ordered.provider).toEqual({ data_collection: "deny", zdr: true, ignore: ["x"], order: ["near-ai"] });
    expect(() => assertPrivateRequest(ordered)).not.toThrow();
  });

  it("leaves the endpoint measured to answer the model's background calls with nothing out of every one of them, first, and never orders it", () => {
    const deepseek = "deepseek/deepseek-v4.1-flash-1017";
    expect(backgroundEndpointsToSkip(deepseek)).toEqual(["wafer"]);
    expect(backgroundEndpointsToSkip("deepseek/deepseek-v4.1-flash")).toEqual(["wafer"]);
    expect(backgroundEndpointsToSkip("vendor/other-model")).toEqual([]);
    expect(backgroundRoutingFor(deepseek, false)).toEqual({ ...BACKGROUND_ROUTING, ignore: ["wafer"] });
    expect(backgroundRoutingFor(deepseek, true)).toEqual({ ...BACKGROUND_ROUTING, ignore: ["wafer", "open-inference"] });
    expect(backgroundRoutingFor(deepseek, false, ["near-ai"])).toEqual({ ...BACKGROUND_ROUTING, ignore: ["wafer", "near-ai"] });
    // a series last served there is not sent back to it, and a stalled one named again is no second entry
    expect(backgroundRoutingFor(deepseek, false, ["wafer"], "wafer")).toEqual({ ...BACKGROUND_ROUTING, ignore: ["wafer"] });
    expect(backgroundRoutingFor(deepseek, false, [], "near-ai")).toEqual({ ...BACKGROUND_ROUTING, ignore: ["wafer"], order: ["near-ai"] });
    // a turn is routed as before: the endpoint answers a turn's tool call (`DROPS_TOOL_CALLS`)
    expect(turnRoutingFor(deepseek, true)).toEqual({ ...TOOL_TURN_ROUTING, ignore: ["open-inference"] });
    expect(backgroundRoutingFor("vendor/other-model", false)).toEqual(BACKGROUND_ROUTING);
  });

  it("caps the skip list of a background call without tools as it does one with tools, so a crowd of poor endpoints can never fail the call", () => {
    const crowded = Array.from({ length: 12 }, (_, at) => `p${at}`);
    const withToolsTranscript = withTools;
    for (const carries of [false, true]) {
      expect(backgroundRoutingFor("vendor/other-model", carries, crowded).ignore).toEqual(crowded.slice(0, 8));
      const body = buildChatRequest(background, carries ? withToolsTranscript : transcript, {}, { avoid: crowded });
      expect(() => assertPrivateRequest(body)).not.toThrow();
    }
    expect(backgroundRoutingFor("vendor/other-model", false, ["a", "a", "b"]).ignore).toEqual(["a", "b"]);
  });

  it("can't be sent with tools and without the requirement, whatever built it", () => {
    const body = buildChatRequest(config, withTools, {});
    expect(() => assertPrivateRequest(tampered(body, { provider: { data_collection: "deny", zdr: true } }))).toThrow(PrivacyOptionsError);
    expect(() => assertPrivateRequest(tampered(body, { provider: { data_collection: "deny", zdr: true, require_parameters: false } }))).toThrow(
      PrivacyOptionsError,
    );
    expect(() => assertPrivateRequest(tampered(body, {}))).not.toThrow();
    const plain = buildChatRequest(config, transcript, {});
    expect(() => assertPrivateRequest(tampered(plain, { tools: [] }))).not.toThrow();
  });
});

describe("a turn's speed preference", () => {
  const withTools: Transcript = {
    messages: [{ role: "system", content: "You are the person's Sylo.", toolsAdded: [tool("sylo")], timestamp: 0 }, ...transcript.messages],
  };
  const fast = { fast: true };

  it("is asked, softly, of a turn that starts fast on Sylo's own model: 50 tokens a second or more, with tools and without", () => {
    expect(TURN_MIN_THROUGHPUT).toBe(50);
    expect(buildChatRequest(otherModel, withTools, {}, fast).provider).toEqual({ ...TOOL_TURN_ROUTING, preferred_min_throughput: 50 });
    expect(buildChatRequest(otherModel, transcript, {}, fast).provider).toEqual({ data_collection: "deny", zdr: true, preferred_min_throughput: 50 });
  });

  it("names no sort, so the router's own spread over the endpoints that meet it stands and none is left out for being slow", () => {
    for (const context of [withTools, transcript]) {
      const { provider } = buildChatRequest(otherModel, context, {}, { ...fast, avoid: ["near-ai"] });
      expect(provider).not.toHaveProperty("sort");
      expect(provider).toMatchObject({ ignore: ["near-ai"] });
      expect(JSON.stringify(provider)).not.toContain("only");
    }
  });

  it("still asks the endpoint that served the conversation last first, where its cached prompt is", () => {
    const pinned = buildChatRequest(otherModel, withTools, {}, { ...fast, prefer: "near-ai" });
    expect(pinned.provider).toEqual({ ...TOOL_TURN_ROUTING, order: ["near-ai"], preferred_min_throughput: 50 });
    expect(() => assertPrivateRequest(pinned)).not.toThrow();
  });

  it("is not sent on a person's own key: where their money goes is theirs to route", () => {
    const own = readModelConfig({ ...bindings, own: { provider: "openrouter", model: "vendor/model-one", apiKey: "own-test-key", fallback: true } });
    expect(buildChatRequest(own, withTools, {}, fast).provider).toEqual(TOOL_TURN_ROUTING);
    expect(buildChatRequest(own, transcript, {}, fast).provider).toEqual({ data_collection: "deny", zdr: true });
  });

  it("leaves a background call's own routing as it was", () => {
    expect(buildChatRequest(background, transcript, {}, fast).provider).toEqual(buildChatRequest(background, transcript, {}).provider);
  });

  it("is not sent by a turn that does not start fast (the default mode's): its request is the one it always sent, byte for byte", () => {
    const pinned = buildChatRequest(otherModel, withTools, { reasoning: "low" }, { avoid: ["near-ai"], prefer: "examplehost" });
    expect(JSON.stringify(pinned)).toBe(DEFAULT_MODE_REQUEST);
    expect(JSON.stringify(buildChatRequest(otherModel, withTools, { reasoning: "low" }, { avoid: ["near-ai"], prefer: "examplehost", fast: false }))).toBe(
      DEFAULT_MODE_REQUEST,
    );
    expect(JSON.stringify(buildChatRequest(otherModel, transcript, {}))).toBe(DEFAULT_MODE_PLAIN_REQUEST);
  });
});

// The requests a turn sent before a mode could ask for a fast start, written out by the code as it stood then: a change to either is a change to the default mode's wire.
const DEFAULT_MODE_REQUEST =
  // biome-ignore lint/security/noSecrets: a request body written out as JSON, with no secret in it.
  '{"model":"vendor/other-model","messages":[{"role":"system","content":"You are the person\'s Sylo."},{"role":"user","content":"Hi"}],"stream":true,"stream_options":{"include_usage":true},"provider":{"data_collection":"deny","zdr":true,"require_parameters":true,"ignore":["near-ai"],"order":["examplehost"]},"reasoning":{"effort":"low"},"tools":[{"type":"function","function":{"name":"sylo","description":"The sylo tool","parameters":{"type":"object","properties":{}}}}],"max_tokens":16384}';
const DEFAULT_MODE_PLAIN_REQUEST =
  '{"model":"vendor/other-model","messages":[{"role":"user","content":"Hi"}],"stream":true,"stream_options":{"include_usage":true},"provider":{"data_collection":"deny","zdr":true},"reasoning":{"effort":"none"},"max_tokens":16384}';

describe("a response schema", () => {
  const toolsTranscript: Transcript = { messages: [{ role: "system", content: "", toolsAdded: [tool("sylo")], timestamp: 0 }, ...transcript.messages] };
  const schema = { name: "sweep_ops", schema: { type: "object", required: ["ops"], properties: { ops: { type: "array" } } } };

  it("rides a background request as strict structured output, on the routing that requires every parameter", () => {
    const body = buildChatRequest(background, transcript, { maxTokens: 500 }, { schema });
    expect(body.response_format).toEqual({ type: "json_schema", json_schema: { name: "sweep_ops", strict: true, schema: schema.schema } });
    expect(body.provider).toMatchObject({ require_parameters: true, data_collection: "deny", zdr: true });
    expect(() => assertPrivateRequest(body)).not.toThrow();
  });

  it("never rides a conversation's request, whatever the caller passes", () => {
    expect(buildChatRequest(config, transcript, {}, { schema })).not.toHaveProperty("response_format");
    expect(buildChatRequest(config, toolsTranscript, {}, { schema })).not.toHaveProperty("response_format");
  });

  it("is left out of a background request with no schema, and of one on the person's own model", () => {
    expect(buildChatRequest(background, transcript, {})).not.toHaveProperty("response_format");
    const own = readModelConfig(
      { ...bindings, BACKGROUND_MODEL_ID: "vendor/background", own: { provider: "openrouter", model: "vendor/mine", apiKey: "their-key", fallback: false } },
      "background",
    );
    expect(own.own).toBeDefined();
    expect(buildChatRequest(own, transcript, {}, { schema })).not.toHaveProperty("response_format");
  });

  it("is refused by the privacy check when it is malformed, and passes in each form a provider takes", () => {
    const sent = buildChatRequest(background, transcript, {}, { schema });
    const refused = (format: unknown): void => expect(() => assertPrivateRequest(tampered(sent, { response_format: format }))).toThrow(PrivacyOptionsError);
    refused({ type: "json_object", extra: 1 });
    refused({ type: "xml" });
    refused({});
    refused({ type: "json_schema", json_schema: { name: "a b", strict: true, schema: {} } });
    refused({ type: "json_schema", json_schema: { name: "ok", strict: "yes", schema: {} } });
    refused({ type: "json_schema", json_schema: { name: "ok", strict: true } });
    refused({ type: "json_schema", json_schema: { name: "ok", strict: true, schema: { pad: "x".repeat(20_000) } } });
    for (const format of [{ type: "text" }, { type: "json_object" }, { type: "json_schema", json_schema: { name: "ok", schema: {} } }]) {
      expect(() => assertPrivateRequest(tampered(sent, { response_format: format }))).not.toThrow();
    }
  });
});

describe("a background request", () => {
  it("names the background model first and the fallback second, with zero retention and routing that sorts by latency", () => {
    const body = buildChatRequest(background, transcript, {});
    expect(body.model).toBe("openai/gpt-oss-120b");
    expect(body.models).toEqual(["openai/gpt-oss-120b", "deepseek/deepseek-v4.1-flash"]);
    expect(body.provider).toEqual({ zdr: true, data_collection: "deny", require_parameters: true, sort: "latency", preferred_min_throughput: 100 });
    expect(body.reasoning).toEqual({ effort: "low" });
    expect(buildChatRequest(background, transcript, { reasoning: "high" }).reasoning).toEqual({ effort: "high" });
  });

  it("keeps zero retention and denied collection on every shape of background request, and never loosens a turn's", () => {
    for (const request of [
      buildChatRequest(background, transcript, {}),
      buildChatRequest(
        background,
        { messages: [{ role: "system", content: "", toolsAdded: [tool("search")], timestamp: 0 }, ...transcript.messages] },
        { toolChoice: "auto", maxTokens: 10 },
      ),
      buildChatRequest(readModelConfig({ ...bindings, BACKGROUND_FALLBACK_MODEL_ID: "vendor/fallback" }, "background"), transcript, {}),
      buildChatRequest(config, transcript, {}),
    ]) {
      expect(request.provider).toMatchObject({ zdr: true, data_collection: "deny" });
    }
    const turn = buildChatRequest(config, transcript, {});
    expect(turn.provider).toEqual({ data_collection: "deny", zdr: true });
    expect(turn).not.toHaveProperty("models");
  });

  it("is a turn's request, byte for byte, when no background model is set", () => {
    const unset = readModelConfig(bindings, "background");
    expect(JSON.stringify(buildChatRequest(unset, transcript, { maxTokens: 50 }))).toBe(
      JSON.stringify(buildChatRequest(readModelConfig(bindings), transcript, { maxTokens: 50 })),
    );
    expect(buildChatRequest(unset, transcript, {}).reasoning).toEqual({ effort: "none" });
  });

  it("leaves room in max_tokens for the thinking it turned on, and only for that", () => {
    expect(buildChatRequest(background, transcript, { maxTokens: 1200 }).max_tokens).toBe(2224);
    expect(buildChatRequest(background, transcript, { maxTokens: 1200, reasoning: "low" }).max_tokens).toBe(1200);
    expect(buildChatRequest(config, transcript, { maxTokens: 1200 }).max_tokens).toBe(1200);
    // A caller that names no cap gets the default one, so no reply runs to the provider's own maximum.
    expect(buildChatRequest(background, transcript, {}).max_tokens).toBe(DEFAULT_MAX_TOKENS);
    expect(buildChatRequest(config, transcript, {}).max_tokens).toBe(DEFAULT_MAX_TOKENS);
  });

  it("can't drop zero retention or the model list's shape at runtime, whatever else the provider block says", () => {
    const body = buildChatRequest(background, transcript, {});
    for (const patch of [
      { provider: { require_parameters: true, sort: "price" } },
      { provider: { zdr: false, data_collection: "deny", require_parameters: true, sort: "price" } },
      { provider: { zdr: true, data_collection: "allow", require_parameters: true, sort: "price" } },
      { models: [] },
      { models: [1] },
      { models: "openai/gpt-oss-120b" },
      { provider: { zdr: true, data_collection: "deny", ignore: "near-ai" } },
      { provider: { zdr: true, data_collection: "deny", ignore: [1] } },
      { provider: { zdr: true, data_collection: "deny", ignore: ["Near AI"] } },
      { provider: { zdr: true, data_collection: "deny", ignore: Array.from({ length: 9 }, (_, at) => `p${at}`) } },
    ]) {
      expect(() => assertPrivateRequest(tampered(body, patch))).toThrow(PrivacyOptionsError);
    }
    expect(() => assertPrivateRequest(tampered(body, {}))).not.toThrow();
  });

  it("replays a DeepSeek tool loop the same whichever of the two models answers next, and keeps the fallback's routing", () => {
    const withLoop: Transcript = {
      messages: [
        { role: "system", content: "", toolsAdded: [tool("web_search")], timestamp: 0 },
        ...transcript.messages,
        {
          ...reply([
            { type: "thinking", thinking: "Search first.", thinkingSignature: "reasoning_content" },
            { type: "toolCall", id: "call-1", name: "web_search", arguments: { query: "x" } },
          ]),
        },
        { role: "toolResult", toolCallId: "call-1", toolName: "web_search", content: [{ type: "text", text: "found" }], isError: false, timestamp: 0 },
      ],
    };
    const moved = new ModelConfig({
      model: "deepseek/deepseek-v4.1-flash-1017",
      baseUrl: "https://openrouter.example.com/api/v1",
      apiKey: "test-key",
      purpose: "background",
      fallbackModel: "openai/gpt-oss-120b",
      defaultReasoning: "low",
    });
    const body = buildChatRequest(moved, withLoop, { maxTokens: 100 }, { avoid: ["morph"] });
    expect(body.models).toEqual(["deepseek/deepseek-v4.1-flash-1017", "openai/gpt-oss-120b"]);
    expect(body.provider).toMatchObject({ zdr: true, data_collection: "deny", require_parameters: true, ignore: ["wafer", "open-inference", "morph"] });
    expect(body.messages.find((message) => message.role === "assistant")).toMatchObject({ reasoning_content: "Search first.", tool_calls: [{ id: "call-1" }] });
  });

  it("leaves out the providers that stalled earlier in the call, and a turn that carries no tools leaves out the same ones", () => {
    const retry = buildChatRequest(background, transcript, {}, { avoid: ["dekallm", "near-ai"] });
    expect(retry.provider).toEqual({ ...BACKGROUND_ROUTING, ignore: ["dekallm", "near-ai"] });
    expect(retry.models).toEqual(["openai/gpt-oss-120b", "deepseek/deepseek-v4.1-flash"]);
    expect(buildChatRequest(background, transcript, {}, { avoid: [] }).provider).toEqual(BACKGROUND_ROUTING);
    expect(buildChatRequest(config, transcript, {}, { avoid: ["dekallm"] }).provider).toEqual({ data_collection: "deny", zdr: true, ignore: ["dekallm"] });
  });

  it("is checked again on the way out like any request", async () => {
    let calls = 0;
    const send: FetchFn = () => {
      calls += 1;
      return Promise.resolve(new Response("{}"));
    };
    const body = buildChatRequest(background, transcript, {});
    const mutated: PrivateChatRequest = Object.assign(JSON.parse(JSON.stringify(body)), { provider: { zdr: false, data_collection: "deny", sort: "price" } });
    await expect(postChatRequest(send, background, mutated, new AbortController().signal)).rejects.toThrow(PrivacyOptionsError);
    expect(calls).toBe(0);
    await postChatRequest(send, background, body, new AbortController().signal);
    expect(calls).toBe(1);
  });
});

describe("the request", () => {
  it("goes to the configured endpoint with the key only in the Authorization header", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const send: FetchFn = (url, init) => {
      seen = { url, init };
      return Promise.resolve(new Response("{}"));
    };
    await postChatRequest(send, config, buildChatRequest(config, transcript, {}), new AbortController().signal);
    expect(seen?.url).toBe("https://openrouter.example.com/api/v1/chat/completions");
    const headers = new Headers(seen?.init.headers);
    expect(headers.get("authorization")).toBe("Bearer test-key");
    expect([...headers.keys()].sort()).toEqual(["accept", "authorization", "content-type"]);
    expect(String(seen?.init.body)).not.toContain("test-key");
    expect(JSON.parse(String(seen?.init.body))).toMatchObject({ model: "deepseek/deepseek-v4.1-flash", stream: true, stream_options: { include_usage: true } });
  });

  it("sets the thinking effort pi asks for, and turns thinking off when it asks for none", () => {
    expect(buildChatRequest(config, transcript, { reasoning: "high" }).reasoning).toEqual({ effort: "high" });
    expect(buildChatRequest(config, transcript, {}).reasoning).toEqual({ effort: "none" });
  });

  it("passes the sampling options pi sets, and nothing it doesn't", () => {
    const body = buildChatRequest(config, transcript, { maxTokens: 2048, temperature: 0.3, toolChoice: "none" });
    expect(body).toMatchObject({ max_tokens: 2048, temperature: 0.3, tool_choice: "none" });
    const bare = buildChatRequest(config, transcript, {});
    for (const field of ["temperature", "tool_choice", "tools"]) {
      expect(bare).not.toHaveProperty(field);
    }
    expect(bare.max_tokens).toBe(DEFAULT_MAX_TOKENS);
  });

  it("makes the prompt of the system messages before the conversation, patches in every section, and puts a later rule where it was written", () => {
    const body = buildChatRequest(
      config,
      {
        messages: [
          {
            role: "system",
            content: "Base prompt.",
            sections: { home: "<home>v1</home>", style: "<style/>" },
            toolsAdded: [tool("a"), tool("b")],
            timestamp: 0,
          },
          { role: "user", content: "Hi", timestamp: 1 },
          { role: "system", content: [{ type: "text", text: "Later rule." }], sections: { home: "<home>v2</home>", style: null }, timestamp: 2 },
          { role: "system", content: "", toolsAdded: [tool("c")], toolsRemoved: [{ name: "a" }], timestamp: 3 },
        ],
      },
      {},
    );
    expect(body.messages).toEqual([
      { role: "system", content: "Base prompt.\n\n<home>v2</home>" },
      { role: "user", content: "Hi" },
      { role: "user", content: `${NOTE_MARK}\nLater rule.` },
    ]);
    expect(body.tools?.map((wire) => wire.function.name)).toEqual(["b", "c"]);
    expect(body.tools?.[0]).toEqual({ type: "function", function: { name: "b", description: "The b tool", parameters: { type: "object", properties: {} } } });
  });

  it("never ends on the model's own reply: a note after a reply that ran no command follows it as the next user message", () => {
    const base: SystemMessage = { role: "system", content: "Base prompt.", toolsAdded: [tool("sylo")], timestamp: 0 };
    const nudged = buildChatRequest(
      config,
      {
        messages: [
          base,
          { role: "user", content: "Send me a test message", timestamp: 1 },
          reply([{ type: "text", text: "On it." }], "stop"),
          reply([{ type: "text", text: "Half" }], "aborted"),
          { role: "system", content: "You just told them you would. Run the command now.", sections: { later: "<later/>" }, timestamp: 2 },
        ],
      },
      {},
    );
    expect(nudged.messages).toEqual([
      { role: "system", content: "Base prompt.\n\n<later/>" },
      { role: "user", content: "Send me a test message" },
      { role: "assistant", content: "On it.", reasoning_content: "" },
      { role: "user", content: `${NOTE_MARK}\nYou just told them you would. Run the command now.` },
    ]);
    expect(nudged.tools?.map((wire) => wire.function.name)).toEqual(["sylo"]);
    // After a command's result, such as the wrap-up's note after the last step's commands, the note ends the request too: where the model
    // writes next, and out of the prompt's cached prefix.
    const afterCommand = buildChatRequest(
      config,
      {
        messages: [
          base,
          { role: "user", content: "What time is it?", timestamp: 1 },
          reply([{ type: "toolCall", id: "call_1", name: "sylo", arguments: { command: "sylo time now" } }]),
          { role: "toolResult", toolCallId: "call_1", toolName: "sylo", content: [{ type: "text", text: "12:00" }], isError: false, timestamp: 2 },
          { role: "system", content: "Last step.", timestamp: 3 },
        ],
      },
      {},
    );
    expect(afterCommand.messages[0]).toEqual({ role: "system", content: "Base prompt." });
    expect(afterCommand.messages.slice(-2)).toEqual([
      { role: "tool", tool_call_id: "call_1", content: "12:00" },
      { role: "user", content: `${NOTE_MARK}\nLast step.` },
    ]);
  });

  it("marks a note at the end as the system's own, so the model never answers the person about words they didn't send", () => {
    // A background task reads every message after its first as the person's: an unmarked nudge read as them asking where the answer was.
    const body = buildChatRequest(
      config,
      {
        messages: [
          { role: "system", content: "Base prompt.", toolsAdded: [tool("sylo")], timestamp: 0 },
          { role: "user", content: "Your task: Breaking down an album", timestamp: 1 },
          reply([{ type: "text", text: "On it, pulling it together." }], "stop"),
          { role: "system", content: "You wrote that but ran no command.", timestamp: 2 },
        ],
      },
      {},
    );
    const note = body.messages.at(-1);
    expect(note).toEqual({ role: "user", content: `${NOTE_MARK}\nYou wrote that but ran no command.` });
    expect(NOTE_MARK).toMatch(/not a message from them/);
  });

  it("leaves the prompt alone once the model has written after a note: the note stays where it was written, so the cache of the prompt and of what follows it holds", () => {
    const base: SystemMessage = { role: "system", content: "Base prompt.", toolsAdded: [tool("sylo")], timestamp: 0 };
    const call = (id: string, clock: string): Transcript["messages"][number][] => [
      reply([{ type: "toolCall", id, name: "sylo", arguments: { command: "sylo time now" } }]),
      { role: "toolResult", toolCallId: id, toolName: "sylo", content: [{ type: "text", text: clock }], isError: false, timestamp: 2 },
    ];
    const first: Transcript["messages"][number][] = [base, { role: "user", content: "What time is it?", timestamp: 1 }, ...call("call_1", "12:00")];
    const noted: Transcript["messages"][number][] = [...first, { role: "system", content: "Last step.", timestamp: 3 }];
    const later = buildChatRequest(config, { messages: [...noted, ...call("call_2", "12:01")] }, {});
    expect(later.messages[0]).toEqual({ role: "system", content: "Base prompt." });
    // The request before the note's reply and the request after it read the same bytes up to where the first one ends.
    const before = buildChatRequest(config, { messages: first }, {});
    expect(later.messages.slice(0, before.messages.length)).toEqual(before.messages);
    expect(later.messages.at(-3)).toEqual({ role: "user", content: `${NOTE_MARK}\nLast step.` });
    expect(later.messages.at(-1)).toEqual({ role: "tool", tool_call_id: "call_2", content: "12:01" });
  });

  it("renders several notes at the end as one message each, the bytes they read as once the model has written after them", () => {
    const base: SystemMessage = { role: "system", content: "Base prompt.", toolsAdded: [tool("sylo")], timestamp: 0 };
    const step: Transcript["messages"][number][] = [
      base,
      { role: "user", content: "What time is it?", timestamp: 1 },
      reply([{ type: "toolCall", id: "call_1", name: "sylo", arguments: { command: "sylo time now" } }]),
      { role: "toolResult", toolCallId: "call_1", toolName: "sylo", content: [{ type: "text", text: "12:00" }], isError: false, timestamp: 2 },
      { role: "system", content: "Last step.", timestamp: 3 },
      { role: "system", content: "They have it.", timestamp: 4 },
    ];
    const tail = buildChatRequest(config, { messages: step }, {});
    expect(tail.messages.slice(-2)).toEqual([
      { role: "user", content: `${NOTE_MARK}\nLast step.` },
      { role: "user", content: `${NOTE_MARK}\nThey have it.` },
    ]);
    // The next request, after the reply, begins with this one: nothing the first sent is read another way.
    const next = buildChatRequest(
      config,
      { messages: [...step, reply([{ type: "toolCall", id: "call_2", name: "sylo", arguments: { command: "sylo time now" } }])] },
      {},
    );
    expect(next.messages.slice(0, tail.messages.length)).toEqual(tail.messages);
  });

  it("converts the transcript to chat messages, closing tool calls left unanswered and skipping failed replies", () => {
    const body = buildChatRequest(
      otherModel,
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "What's this?" },
              { type: "image", data: "aGk=", mimeType: "image/png" },
            ],
            timestamp: 0,
          },
          reply([
            { type: "text", text: "Looking." },
            { type: "toolCall", id: "call_1", name: "sylo", arguments: { command: "look" } },
            { type: "toolCall", id: "call_2", name: "sylo", arguments: { command: "zoom" } },
          ]),
          {
            role: "toolResult",
            toolCallId: "call_1",
            toolName: "sylo",
            content: [{ type: "image", data: "aGk=", mimeType: "image/png" }],
            isError: false,
            timestamp: 1,
          },
          reply([{ type: "text", text: "half" }], "aborted"),
          { role: "user", content: "Go on", timestamp: 2 },
        ],
      },
      {},
    );
    expect(body.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "What's this?" },
          { type: "image_url", image_url: { url: "data:image/png;base64,aGk=" } },
        ],
      },
      {
        role: "assistant",
        content: "Looking.",
        tool_calls: [
          { id: "call_1", type: "function", function: { name: "sylo", arguments: '{"command":"look"}' } },
          { id: "call_2", type: "function", function: { name: "sylo", arguments: '{"command":"zoom"}' } },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "(see attached image)" },
      { role: "tool", tool_call_id: "call_2", content: "No result provided" },
      {
        role: "user",
        content: [
          { type: "text", text: "Attached image(s) from tool result:" },
          { type: "image_url", image_url: { url: "data:image/png;base64,aGk=" } },
        ],
      },
      { role: "user", content: "Go on" },
    ]);
  });

  it("closes a call with no result as one whose outcome is unknown for a run that asks for it (lab's), and as it always did for every other", () => {
    const context: Transcript = {
      messages: [
        { role: "user", content: "Send it", timestamp: 0 },
        reply([{ type: "toolCall", id: "call_1", name: "sylo", arguments: { command: "sylo mail send --to ann" } }]),
        { role: "user", content: "Did it go?", timestamp: 2 },
      ],
    };
    const closed = (body: PrivateChatRequest): unknown => body.messages.find((message) => message.role === "tool");
    const asked = buildChatRequest(config, context, {}, { orphansUnknown: true });
    expect(closed(asked)).toEqual({ role: "tool", tool_call_id: "call_1", content: UNKNOWN_RESULT });
    // it says what is true and what to do about it, and names no command or word of the call's
    expect(UNKNOWN_RESULT).toMatch(/may or may not have run/);
    expect(UNKNOWN_RESULT).toMatch(/only reads, run it again/);
    expect(UNKNOWN_RESULT).toMatch(/check how things stand first/);
    // a call the person stopped is closed with the same words: it is not made again on the strength of "it did not happen" alone
    expect(UNKNOWN_RESULT).toMatch(/and the person still wants it/);
    expect(UNKNOWN_RESULT).toMatch(/if they stopped you, do not repeat it unless they ask/);
    // the default mode's request is byte for byte what it was
    const plain = buildChatRequest(config, context, {});
    expect(closed(plain)).toEqual({ role: "tool", tool_call_id: "call_1", content: "No result provided" });
    expect(JSON.stringify(buildChatRequest(config, context, {}, { orphansUnknown: false }))).toBe(JSON.stringify(plain));
    // a transcript with no orphan is the same request either way
    const whole: Transcript = { messages: [{ role: "user", content: "Hi", timestamp: 0 }] };
    expect(JSON.stringify(buildChatRequest(config, whole, {}, { orphansUnknown: true }))).toBe(JSON.stringify(buildChatRequest(config, whole, {})));
  });
});

describe("reasoning replay", () => {
  const details = [{ type: "reasoning.text", text: "Think.", format: "unknown", index: 0 }];

  it("sends OpenRouter's reasoning details back verbatim, with DeepSeek's reasoning_content", () => {
    const body = buildChatRequest(
      config,
      {
        messages: [
          reply(
            [
              { type: "thinking", thinking: "Think.", thinkingSignature: JSON.stringify(details) },
              { type: "text", text: "Done." },
            ],
            "stop",
          ),
        ],
      },
      {},
    );
    expect(body.messages).toEqual([{ role: "assistant", content: "Done.", reasoning_details: details, reasoning_content: "" }]);
  });

  it("falls back to the plaintext under the field it arrived in", () => {
    const plain = reply(
      [
        { type: "thinking", thinking: "Think.", thinkingSignature: "reasoning" },
        { type: "text", text: "Done." },
      ],
      "stop",
    );
    const native = reply(
      [
        { type: "thinking", thinking: "Think.", thinkingSignature: "reasoning_content" },
        { type: "text", text: "Done." },
      ],
      "stop",
    );
    expect(buildChatRequest(config, { messages: [plain] }, {}).messages).toEqual([
      { role: "assistant", content: "Done.", reasoning: "Think.", reasoning_content: "" },
    ]);
    expect(buildChatRequest(config, { messages: [native] }, {}).messages).toEqual([{ role: "assistant", content: "Done.", reasoning_content: "Think." }]);
  });

  it("adds no reasoning_content for other models, and drops all reasoning when asked", () => {
    const message = reply(
      [
        { type: "thinking", thinking: "Think.", thinkingSignature: JSON.stringify(details) },
        { type: "text", text: "Done." },
      ],
      "stop",
    );
    expect(buildChatRequest(otherModel, { messages: [message] }, {}).messages).toEqual([{ role: "assistant", content: "Done.", reasoning_details: details }]);
    expect(buildChatRequest(config, { messages: [message] }, {}, { stripReasoning: true }).messages).toEqual([
      { role: "assistant", content: "Done.", reasoning_content: "" },
    ]);
  });
});

describe("a request that carries a picture", () => {
  const picture: Transcript = {
    messages: [
      { role: "system", content: "You are the person's Sylo.", toolsAdded: [tool("sylo")], timestamp: 0 },
      {
        role: "user",
        content: [
          { type: "text", text: "What is this?" },
          { type: "image", data: "aGk", mimeType: "image/webp" },
        ],
        timestamp: 1,
      },
    ],
  };
  const fallbacks = new ModelConfig({
    model: "deepseek/deepseek-v4.1-flash-1017",
    baseUrl: "https://openrouter.example.com/api/v1",
    apiKey: "test-key",
    purpose: "background",
    fallbackModel: "openai/gpt-oss-120b",
  });

  it("names no fallback model, since the fallback reads text only: the same model is retried instead, never a model that would answer without the picture", () => {
    const words = buildChatRequest(fallbacks, transcript, {});
    expect(words.models).toEqual(["deepseek/deepseek-v4.1-flash-1017", "openai/gpt-oss-120b"]);
    const seen = buildChatRequest(fallbacks, picture, {});
    expect(seen.model).toBe("deepseek/deepseek-v4.1-flash-1017");
    expect(seen).not.toHaveProperty("models");
    expect(seen.provider).toMatchObject({ zdr: true, data_collection: "deny", require_parameters: true });
  });

  it("sends the picture as a data URL beside the words, with zero retention", () => {
    const seen = buildChatRequest(config, picture, {});
    expect(seen.messages.at(-1)).toEqual({
      role: "user",
      content: [
        { type: "text", text: "What is this?" },
        { type: "image_url", image_url: { url: "data:image/webp;base64,aGk" } },
      ],
    });
    expect(seen.provider).toMatchObject({ data_collection: "deny", zdr: true });
  });

  it("counts a picture as 6000 characters when a lost attempt is booked, not the characters it is encoded in", () => {
    const small = { messages: [{ role: "user", content: "hello" }] };
    const big = { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: `data:image/webp;base64,${"A".repeat(400_000)}` } }] }] };
    expect(requestChars(small)).toBe(JSON.stringify(small).length);
    expect(requestChars(big)).toBeLessThan(6_200);
    expect(requestChars(big)).toBeGreaterThanOrEqual(6_000);
    const two = { messages: [big.messages[0], big.messages[0]] };
    expect(requestChars(two)).toBeGreaterThanOrEqual(12_000);
  });
});

describe("the thinking level a model lists", () => {
  const on = (model: string): ModelConfig => new ModelConfig({ model, baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key" });
  const sent = (model: string, levels: readonly (ModelStreamOptions["reasoning"] | undefined)[]): unknown[] =>
    levels.map((reasoning) => buildChatRequest(on(model), transcript, reasoning === undefined ? {} : { reasoning }).reasoning.effort);

  // Breaks if a level DeepSeek does not list (medium, which lab's chat turns ask for) is sent as it is, leaving the choice to whichever host serves it.
  it("sends DeepSeek V4.1 Flash only the levels it lists: medium as low, xhigh as high, minimal as low, and the rest as asked", () => {
    for (const model of ["deepseek/deepseek-v4.1-flash-1017", "deepseek/deepseek-v4.1-flash"]) {
      expect(sent(model, ["minimal", "low", "medium", "high", "xhigh", "max", undefined])).toEqual(["low", "low", "low", "high", "high", "max", "none"]);
    }
  });

  // Breaks if minimal, which Haiku 5.5 does not list, is sent as it is, or if a level it lists is moved.
  it("sends Claude Haiku 5.5 every level it lists as asked, and minimal as low", () => {
    expect(sent("anthropic/claude-haiku-5.5", ["minimal", "low", "medium", "high", "xhigh", "max", undefined])).toEqual([
      "low",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "none",
    ]);
  });

  // Breaks if gpt-oss-120b, whose thinking cannot be turned off, is sent none (refused with a 400 and asked again) or a level above high.
  it("sends gpt-oss-120b none and minimal as low, and xhigh and max as high", () => {
    expect(sent("openai/gpt-oss-120b", ["minimal", "low", "medium", "high", "xhigh", "max", undefined])).toEqual([
      "low",
      "low",
      "medium",
      "high",
      "high",
      "high",
      "low",
    ]);
  });

  // Guard: a model the table does not name is sent every level as today.
  it("sends a model it has not measured every level as asked", () => {
    expect(sent("vendor/other-model", ["minimal", "low", "medium", "high", "xhigh", "max", undefined])).toEqual([
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "none",
    ]);
  });
});
