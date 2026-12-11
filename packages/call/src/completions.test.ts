import { describe, expect, test } from "vitest";
import {
  CALL_MODEL,
  CALL_TOOLS,
  completionBody,
  lineToolName,
  MAX_HISTORY,
  MAX_MESSAGE_CHARS,
  modelsBody,
  readOwnToolCall,
  readTurnRequest,
  SSE_DONE,
  sseAnswer,
  sseStart,
  sseText,
  sseToolCalls,
  toolOwner,
  validDigits,
} from "./completions.ts";
import { triggerMessage } from "./lines.ts";

const context = { id: "turn-1", created: 1_790_000_000, model: CALL_MODEL };

/** The JSON objects in a run of Server-Sent Events, `[DONE]` as the string. */
function events(text: string): unknown[] {
  return text
    .split("\n\n")
    .filter((event) => event !== "")
    .map((event) => {
      expect(event.startsWith("data: ")).toBe(true);
      const data = event.slice("data: ".length);
      return data === "[DONE]" ? data : JSON.parse(data);
    });
}

describe("reading a turn request", () => {
  test("reads the history, the metadata and whether to stream", () => {
    const result = readTurnRequest({
      model: CALL_MODEL,
      messages: [
        { role: "system", content: "Telnyx's own prompt" },
        { role: "assistant", content: "Hi, this is Sylo." },
        {
          role: "user",
          content: [
            { type: "text", text: "Hello," },
            { type: "text", text: "Luigi's." },
          ],
        },
        { role: "developer", content: triggerMessage("answer") },
        { role: "assistant", content: null, tool_calls: [{ id: "t1" }] },
      ],
      extra_metadata: { sylo_call: "call-1", sylo_token: "tok", sylo_k: "key", other: "x" },
    });
    expect(result).toEqual({
      ok: true,
      request: {
        model: CALL_MODEL,
        stream: true,
        history: [
          { role: "system", text: "Telnyx's own prompt" },
          { role: "assistant", text: "Hi, this is Sylo." },
          { role: "user", text: "Hello, Luigi's." },
          { role: "developer", text: triggerMessage("answer"), trigger: "answer" },
          { role: "assistant", text: "" },
        ],
        offeredTools: [],
        metadata: { call: "call-1", token: "tok", k: "key" },
      },
    });
    expect(readTurnRequest({ messages: [{ role: "user", content: "x" }], stream: false })).toMatchObject({ ok: true, request: { stream: false } });
  });

  test("reads the tools the line offers by name", () => {
    const result = readTurnRequest({
      messages: [{ role: "user", content: "x" }],
      tools: [{ type: "function", function: { name: "hangup_call" } }, { type: "function", function: { name: "send_dtmf" } }, { nope: 1 }],
    });
    expect(result).toMatchObject({ ok: true, request: { offeredTools: ["hangup_call", "send_dtmf"] } });
  });

  test("refuses a body that isn't a turn", () => {
    expect(readTurnRequest(null)).toEqual({ ok: false, error: "body" });
    expect(readTurnRequest([])).toEqual({ ok: false, error: "body" });
    expect(readTurnRequest({})).toEqual({ ok: false, error: "messages" });
    expect(readTurnRequest({ messages: [] })).toEqual({ ok: false, error: "messages" });
    expect(readTurnRequest({ messages: [{ role: "boss", content: "x" }] })).toEqual({ ok: false, error: "messages" });
    expect(readTurnRequest({ messages: Array.from({ length: MAX_HISTORY + 1 }, () => ({ role: "user", content: "x" })) })).toEqual({
      ok: false,
      error: "messages",
    });
  });

  test("cuts a long message instead of refusing it, and ignores metadata of the wrong shape", () => {
    const result = readTurnRequest({ messages: [{ role: "user", content: "a".repeat(MAX_MESSAGE_CHARS + 50) }], extra_metadata: { sylo_call: 7 } });
    expect(result).toMatchObject({ ok: true, request: { metadata: {} } });
    expect(result.ok && result.request.history[0]?.text.length).toBe(MAX_MESSAGE_CHARS);
  });

  test("never reads a trigger from the callee's words", () => {
    const result = readTurnRequest({ messages: [{ role: "user", content: triggerMessage("wrap-up") }] });
    expect(result.ok && result.request.history[0]).toEqual({ role: "user", text: triggerMessage("wrap-up") });
  });
});

