// The person's ChatGPT plan as their model (client protocol, rules 944 and 945), in workerd against recorded-shape Responses streams: the request a
// call becomes, the reply's events told as chat-completions chunks (text, tool calls, usage), a plan limit before and inside the stream, a sign-out
// after one failed refresh, and a stream that ends before `response.completed`. No call leaves the test.
import { describe, expect, it } from "vitest";
import { chatgptHttpError, chatgptKind, chatgptSaid, ResponsesStream, resetAtOf, responsesBody } from "./chatgpt.ts";
import { type OwnLink, readModelConfig } from "./config.ts";
import type { Transcript } from "./contract.ts";
import { ModelCallError } from "./errors.ts";
import { ModelEventStream } from "./event-stream.ts";
import type { ChatRequestBody, FetchFn } from "./request.ts";
import { createModelStreamFn, type ModelCallReport } from "./stream-fn.ts";

const SYLO_URL = "https://sylo.example.invalid/api/v1";
const FAST = { connectMs: 300, firstTokenMs: 300, totalMs: 3_000, retryBaseMs: 1, retryMaxDelayMs: 50, retryWindowMs: 0 };
/** Sylo's own model's reply, in chat-completions chunks, for a turn that falls back. */
const SYLO_REPLY_TEXT = `data: ${JSON.stringify({ choices: [{ delta: { content: "Thursday at 9." } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 4 } })}\n\ndata: [DONE]\n\n`;

const NOW = Date.UTC(2026, 9, 27, 12);

function body(overrides: Partial<ChatRequestBody>): ChatRequestBody {
  return {
    model: "gpt-6.1-sol",
    messages: [],
    stream: true,
    stream_options: { include_usage: true },
    provider: { data_collection: "deny", zdr: true } as never,
    reasoning: { effort: "low" },
    ...overrides,
  } as ChatRequestBody;
}

