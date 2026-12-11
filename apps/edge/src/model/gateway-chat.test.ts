import { describe, expect, it } from "vitest";
import { readModelConfig } from "./config.ts";
import { type GatewayToolUse, gatewayChatFromEnv, gatewayRequest } from "./gateway-chat.ts";
import { REASONING_AND_TOOL_CALLS, TEXT_REPLY } from "./openrouter-fixtures.ts";
import type { FetchFn } from "./request.ts";

const env = { MODEL_ID: "deepseek/deepseek-v4.1-flash-1017", MODEL_BASE_URL: "https://openrouter.example.com/api/v1", OPENROUTER_API_KEY: "test-key" };
const encoder = new TextEncoder();

function typed(text: string): string {
  const head = '"provider":"OpenInference","model":"deepseek/deepseek-v4.1-flash","object":"chat.completion.chunk","created":1790000000';
  const chunk = (delta: unknown, reason: string | null): string =>
    `data: ${JSON.stringify({ id: "gen-say", ...JSON.parse(`{${head}}`), choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
  return `${chunk({ role: "assistant", content: text }, null)}${chunk({}, "stop")}data: [DONE]\n\n`;
}

async function answered(reply: string, withTools = true): Promise<GatewayToolUse[]> {
  const told: GatewayToolUse[] = [];
  const send: FetchFn = () => Promise.resolve(new Response(encoder.encode(reply), { headers: { "content-type": "text/event-stream" } }));
  const chat = gatewayChatFromEnv(env, send, "turn", undefined, (used) => told.push(used));
  const body = { messages: [{ role: "user", content: "hi" }], ...(withTools ? { tools: [{ type: "function", function: { name: "sylo" } }] } : {}) };
  const called = await chat?.call(body, new AbortController().signal);
  await called?.relay(() => undefined);
  return told;
}

describe("a home's chat call that offers tools", () => {
  it("counts the tool calls the reply made", async () => {
    expect(await answered(REASONING_AND_TOOL_CALLS)).toEqual([{ upstream: "ExampleHost", toolsOffered: 1, toolCalls: 2, typedCommands: 0 }]);
  });

  it("counts the commands an endpoint typed instead, by the endpoint that served them", async () => {
    expect(await answered(typed("on it\nsylo remind add --text stretch --at 08:00"))).toEqual([
      { upstream: "OpenInference", toolsOffered: 1, toolCalls: 0, typedCommands: 1 },
    ]);
  });

  it("finds nothing in a plain answer, and says nothing for a request that offered no tools", async () => {
    expect(await answered(TEXT_REPLY)).toEqual([{ upstream: "ExampleHost", toolsOffered: 1, toolCalls: 0, typedCommands: 0 }]);
    expect(await answered(typed("sylo remind --text x"), false)).toEqual([]);
  });
});

describe("a home's chat call that names a response format (the home spec, rule 27)", () => {
  async function call(
    purpose: "turn" | "background" | "router",
    responseFormat: unknown,
  ): Promise<{ sent: { body: Record<string, unknown> }[]; status: number; text: string }> {
    const sent: { body: Record<string, unknown> }[] = [];
    const send: FetchFn = (_url, init) => {
      sent.push({ body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return Promise.resolve(new Response(encoder.encode(TEXT_REPLY), { headers: { "content-type": "text/event-stream" } }));
    };
    const chat = gatewayChatFromEnv({ ...env, BACKGROUND_MODEL_ID: "openai/gpt-oss-120b" }, send, purpose);
    const answer = await chat?.call({ messages: [{ role: "user", content: "hi" }], response_format: responseFormat }, new AbortController().signal);
    let text = "";
    await answer?.relay((chunk) => {
      text += new TextDecoder().decode(chunk);
    });
    return { sent, status: answer?.status ?? 0, text };
  }

  const schema = { type: "json_schema", json_schema: { name: "facts", strict: true, schema: { type: "object" } } };

  it("passes a format on as it was named, on a background call and on a turn, neither throwing nor dropping it", async () => {
    for (const format of [
      { type: "json_object" },
      { type: "text" },
      schema,
      { type: "json_schema", json_schema: { name: "facts", schema: { type: "object" } } },
    ]) {
      for (const purpose of ["background", "turn", "router"] as const) {
        const run = await call(purpose, format);
        expect(run.status).toBe(200);
        expect(run.sent).toHaveLength(1);
        expect(run.sent[0]?.body.response_format).toEqual(format);
      }
    }
  });

  it("answers an object that is no response format with the provider's 400, sending nothing", async () => {
    for (const format of [
      {},
      { type: "xml" },
      { type: "json_object", extra: 1 },
      { type: "json_schema", json_schema: { name: "a b", schema: {} } },
      { type: "json_schema" },
      [],
    ]) {
      const run = await call("background", format);
      expect(run.sent).toHaveLength(0);
      expect(run.status).toBe(400);
      expect(JSON.parse(run.text)).toMatchObject({ error: { code: 400 } });
    }
  });
});

describe("a home's chat call's reasoning (the home spec, rule 27)", () => {
  const background = readModelConfig({ ...env, BACKGROUND_MODEL_ID: "openai/gpt-oss-120b" }, "background");
  const messages = [{ role: "user", content: "pick the stories" }];

  it("gives a default effort the home named none for the room a cloud call gets, so its thinking doesn't take the reply's cap", () => {
    expect(background.defaultReasoning).toBe("low");
    const request = gatewayRequest(background, { messages, max_tokens: 1500 });
    expect(request).toMatchObject({ reasoning: { effort: "low" }, max_tokens: 2524 });
  });

  it("leaves the cap as named when the home names an effort, and when the model has no default", () => {
    expect(gatewayRequest(background, { messages, max_tokens: 1500, reasoning: { effort: "low" } })).toMatchObject({
      reasoning: { effort: "low" },
      max_tokens: 1500,
    });
    expect(gatewayRequest(background, { messages, max_tokens: 1500, reasoning: { effort: "high" } })).toMatchObject({
      reasoning: { effort: "high" },
      max_tokens: 1500,
    });
    const turn = readModelConfig(env, "turn");
    expect(turn.defaultReasoning).toBeUndefined();
    expect(gatewayRequest(turn, { messages, max_tokens: 1500 })).toMatchObject({ reasoning: { effort: "none" }, max_tokens: 1500 });
  });
});

describe("a home's chat call's reasoning on a model that lists its levels", () => {
  const messages = [{ role: "user", content: "pick the stories" }];

  // Breaks if the gateway sends DeepSeek the medium a home's lab chat turn names (the gateway's row takes low, medium and high), a level DeepSeek does not list.
  it("is sent at the level the model lists nearest to the one the home named, as a cloud call is", () => {
    const turn = readModelConfig(env, "turn");
    expect(gatewayRequest(turn, { messages, reasoning: { effort: "medium" } }).reasoning).toEqual({ effort: "low" });
    expect(gatewayRequest(turn, { messages, reasoning: { effort: "high" } }).reasoning).toEqual({ effort: "high" });
    const other = readModelConfig({ ...env, MODEL_ID: "vendor/other-model" }, "turn");
    expect(gatewayRequest(other, { messages, reasoning: { effort: "medium" } }).reasoning).toEqual({ effort: "medium" });
  });
});