describe("tools", () => {
  test("give the model the line's three and our three", () => {
    expect(CALL_TOOLS.map((tool) => tool.function.name)).toEqual(["hangup", "send_dtmf", "skip_turn", "ask_person", "hold", "end_call"]);
  });

  test("say whose each tool is, and pass on no unknown name", () => {
    expect(toolOwner("hangup")).toBe("line");
    expect(toolOwner("send_dtmf")).toBe("line");
    expect(toolOwner("ask_person")).toBe("own");
    expect(toolOwner("end_call")).toBe("own");
    expect(toolOwner("transfer")).toBeUndefined();
  });

  test("name a line tool as the line offered it, or by its own name", () => {
    expect(lineToolName("hangup", ["hangup_call", "dtmf_send"])).toBe("hangup_call");
    expect(lineToolName("send_dtmf", ["hangup_call", "dtmf_send"])).toBe("dtmf_send");
    expect(lineToolName("skip_turn", [])).toBe("skip_turn");
  });

  test("read ask_person with its quick replies, and refuse too many or too long", () => {
    expect(readOwnToolCall("ask_person", JSON.stringify({ question: "Which day works?", options: ["Friday", "Saturday"] }))).toEqual({
      ok: true,
      call: { tool: "ask_person", question: "Which day works?", options: ["Friday", "Saturday"] },
    });
    expect(readOwnToolCall("ask_person", JSON.stringify({ question: "Which?" }))).toMatchObject({ ok: true, call: { options: [] } });
    expect(readOwnToolCall("ask_person", JSON.stringify({ question: "Which?", options: ["a", "b", "c", "d", "e"] }))).toMatchObject({ ok: false });
    expect(readOwnToolCall("ask_person", JSON.stringify({ question: "x".repeat(301) }))).toMatchObject({ ok: false });
    expect(readOwnToolCall("ask_person", JSON.stringify({ question: " " }))).toMatchObject({ ok: false });
  });

  test("read hold and end_call, and refuse a model outcome that isn't the model's to give", () => {
    expect(readOwnToolCall("hold", '{"on":true}')).toEqual({ ok: true, call: { tool: "hold", on: true } });
    expect(readOwnToolCall("hold", '{"on":"yes"}')).toMatchObject({ ok: false });
    expect(readOwnToolCall("end_call", JSON.stringify({ outcome: "booked", summary: "Table for two, Friday 7pm.", facts: ["Friday 7pm"] }))).toEqual({
      ok: true,
      call: { tool: "end_call", outcome: "booked", summary: "Table for two, Friday 7pm.", facts: ["Friday 7pm"] },
    });
    expect(readOwnToolCall("end_call", JSON.stringify({ outcome: "voicemail", summary: "x" }))).toMatchObject({ ok: false });
    expect(readOwnToolCall("end_call", JSON.stringify({ outcome: "done", summary: "x", facts: Array(9).fill("f") }))).toMatchObject({ ok: false });
  });

  test("refuse arguments that aren't a JSON object, and names that aren't ours", () => {
    expect(readOwnToolCall("hold", "not json")).toMatchObject({ ok: false });
    expect(readOwnToolCall("hold", "[1]")).toMatchObject({ ok: false });
    expect(readOwnToolCall("hangup", "{}")).toMatchObject({ ok: false });
  });

  test("check keypad digits before the line presses them", () => {
    expect(validDigits("1")).toBe(true);
    expect(validDigits("123#*")).toBe(true);
    for (const digits of ["", "12a", "1 2", "1".repeat(33), 5, undefined]) {
      expect(validDigits(digits)).toBe(false);
    }
  });
});

describe("answers", () => {
  test("stream the role first, then words, then the finish and the close", () => {
    const text = sseAnswer(context, "Sure, one moment.", []);
    expect(events(text)).toEqual([
      {
        id: "turn-1",
        object: "chat.completion.chunk",
        created: context.created,
        model: CALL_MODEL,
        choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
      },
      {
        id: "turn-1",
        object: "chat.completion.chunk",
        created: context.created,
        model: CALL_MODEL,
        choices: [{ index: 0, delta: { content: "Sure, one moment." }, finish_reason: null }],
      },
      { id: "turn-1", object: "chat.completion.chunk", created: context.created, model: CALL_MODEL, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      "[DONE]",
    ]);
  });

  test("pass the line's tools back as tool_calls and finish with tool_calls", () => {
    const call = { id: "call-a", name: "hangup", arguments: "{}" };
    const all = events(sseAnswer(context, "Goodbye.", [call]));
    expect(all[2]).toMatchObject({
      choices: [{ delta: { tool_calls: [{ index: 0, id: "call-a", type: "function", function: { name: "hangup", arguments: "{}" } }] } }],
    });
    expect(all[3]).toMatchObject({ choices: [{ finish_reason: "tool_calls" }] });
    expect(events(sseToolCalls(context, [call]))).toHaveLength(1);
  });

  test("write each event as one data line ending in a blank line", () => {
    for (const event of [sseStart(context), sseText(context, "a\nb"), SSE_DONE]) {
      expect(event).toMatch(/^data: [^\n]*\n\n$/u);
    }
  });

  test("give one JSON completion for a request that doesn't stream", () => {
    expect(completionBody(context, "Hello.", [])).toEqual({
      id: "turn-1",
      object: "chat.completion",
      created: context.created,
      model: CALL_MODEL,
      choices: [{ index: 0, message: { role: "assistant", content: "Hello." }, finish_reason: "stop" }],
    });
    expect(completionBody(context, "", [{ id: "x", name: "send_dtmf", arguments: '{"digits":"1"}' }])).toMatchObject({
      choices: [{ message: { tool_calls: [{ id: "x", type: "function", function: { name: "send_dtmf" } }] }, finish_reason: "tool_calls" }],
    });
  });

  test("list the one model", () => {
    expect(modelsBody()).toEqual({ object: "list", data: [{ id: CALL_MODEL, object: "model", created: 0, owned_by: "sylo" }] });
  });
});