/** A Responses stream as OpenAI sends it: `event:` and `data:` lines. */
function sse(events: readonly object[]): string {
  return events.map((event) => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

const TEXT_REPLY = [
  { type: "response.created", response: { id: "resp_1", model: "gpt-6.1-sol" } },
  { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1" } },
  { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, delta: "Your dentist " },
  { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, delta: "is at 3 pm." },
  { type: "response.output_text.done", item_id: "msg_1", output_index: 0, text: "Your dentist is at 3 pm." },
  { type: "response.completed", response: { id: "resp_1", usage: { input_tokens: 120, output_tokens: 9, input_tokens_details: { cached_tokens: 100 } } } },
];

const TOOL_REPLY = [
  { type: "response.created", response: { id: "resp_2", model: "gpt-6.1-sol" } },
  {
    type: "response.output_item.added",
    output_index: 0,
    item: { type: "function_call", id: "fc_1", call_id: "call_a", name: "calendar_search", arguments: "" },
  },
  { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 0, delta: '{"q":' },
  { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 0, delta: '"dentist"}' },
  { type: "response.output_item.added", output_index: 1, item: { type: "function_call", id: "fc_2", call_id: "call_b", name: "mail_search", arguments: "" } },
  { type: "response.function_call_arguments.delta", item_id: "fc_2", output_index: 1, delta: "{}" },
  { type: "response.completed", response: { id: "resp_2", usage: { input_tokens: 50, output_tokens: 20 } } },
];

describe("the Responses request a call on a ChatGPT plan becomes", () => {
  it("puts the system prompt in instructions, a later system message as a developer one, and leaves out what the plan route refuses", () => {
    const sent = responsesBody(
      body({
        messages: [
          { role: "system", content: "You are the person's Sylo." },
          { role: "user", content: "When is the dentist?" },
          { role: "system", content: "Tools changed." },
        ],
        max_tokens: 300,
        temperature: 0.4,
      }),
    );
    expect(sent).toEqual({
      model: "gpt-6.1-sol",
      instructions: "You are the person's Sylo.",
      input: [
        { role: "user", content: [{ type: "input_text", text: "When is the dentist?" }] },
        { role: "developer", content: [{ type: "input_text", text: "Tools changed." }] },
      ],
      reasoning: { effort: "low" },
      store: false,
      stream: true,
    });
    for (const refused of ["max_output_tokens", "max_tokens", "temperature", "provider", "user", "metadata", "previous_response_id", "stream_options"]) {
      expect(sent).not.toHaveProperty(refused);
    }
  });

  it("replays tool calls and their results as function_call and function_call_output items, and pictures as input_image", () => {
    const sent = responsesBody(
      body({
        messages: [
          { role: "system", content: "S" },
          {
            role: "user",
            content: [
              { type: "text", text: "What is this?" },
              { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
            ],
          },
          {
            role: "assistant",
            content: "Looking.",
            tool_calls: [{ id: "call_a", type: "function", function: { name: "calendar_search", arguments: '{"q":"x"}' } }],
          },
          { role: "tool", tool_call_id: "call_a", content: "nothing found" },
        ],
        tools: [
          { type: "function", function: { name: "calendar_search", description: "Search the calendar", parameters: { type: "object", properties: {} } } },
        ],
        reasoning: { effort: "none" },
      }),
    );
    expect(sent.input).toEqual([
      {
        role: "user",
        content: [
          { type: "input_text", text: "What is this?" },
          { type: "input_image", image_url: "data:image/png;base64,AAAA" },
        ],
      },
      { role: "assistant", content: [{ type: "output_text", text: "Looking." }] },
      { type: "function_call", call_id: "call_a", name: "calendar_search", arguments: '{"q":"x"}' },
      { type: "function_call_output", call_id: "call_a", output: "nothing found" },
    ]);
    expect(sent.tools).toEqual([
      { type: "function", name: "calendar_search", description: "Search the calendar", parameters: { type: "object", properties: {} } },
    ]);
    expect(sent.tool_choice).toBe("auto");
    expect(sent).not.toHaveProperty("reasoning");
  });
});

describe("a Responses reply", () => {
  it("is told as text chunks with the usage and a stop at response.completed", () => {
    const stream = new ResponsesStream();
    const chunks = TEXT_REPLY.flatMap((event) => stream.feed(event));
    expect(stream.done).toBe(true);
    expect(chunks.map((chunk) => (chunk as { choices: { delta: { content?: string } }[] }).choices[0]?.delta.content).filter(Boolean)).toEqual([
      "Your dentist ",
      "is at 3 pm.",
    ]);
    expect(chunks.at(-1)).toEqual({
      choices: [{ delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 120, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 100 } },
    });
  });

  it("numbers its function calls as they open and streams their arguments, ending on tool_calls", () => {
    const stream = new ResponsesStream();
    const chunks = TOOL_REPLY.flatMap((event) => stream.feed(event)) as { choices: { delta: { tool_calls?: unknown[] }; finish_reason?: string }[] }[];
    const calls = chunks.flatMap((chunk) => chunk.choices[0]?.delta.tool_calls ?? []);
    expect(calls).toEqual([
      { index: 0, id: "call_a", type: "function", function: { name: "calendar_search", arguments: "" } },
      { index: 0, function: { arguments: '{"q":' } },
      { index: 0, function: { arguments: '"dentist"}' } },
      { index: 1, id: "call_b", type: "function", function: { name: "mail_search", arguments: "" } },
      { index: 1, function: { arguments: "{}" } },
    ]);
    expect(chunks.at(-1)?.choices[0]?.finish_reason).toBe("tool_calls");
  });

  it("throws the plan's trouble when it fails inside the stream, a plan limit as plan_limit", () => {
    const stream = new ResponsesStream();
    stream.feed(TEXT_REPLY[0]);
    let thrown: unknown;
    try {
      stream.feed({ type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit for j@example.com" } } });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ModelCallError);
    expect((thrown as ModelCallError).problem).toBe("plan_limit");
    expect((thrown as ModelCallError).retryable).toBe(false);
    // ChatGPT's own words, which can name the account, are not kept.
    expect((thrown as ModelCallError).message).not.toContain("example.com");
  });
});

describe("a refusal of the plan", () => {
  it("reads to the kinds of rule 944 from its code, else its status", () => {
    expect(chatgptKind(429, "subscription_sharing_usage_limit_exceeded")).toBe("plan_limit");
    expect(chatgptKind(403, "subscription_sharing_user_not_eligible")).toBe("not_eligible");
    expect(chatgptKind(401, "subscription_sharing_invalid_user")).toBe("signed_out");
    expect(chatgptKind(503, "subscription_sharing_usage_unavailable")).toBe("down");
    expect(chatgptKind(400, "subscription_sharing_unsupported_capability")).toBe("bad_model");
    expect(chatgptKind(429, undefined)).toBe("plan_limit");
    expect(chatgptKind(401, undefined)).toBe("signed_out");
    const limit = chatgptHttpError(429, JSON.stringify({ error: { code: "subscription_sharing_usage_limit_exceeded" } }), undefined);
    expect(limit.problem).toBe("plan_limit");
    expect(limit.retryable).toBe(false);
    expect(chatgptHttpError(503, '{"detail":"try later"}', undefined).retryable).toBe(true);
  });

  it("says when the limit resets only when the route's headers say it, never a guess", () => {
    const headers = new Headers({
      "x-codex-primary-used-percent": "100",
      "x-codex-primary-reset-after-seconds": "3600",
      "x-codex-secondary-used-percent": "40",
    });
    expect(resetAtOf(headers, NOW)).toBe(NOW + 3_600_000);
    expect(resetAtOf(new Headers(), NOW)).toBeUndefined();
  });
});

describe("a call on a ChatGPT plan", () => {
  const transcript: Transcript = {
    messages: [
      { role: "system", content: "You are the person's Sylo.", timestamp: 0 },
      { role: "user", content: "When is the dentist?", timestamp: 1 },
    ],
  };

  /** A sign-in whose forced refresh works once, then fails for good, as a rotated token that was reused would. */
  function linked(limits: (number | undefined)[] = []): OwnLink {
    let refreshed = 0;
    return {
      url: "https://api.openai.com/v1/responses",
      headers: [],
      token: async (force) => {
        if (!force) {
          return "kept-token";
        }
        refreshed += 1;
        if (refreshed > 1) {
          throw new ModelCallError("http", "ChatGPT signed Sylo out", { status: 401, problem: "signed_out" });
        }
        return "fresh-token";
      },
      noteLimit: (resetAt) => {
        limits.push(resetAt);
      },
      served: async (model) => model,
    };
  }

  async function run(replies: (() => Response)[], link: OwnLink, fallback = false) {
    const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
    const send: FetchFn = (url, init) => {
      sent.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) as Record<string, unknown> });
      const next = replies[sent.length - 1];
      return next === undefined ? Promise.reject(new Error("unexpected request")) : Promise.resolve(next());
    };
    const reports: ModelCallReport[] = [];
    const source = {
      MODEL_ID: "deepseek/deepseek-v4.1-flash",
      MODEL_BASE_URL: SYLO_URL,
      OPENROUTER_API_KEY: "sylo-test-key",
      own: { provider: "chatgpt" as const, model: "gpt-6.1-sol", apiKey: "signed-in", fallback, link },
    };
    const streamFn = createModelStreamFn({
      config: readModelConfig(source, "turn", false, true),
      newStream: () => new ModelEventStream(),
      fetch: send,
      limits: FAST,
      onCallEnd: (report) => reports.push(report),
    });
    const message = await streamFn(undefined, transcript, { temperature: 0.4, maxTokens: 200 }).result();
    return { message, sent, report: reports[0] };
  }

  const stream = (events: readonly object[]) => () => new Response(new TextEncoder().encode(sse(events)), { headers: { "content-type": "text/event-stream" } });
  const refuse = (status: number, code: string) => () => new Response(JSON.stringify({ error: { code } }), { status });

  it("posts the Responses body with the sign-in's token to OpenAI's API host and reads the reply", async () => {
    const { message, sent, report } = await run([stream(TEXT_REPLY)], linked());
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://api.openai.com/v1/responses");
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer kept-token");
    expect(sent[0]?.body).toMatchObject({ model: "gpt-6.1-sol", store: false, stream: true, instructions: "You are the person's Sylo." });
    expect(sent[0]?.body).not.toHaveProperty("max_output_tokens");
    expect(sent[0]?.body).not.toHaveProperty("temperature");
    expect(message.stopReason).toBe("stop");
    expect(message.content).toEqual([{ type: "text", text: "Your dentist is at 3 pm." }]);
    expect(report?.own).toEqual({ provider: "chatgpt", fellBack: false, ok: true });
  });

  it("refreshes once after a 401 and tries again with the fresh token", async () => {
    const { message, sent } = await run([refuse(401, "subscription_sharing_invalid_user"), stream(TEXT_REPLY)], linked());
    expect(sent.map((one) => one.headers.get("authorization"))).toEqual(["Bearer kept-token", "Bearer fresh-token"]);
    expect(message.content).toEqual([{ type: "text", text: "Your dentist is at 3 pm." }]);
  });

  it("reads as signed out when the refresh after a 401 fails for good, and Sylo's model answers when the person allows it", async () => {
    const link = linked();
    await link.token(true);
    const { message, sent, report } = await run(
      [refuse(401, "subscription_sharing_invalid_user"), () => new Response(SYLO_REPLY_TEXT, { headers: { "content-type": "text/event-stream" } })],
      link,
      true,
    );
    expect(sent.map((one) => one.url)).toEqual(["https://api.openai.com/v1/responses", `${SYLO_URL}/chat/completions`]);
    expect(report?.own).toMatchObject({ provider: "chatgpt", problem: "signed_out", fellBack: true });
    expect(message.stopReason).toBe("stop");
  });

  it("notes a plan limit with no reset time on the official route, retries nothing, and ends the turn as plan_limit with the fallback off", async () => {
    const limits: (number | undefined)[] = [];
    const { message, sent, report } = await run([refuse(429, "subscription_sharing_usage_limit_exceeded")], linked(limits));
    expect(sent).toHaveLength(1);
    expect(limits).toEqual([undefined]);
    expect(message.stopReason).toBe("error");
    expect(report?.own).toMatchObject({ provider: "chatgpt", problem: "plan_limit", fellBack: false });
  });

  it("says the plan doesn't include this on a 403 not eligible", async () => {
    const { report } = await run([refuse(403, "subscription_sharing_user_not_eligible")], linked());
    expect(report?.own).toMatchObject({ problem: "not_eligible" });
  });

  it("runs the model the plan serves, which the sign-in's link names, in place of the one the connection held", async () => {
    const link: OwnLink = { ...linked(), served: async () => "gpt-6-luna" };
    const { sent, message } = await run([stream(TEXT_REPLY)], link);
    expect(sent[0]?.body).toMatchObject({ model: "gpt-6-luna" });
    expect(message.content).toEqual([{ type: "text", text: "Your dentist is at 3 pm." }]);
  });

  it("does not tell the person their plan lacks something when ChatGPT's front door answers 403, and falls back with the status noted", async () => {
    const page = () =>
      new Response("<html><title>Just a moment...</title>Enable JavaScript and cookies to continue</html>", {
        status: 403,
        headers: { "content-type": "text/html" },
      });
    const { message, sent, report } = await run(
      [page, () => new Response(SYLO_REPLY_TEXT, { headers: { "content-type": "text/event-stream" } })],
      linked(),
      true,
    );
    expect(sent).toHaveLength(2);
    expect(report?.own).toMatchObject({ provider: "chatgpt", problem: "down", fellBack: true, status: 403 });
    expect(report?.own?.problem).not.toBe("not_eligible");
    expect(message.stopReason).toBe("stop");
  });

  it("reads the Codex backend's refusal of a model the plan does not serve as bad_model, with the fallback off", async () => {
    const refused = () =>
      new Response(JSON.stringify({ detail: "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account." }), { status: 400 });
    const { message, sent, report } = await run([refused], linked());
    expect(sent).toHaveLength(1);
    expect(report?.own).toMatchObject({ provider: "chatgpt", problem: "bad_model", fellBack: false, status: 400 });
    expect(message.stopReason).toBe("error");
  });

  it("fails a stream that ends before response.completed rather than taking half a reply as whole", async () => {
    const { message } = await run([stream(TEXT_REPLY.slice(0, 3)), stream(TEXT_REPLY.slice(0, 3)), stream(TEXT_REPLY.slice(0, 3))], linked());
    expect(message.stopReason).toBe("error");
  });
});

// What ChatGPT's two doors answer with, replayed in the shapes they have: the Codex backend's `{"detail": ...}` and `{"error": {...}}`, and the HTML page
// Cloudflare puts in front of chatgpt.com. A refusal is read to what is true of the person's plan and nothing more.
describe("what a refusal from ChatGPT means", () => {
  const cloudflarePage = "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Enable JavaScript and cookies to continue</body></html>";
  const kindOf = (code: number, text: string) => chatgptHttpError(code, text, undefined);

  it("does not tell the person their plan lacks something when a 403 says nothing of the plan", () => {
    for (const page of [
      cloudflarePage,
      "",
      '{"detail":"Forbidden"}',
      '{"error":{"message":"Access denied"}}',
      '{"detail":"Workspace access not allowed, please upgrade"}',
    ]) {
      const failure = kindOf(403, page);
      expect(failure.problem, page).toBe("down");
      expect(failure.retryable, page).toBe(false);
    }
  });

  it("reads a 403 that names the plan as the plan's", () => {
    expect(kindOf(403, '{"detail":"Your plan does not include Codex"}').problem).toBe("not_eligible");
    expect(kindOf(403, '{"error":{"message":"This workspace has no subscription for this"}}').problem).toBe("not_eligible");
    expect(kindOf(403, JSON.stringify({ error: { code: "subscription_sharing_user_not_eligible" } })).problem).toBe("not_eligible");
  });

  it("reads the Codex backend's refusal of a model its plan does not serve as that model not being available", () => {
    const detail = JSON.stringify({ detail: "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account." });
    const structured = JSON.stringify({ status: 400, error: { message: "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account." } });
    expect(kindOf(400, detail).problem).toBe("bad_model");
    expect(kindOf(400, structured).problem).toBe("bad_model");
    expect(kindOf(403, detail).problem).toBe("bad_model");
    expect(kindOf(404, '{"detail":"Not Found"}').problem).toBe("bad_model");
  });

  it("does not call a request ChatGPT would not take the model's or the plan's fault", () => {
    expect(kindOf(400, '{"detail":"Unsupported parameter: max_output_tokens"}').problem).toBe("down");
    expect(kindOf(400, cloudflarePage).problem).toBe("down");
    expect(kindOf(422, '{"detail":[{"msg":"field required"}]}').problem).toBe("down");
    expect(kindOf(400, "{}").retryable).toBe(false);
  });

  it("keeps the codes of the plan route and the statuses that say a sign-out, a limit or an outage", () => {
    expect(kindOf(401, '{"detail":"Could not parse your authentication token. Please try signing in again."}').problem).toBe("signed_out");
    expect(kindOf(429, '{"error":{"type":"usage_limit_reached","plan_type":"plus","resets_in_seconds":3600}}').problem).toBe("plan_limit");
    expect(kindOf(429, "{}").problem).toBe("plan_limit");
    expect(kindOf(502, cloudflarePage)).toMatchObject({ problem: "down", retryable: true });
    expect(kindOf(418, "{}").problem).toBeUndefined();
  });

  it("reads what a refusal said without keeping it", () => {
    expect(chatgptSaid('{"detail":"The \'X\' model is not supported"}')).toBe("the 'x' model is not supported");
    expect(chatgptSaid('{"detail":{"message":"Nope","code":"c"}}')).toBe("nope");
    expect(chatgptSaid(cloudflarePage)).toBe("");
    expect(kindOf(400, '{"detail":"The \'x\' model is not supported when using Codex with a ChatGPT account."}').message).not.toMatch(/model|supported|x/);
  });
});
