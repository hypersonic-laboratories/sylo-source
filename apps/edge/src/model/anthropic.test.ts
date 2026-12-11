// Anthropic's Messages API for the person's own key (client protocol, rules 900, 907 and 923): the request a call is turned into, its stream read back as
// the chunks every provider's is, and how its failures are told. The streams are written to Anthropic's documented event order; no real key was available.
import { describe, expect, it } from "vitest";
import { AnthropicStream, cleanToolId, messagesBody } from "./anthropic.ts";
import { readModelConfig } from "./config.ts";
import type { Transcript } from "./contract.ts";
import { ModelEventStream } from "./event-stream.ts";
import { ANTHROPIC } from "./provider-fixtures.ts";
import type { ChatRequestBody, FetchFn } from "./request.ts";
import type { SpendGuard } from "./spend.ts";
import { createModelStreamFn, type ModelCallReport } from "./stream-fn.ts";

// biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
const KEY = "sk-ant-api03-EXAMPLE-0123456789abcdef";
const SYLO_URL = "https://sylo.example.invalid/api/v1";
const FAST = { connectMs: 300, firstTokenMs: 300, totalMs: 3_000, retryBaseMs: 1, retryMaxDelayMs: 50, retryWindowMs: 0 };

const base: ChatRequestBody = {
  model: "claude-sonnet-4-5",
  messages: [{ role: "system", content: "You are the person's Sylo." }],
  stream: true,
  stream_options: { include_usage: true },
  provider: { data_collection: "deny", zdr: true },
  reasoning: { effort: "none" },
};
const body = (over: Partial<ChatRequestBody>): ChatRequestBody => ({ ...base, ...over });

