import { withHiddenCallIds } from "@sylo/loop/agent-run";
import { describe, expect, it } from "vitest";
import { callIdsOf, uniqueCallId } from "./assembler.ts";
import { ModelConfig } from "./config.ts";
import type { AssistantMessage, Message, ModelStreamOptions, ToolCall, Transcript } from "./contract.ts";
import { ModelEventStream } from "./event-stream.ts";
import { HeadPins } from "./provider-pin.ts";
import { buildChatRequest, type FetchFn } from "./request.ts";
import { createModelStreamFn } from "./stream-fn.ts";

// A result is paired with its call by id alone: the run's ledger of commands names a call by the first call of the reply with its id, and the request that
// replays a step closes a call once any result of its id is in. A provider that numbers its calls from the start in every reply (`call_0`, `call_0`, ...), or
// that sends no id, so had its second command answered with the first one's result, never run. The reply's reader gives every call an id no other call in view has.

const config = new ModelConfig({ model: "deepseek/deepseek-v4.1-flash", baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key" });
const tool = {
  name: "sylo",
  description: "Run a sylo command",
  parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
};
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

const called = (id: string, command: string): ToolCall => ({ type: "toolCall", id, name: "sylo", arguments: { command } });
const reply = (calls: readonly ToolCall[]): AssistantMessage => ({
  role: "assistant",
  content: [...calls],
  api: "openai-completions",
  provider: "openrouter",
  model: config.model,
  usage,
  stopReason: "toolUse",
  timestamp: 0,
});
const result = (id: string, text: string): Message => ({
  role: "toolResult",
  toolCallId: id,
  toolName: "sylo",
  content: [{ type: "text", text }],
  isError: false,
  timestamp: 0,
});
const opening: readonly Message[] = [
  { role: "system", content: "You are the person's Sylo.", toolsAdded: [tool], timestamp: 0 },
  { role: "user", content: "Send both", timestamp: 1 },
];

/** A provider's stream that makes `calls`, each under the id given (none when undefined), and stops for them. */
function calling(calls: readonly { readonly id: string | undefined; readonly command: string }[]): FetchFn {
  const head = { id: "gen-ids", provider: "ExampleHost", model: config.model, object: "chat.completion.chunk", created: 1790000000 };
  const chunk = (delta: unknown, finish: string | null): string =>
    `data: ${JSON.stringify({ ...head, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const deltas = calls.map(({ id, command }, index) =>
    chunk(
      { tool_calls: [{ index, ...(id === undefined ? {} : { id }), type: "function", function: { name: "sylo", arguments: JSON.stringify({ command }) } }] },
      null,
    ),
  );
  const body = `${deltas.join("")}${chunk({}, "tool_calls")}data: [DONE]\n\n`;
  return async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** The ids of the calls the model layer hands the loop for a provider's reply to `messages`. */
async function idsOf(messages: readonly Message[], calls: Parameters<typeof calling>[0], options: ModelStreamOptions = {}): Promise<string[]> {
  const streamFn = createModelStreamFn({ config, newStream: () => new ModelEventStream(), fetch: calling(calls), heads: new HeadPins() });
  const stream = streamFn(undefined, { messages } satisfies Transcript, options);
  const ends: string[] = [];
  for await (const event of stream) {
    if (event.type === "toolcall_end") {
      ends.push(event.toolCall.id);
    }
  }
  const message = await stream.result();
  const ids = message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : []));
  // the id a call ends its stream under is the one its reply keeps
  expect(ends).toEqual(ids);
  return ids;
}

describe("a provider that repeats a call's id", () => {
  it("within one reply: each call keeps an id of its own, so each command runs and is answered with its own result", async () => {
    const ids = await idsOf(opening, [
      { id: "call_0", command: "sylo mail send --to ann" },
      { id: "call_0", command: "sylo mail send --to bob" },
      { id: "call_0", command: "sylo mail send --to cy" },
    ]);
    expect(ids).toEqual(["call_0", "call_0_2", "call_0_3"]);
  });

  it("across the replies of a session: a call whose id the transcript already holds is numbered after the highest in view", async () => {
    const one = [...opening, reply([called("call_0", "sylo mail list")]), result("call_0", "2 mails.")];
    expect(await idsOf(one, [{ id: "call_0", command: "sylo mail read --id 1" }])).toEqual(["call_0_2"]);
    const two = [...one, reply([called("call_0_2", "sylo mail read --id 1")]), result("call_0_2", "Hello.")];
    expect(await idsOf(two, [{ id: "call_0", command: "sylo mail read --id 2" }])).toEqual(["call_0_3"]);
    // the older steps were summarised away and only a later one is in view: the number still goes up, never back to one an older result holds
    const late = [...opening, reply([called("call_0_7", "sylo mail read --id 6")]), result("call_0_7", "Hi.")];
    expect(await idsOf(late, [{ id: "call_0", command: "sylo mail read --id 7" }])).toEqual(["call_0_8"]);
    // a call made in the model's place has only a result: its id is taken too
    expect(await idsOf([...opening, result("call_0", "approved")], [{ id: "call_0", command: "sylo mail list" }])).toEqual(["call_0_2"]);
  });

  it("with no id at all: every call is given one, the first too, numbered on from those in view", async () => {
    const none = [
      { id: undefined, command: "sylo mail list" },
      { id: undefined, command: "sylo cal list" },
    ];
    expect(await idsOf(opening, none)).toEqual(["call_1", "call_2"]);
    const later = [
      ...opening,
      reply([called("call_1", "sylo mail list"), called("call_2", "sylo cal list")]),
      result("call_1", "2 mails."),
      result("call_2", "Free."),
    ];
    expect(await idsOf(later, none)).toEqual(["call_3", "call_4"]);
  });

  it("across steps the request no longer shows: an id the run named as taken is not handed out again", async () => {
    // the run's record still holds `call_0` and `call_0_2`, summarised out of the request: by the request alone the provider's `call_0` would be kept as it is
    const named = withHiddenCallIds({}, [reply([called("call_0", "sylo mail list")]), result("call_0", "2 mails."), result("call_0_2", "Hello.")], opening);
    expect(await idsOf(opening, [{ id: "call_0", command: "sylo mail read --id 2" }], named)).toEqual(["call_0_3"]);
    expect(await idsOf(opening, [{ id: "call_0", command: "sylo mail read --id 2" }])).toEqual(["call_0"]);
    // a record the request shows whole names nothing: the call's options are as they were
    const whole = [...opening, reply([called("call_0", "sylo mail list")]), result("call_0", "2 mails.")];
    expect(withHiddenCallIds({}, whole, whole)).toEqual({});
  });

  it("leaves every id that is its own as the provider sent it, in both modes: the bytes of a session with no repeat do not move", async () => {
    const before = [...opening, reply([called("call_a1", "sylo mail list")]), result("call_a1", "2 mails.")];
    expect(
      await idsOf(before, [
        { id: "call_b2", command: "sylo mail read --id 1" },
        { id: "toolu_01AbCdEfGh", command: "sylo mail read --id 2" },
      ]),
    ).toEqual(["call_b2", "toolu_01AbCdEfGh"]);
  });

  it("replays the ids it kept: every call of the request that follows is answered by exactly one result", async () => {
    const calls = [
      { id: "call_0", command: "sylo mail send --to ann" },
      { id: "call_0", command: "sylo mail send --to bob" },
    ];
    const ids = await idsOf(opening, calls);
    const step = reply(ids.map((id, at) => called(id, calls[at]?.command ?? "")));
    // the second command was cut off before its result was kept: it is the one that is closed, not passed over as answered by the first's result
    const body = buildChatRequest(config, { messages: [...opening, step, result(ids[0] ?? "", "Sent to ann.")] }, {});
    const tools = (body.messages as readonly { role: string; tool_call_id?: string; content?: unknown }[]).filter((message) => message.role === "tool");
    expect(tools.map((message) => [message.tool_call_id, message.content])).toEqual([
      ["call_0", "Sent to ann."],
      ["call_0_2", "No result provided"],
    ]);
  });
});

describe("uniqueCallId", () => {
  it("keeps an id nothing in view has, numbers a repeat, and never returns one in view", () => {
    expect(uniqueCallId("call_1", new Set())).toBe("call_1");
    expect(uniqueCallId("call_1", new Set(["call_2", "other"]))).toBe("call_1");
    expect(uniqueCallId("call_1", new Set(["call_1"]))).toBe("call_1_2");
    expect(uniqueCallId("call_1", new Set(["call_1", "call_1_2", "call_1_9"]))).toBe("call_1_10");
    expect(uniqueCallId("call_1", new Set(["call_1_x", "call_1_02"]))).toBe("call_1");
    expect(uniqueCallId("", new Set())).toBe("call_1");
    expect(uniqueCallId("", new Set(["call_1", "call_4"]))).toBe("call_5");
    // an id too long to number whole keeps its start, within the shortest limit a provider sets on an id (40 characters)
    const long = `call_${"a".repeat(60)}`;
    const renamed = uniqueCallId(long, new Set([long]));
    expect(renamed).toBe(`${long.slice(0, 34)}_2`);
    expect(renamed.length).toBeLessThanOrEqual(40);
    expect(uniqueCallId(long, new Set([long, renamed]))).toBe(`${long.slice(0, 34)}_3`);
  });

  it("reads the ids of a transcript from its calls and its results", () => {
    expect([...callIdsOf([...opening, reply([called("a", "sylo x"), called("b", "sylo y")]), result("a", "ok"), result("outcome-1", "approved")])]).toEqual([
      "a",
      "b",
      "outcome-1",
    ]);
  });
});