describe("the Messages request a call becomes", () => {
  it("puts the system prompt in `system` with the one cache breakpoint on its last block, and drops OpenRouter's members", () => {
    const sent = messagesBody(
      body({
        messages: [
          { role: "system", content: "You are the person's Sylo." },
          { role: "system", content: "Today is Monday." },
          { role: "user", content: "When is the dentist?" },
        ],
        max_tokens: 300,
        temperature: 0.4,
      }),
    ) as Record<string, unknown>;
    expect(sent).toEqual({
      model: "claude-sonnet-4-5",
      max_tokens: 300,
      stream: true,
      system: [
        { type: "text", text: "You are the person's Sylo." },
        { type: "text", text: "Today is Monday.", cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: [{ type: "text", text: "When is the dentist?" }] }],
      temperature: 0.4,
    });
  });

  it("turns tool calls into tool_use blocks and their results into one user turn of tool_result blocks, with ids Anthropic takes", () => {
    const sent = messagesBody(
      body({
        messages: [
          { role: "system", content: "S" },
          { role: "user", content: "Check two things." },
          {
            role: "assistant",
            content: "On it.",
            tool_calls: [
              { id: "call.one|x", type: "function", function: { name: "sylo", arguments: '{"command":"mail count"}' } },
              { id: "call_two", type: "function", function: { name: "sylo", arguments: "not json" } },
            ],
            reasoning: "kept out",
          },
          { role: "tool", tool_call_id: "call.one|x", content: "3 unread" },
          { role: "tool", tool_call_id: "call_two", content: "" },
        ],
        tools: [
          {
            type: "function",
            function: { name: "sylo", description: "Run a command", parameters: { type: "object", properties: { command: { type: "string" } } } },
          },
        ],
        tool_choice: "auto",
      }),
    ) as { messages: unknown[]; tools: unknown[]; tool_choice: unknown; max_tokens: number };
    expect(sent.max_tokens).toBe(16_384);
    expect(sent.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Check two things." }] },
      {
        role: "assistant",
        content: [
          { type: "text", text: "On it." },
          { type: "tool_use", id: cleanToolId("call.one|x"), name: "sylo", input: { command: "mail count" } },
          { type: "tool_use", id: "call_two", name: "sylo", input: {} },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: cleanToolId("call.one|x"), content: "3 unread" },
          { type: "tool_result", tool_use_id: "call_two", content: "(no output)" },
        ],
      },
    ]);
    expect(sent.tools).toEqual([{ name: "sylo", description: "Run a command", input_schema: { type: "object", properties: { command: { type: "string" } } } }]);
    expect(sent.tool_choice).toEqual({ type: "auto" });
    expect(JSON.stringify(sent)).not.toContain("kept out");
  });

  it("joins two turns of one role, leaves out an empty text block, and keeps a picture carried in the request but no address", () => {
    const sent = messagesBody(
      body({
        messages: [
          { role: "user", content: "First." },
          {
            role: "user",
            content: [
              { type: "text", text: "  " },
              { type: "text", text: "Second." },
              { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
              { type: "image_url", image_url: { url: "https://evil.example/x.png" } },
            ],
          },
        ],
      }),
    ) as { messages: { content: unknown[] }[] };
    expect(sent.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "First." },
          { type: "text", text: "Second." },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
        ],
      },
    ]);
  });

  it("cleans a tool id the same way each time, to what Anthropic takes, and leaves one that is fine alone", () => {
    const taken = /^[A-Za-z0-9_-]{1,64}$/;
    for (const id of ["call.one|x", "", "a".repeat(100), "a b", "é"]) {
      expect(cleanToolId(id), id).toMatch(taken);
      expect(cleanToolId(id), id).toBe(cleanToolId(id));
    }
    expect(cleanToolId("call.one|x")).toMatch(/^call_one_x_[0-9a-f]{14}$/);
    expect(cleanToolId("")).toMatch(/^call_[0-9a-f]{14}$/);
    expect(cleanToolId("toolu_01AbC-9")).toBe("toolu_01AbC-9");
    expect(cleanToolId("a".repeat(64))).toBe("a".repeat(64));
  });

  it("keeps two ids apart that would clean to the same words (M3)", () => {
    const longer = (tail: string): string => `${"x".repeat(80)}${tail}`;
    const pairs: [string, string][] = [
      ["a.b", "a:b"],
      ["a.b", "a_b"],
      [longer("one"), longer("two")],
    ];
    for (const [first, second] of pairs) {
      expect(cleanToolId(first), `${first} and ${second}`).not.toBe(cleanToolId(second));
    }
  });

  it("sends a transcript whose tool ids would collide as distinct tool_use ids, each result next to its call", () => {
    const calls = ["a.b", "a:b", "a_b"];
    const sent = messagesBody(
      body({
        messages: [
          { role: "user", content: "Do three." },
          {
            role: "assistant",
            content: null,
            tool_calls: calls.map((id) => ({ id, type: "function" as const, function: { name: "sylo", arguments: "{}" } })),
          },
          ...calls.map((id) => ({ role: "tool" as const, tool_call_id: id, content: `result ${id}` })),
        ],
      }),
    ) as { messages: { content: { type: string; id?: string; tool_use_id?: string; content?: string }[] }[] };
    const uses = sent.messages[1]?.content.map((block) => block.id) ?? [];
    const results = sent.messages[2]?.content.map((block) => block.tool_use_id) ?? [];
    expect(new Set(uses).size).toBe(3);
    expect(results).toEqual(uses);
    expect(sent.messages[2]?.content.map((block) => block.content)).toEqual(calls.map((id) => `result ${id}`));
    for (const id of uses) {
      expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    }
  });

  it("numbers a later id that lands on one already taken, whatever it looked like", () => {
    // `a_b_<tag of a.b>` is itself a fine id; a later raw id that cleans to exactly it must not share it.
    const taken = cleanToolId("a.b");
    const sent = messagesBody(
      body({
        messages: [
          { role: "user", content: "Two." },
          {
            role: "assistant",
            content: null,
            tool_calls: ["a.b", taken].map((id) => ({ id, type: "function" as const, function: { name: "sylo", arguments: "{}" } })),
          },
        ],
      }),
    ) as { messages: { content: { id?: string }[] }[] };
    const uses = sent.messages[1]?.content.map((block) => block.id) ?? [];
    expect(uses[0]).toBe(taken);
    expect(uses[1]).not.toBe(taken);
    expect(new Set(uses).size).toBe(2);
  });
});

// Anthropic's documented stream: message_start, content blocks (start, deltas, stop), message_delta with the stop reason and the final usage, message_stop.
const sse = (...events: [string, unknown][]): string => events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("");
const START = [
  "message_start",
  {
    type: "message_start",
    message: {
      id: "msg_EXAMPLE",
      model: "claude-sonnet-4-5",
      usage: { input_tokens: 25, cache_read_input_tokens: 1000, cache_creation_input_tokens: 40, output_tokens: 1 },
    },
  },
] as [string, unknown];
const END = (reason: string, output = 15): [string, unknown] => [
  "message_delta",
  { type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: output } },
];
const STOP: [string, unknown] = ["message_stop", { type: "message_stop" }];

const TEXT = sse(
  START,
  ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
  ["ping", { type: "ping" }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Thursday " } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "at 9." } }],
  ["content_block_stop", { type: "content_block_stop", index: 0 }],
  END("end_turn"),
  STOP,
);

const TOOL = sse(
  START,
  ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Checking." } }],
  ["content_block_stop", { type: "content_block_stop", index: 0 }],
  ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_01EXAMPLE", name: "sylo", input: {} } }],
  ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"command":' } }],
  ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"mail count"}' } }],
  ["content_block_stop", { type: "content_block_stop", index: 1 }],
  END("tool_use", 40),
  STOP,
);

const ERROR_AFTER_TEXT = sse(
  START,
  ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Half a" } }],
  ["error", { type: "error", error: { type: "overloaded_error", message: `Overloaded for ${KEY}` } }],
);

describe("Anthropic's stream, read back as chunks", () => {
  it("makes text deltas, the stop reason and the usage with the cache reads counted apart", () => {
    const stream = new AnthropicStream();
    const chunks = [
      ...stream.feed({
        type: "message_start",
        message: { id: "m", model: "claude-x", usage: { input_tokens: 25, cache_read_input_tokens: 1000, cache_creation_input_tokens: 40 } },
      }),
      ...stream.feed({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } }),
      ...stream.feed({ type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 7 } }),
    ];
    expect(chunks[0]).toMatchObject({ id: "m", model: "claude-x" });
    expect(chunks[1]).toEqual({ choices: [{ delta: { content: "Hi" } }] });
    expect(chunks[2]).toMatchObject({
      choices: [{ finish_reason: "length" }],
      usage: { prompt_tokens: 1065, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 1000, cache_write_tokens: 40 } },
    });
  });

  it("numbers tool calls apart from the blocks, whatever the order of text and thinking", () => {
    const stream = new AnthropicStream();
    stream.feed({ type: "content_block_start", index: 0, content_block: { type: "text" } });
    const start = stream.feed({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "sylo" } });
    const more = stream.feed({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t2", name: "sylo" } });
    expect(start[0]).toMatchObject({ choices: [{ delta: { tool_calls: [{ index: 0, id: "t1" }] } }] });
    expect(more[0]).toMatchObject({ choices: [{ delta: { tool_calls: [{ index: 1, id: "t2" }] } }] });
    expect(stream.feed({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "{}" } })[0]).toMatchObject({
      choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: "{}" } }] } }],
    });
    expect(stream.feed({ type: "something_a_later_api_adds" })).toEqual([]);
  });
});

function source(): {
  MODEL_ID: string;
  MODEL_BASE_URL: string;
  OPENROUTER_API_KEY: string;
  own: { provider: "anthropic"; model: string; apiKey: string; fallback: boolean };
} {
  return {
    MODEL_ID: "deepseek/deepseek-v4.1-flash",
    MODEL_BASE_URL: SYLO_URL,
    OPENROUTER_API_KEY: "sylo-test-key",
    own: { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: KEY, fallback: true },
  };
}

type Reply = () => Response;
/** A reply that depends on the address called: the person's provider answers this way, Sylo's model that way. */
type ReplyByUrl = (url: string) => Reply;
const reply =
  (text: string): Reply =>
  () =>
    new Response(new TextEncoder().encode(text), { headers: { "content-type": "text/event-stream" } });
const error =
  (status: number, answer: string): Reply =>
  () =>
    new Response(answer, { status });

const transcript: Transcript = {
  messages: [
    { role: "system", content: "You are the person's Sylo.", timestamp: 0 },
    { role: "user", content: "When is the dentist?", timestamp: 1 },
  ],
};

async function run(replies: (Reply | ReplyByUrl)[], spend?: SpendGuard) {
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const send: FetchFn = (url, init) => {
    sent.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    const next = replies[sent.length - 1];
    if (next === undefined) {
      return Promise.reject(new Error("unexpected request"));
    }
    const picked = typeof next === "function" && next.length === 1 ? (next as ReplyByUrl)(url) : (next as Reply);
    return Promise.resolve(picked());
  };
  const reports: ModelCallReport[] = [];
  const streamFn = createModelStreamFn({
    config: readModelConfig(source(), "turn", false, true),
    newStream: () => new ModelEventStream(),
    fetch: send,
    limits: FAST,
    onCallEnd: (report) => reports.push(report),
    guard: spend,
  });
  const message = await streamFn(undefined, transcript, { temperature: 0.4, maxTokens: 200 }).result();
  return { message, sent, report: reports[0] };
}

const NO_SPARKS: SpendGuard = { allows: () => false, allowsOwn: () => true, record: () => undefined };

describe("a call on a Claude model with the person's key", () => {
  it("goes to Anthropic's Messages address with x-api-key, and reads text, usage and the cache", async () => {
    const { message, sent, report } = await run([reply(TEXT)]);
    expect(sent[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(sent[0]?.headers.get("x-api-key")).toBe(KEY);
    expect(sent[0]?.headers.get("authorization")).toBeNull();
    expect(sent[0]?.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(sent[0]?.body).toMatchObject({ model: "claude-sonnet-4-5", max_tokens: 200, system: [{ type: "text", cache_control: { type: "ephemeral" } }] });
    expect(message.stopReason).toBe("stop");
    expect(message.content).toEqual([{ type: "text", text: "Thursday at 9." }]);
    expect(message.usage).toMatchObject({ input: 25, output: 15, cacheRead: 1000, cacheWrite: 40 });
    expect(report?.own).toEqual({ provider: "anthropic", fellBack: false, ok: true });
  });

  it("reads a tool call with its arguments joined from the partial JSON", async () => {
    const { message } = await run([reply(TOOL)]);
    expect(message.stopReason).toBe("toolUse");
    expect(message.content).toMatchObject([
      { type: "text", text: "Checking." },
      { type: "toolCall", id: "toolu_01EXAMPLE", name: "sylo", arguments: { command: "mail count" } },
    ]);
  });

  it("falls back to Sylo's model on Anthropic's 529, its empty balance and its wrong key, saying why", async () => {
    for (const [answer, problem] of [
      [ANTHROPIC.overloaded, "overloaded"],
      [ANTHROPIC.outOfCredit, "no_money"],
      [ANTHROPIC.wrongKey, "refused"],
    ] as const) {
      const spend: SpendGuard = { allows: () => true, allowsOwn: () => true, record: () => undefined };
      const provider: ReplyByUrl = (url) => (url === "https://api.anthropic.com/v1/messages" ? error(answer.status, answer.body) : reply(TEXT_OPENAI));
      const { message, sent, report } = await run(
        Array.from({ length: 5 }, () => provider),
        spend,
      );
      expect(message.stopReason, problem).toBe("stop");
      expect(sent.at(-1)?.url).toBe(`${SYLO_URL}/chat/completions`);
      expect(report?.own).toEqual({ provider: "anthropic", problem, fellBack: true, ok: false });
    }
  });

  it("tells an error inside a begun stream by its kind, with nothing of its words, and does not fall back over words already shown", async () => {
    const { message, sent, report } = await run([reply(ERROR_AFTER_TEXT)], NO_SPARKS);
    expect(sent).toHaveLength(1);
    expect(message.stopReason).toBe("error");
    expect(message.rawStopReason).toBe("problem:overloaded");
    expect(report?.own).toEqual({ provider: "anthropic", problem: "overloaded", fellBack: false, ok: false });
    expect(JSON.stringify(message)).not.toContain(KEY);
    expect(JSON.stringify(message)).not.toContain("Overloaded for");
  });

  it("names the kind on the failed reply when Sylo's model cannot answer in its place, so the turn can say it", async () => {
    for (const [answer, kind] of [
      [ANTHROPIC.overloaded, "overloaded"],
      [ANTHROPIC.noModel, "bad_model"],
      [ANTHROPIC.down, "down"],
    ] as const) {
      const provider: ReplyByUrl = (url) => (url === "https://api.anthropic.com/v1/messages" ? error(answer.status, answer.body) : error(500, "{}"));
      const { message } = await run(
        Array.from({ length: 5 }, () => provider),
        NO_SPARKS,
      );
      expect(message.rawStopReason, kind).toBe(`problem:${kind}`);
    }
  });
});

const TEXT_OPENAI = `data: {"id":"gen-1","model":"deepseek/deepseek-v4.1-flash","choices":[{"index":0,"delta":{"role":"assistant","content":"Thursday at 9."},"finish_reason":null}]}

data: {"id":"gen-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"cost":0.0001}}

data: [DONE]

`;
