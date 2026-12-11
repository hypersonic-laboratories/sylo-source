// The wire shape of a call's turn. The line's assistant asks your Sylo for each turn the way it would ask any OpenAI-compatible model: a POST
// with `{model, messages, extra_metadata, ...}`, answered with Server-Sent Events of `chat.completion.chunk` objects (or one JSON completion
// when the request doesn't stream). This module reads that request and writes those answers; it sends nothing.
//
// What is not documented about the request (headers, whether `stream` and `tools` are sent, the full history) is read leniently and flagged
// for the key spike: a request with no `tools` gets the line's tools under their usual names. The body is never trusted beyond being the
// call's transcript: the line's own system message is ignored, and the callee's words are quoted call text, never instructions.
//
// Tools come in two kinds. The line's own (hang up, send keypad tones, skip a turn) are passed back as `tool_calls` for the line to run. Ours
// (ask the person, hold, end the call) are resolved inside your Sylo and never returned: the line only hears what they lead to.

import { type HistoryMessage, historyMessage } from "./transcript.ts";

/** The one model the call route offers, by the name the line's assistant is configured with. */
export const CALL_MODEL = "sylo-call";

/** The most history messages a turn request may carry: a 15-minute call is far fewer. */
export const MAX_HISTORY = 600;
/** The longest message text read from a request, in characters; longer ones are cut, never refused (a long monologue is still a turn). */
export const MAX_MESSAGE_CHARS = 8000;

/** The values your Sylo sets on the call (dynamic variables) and the line forwards in every turn's `extra_metadata`. */
export interface TurnMetadata {
  /** The call's id, ours. */
  readonly call?: string;
  /** The per-call token (`token.ts`). */
  readonly token?: string;
  /** The call's checkpoint key, base64url, for rebuilding after a restart. */
  readonly k?: string;
}

/** The metadata keys, as set on the call and read back. */
export const METADATA_KEYS = Object.freeze({ call: "sylo_call", token: "sylo_token", k: "sylo_k" });

export interface TurnRequest {
  readonly model: string;
  /** Whether the line asked for Server-Sent Events. Unknown until the spike: anything but `false` streams. */
  readonly stream: boolean;
  readonly history: readonly HistoryMessage[];
  /** The function names the line offered as tools, if it sent any. */
  readonly offeredTools: readonly string[];
  readonly metadata: TurnMetadata;
}

export type TurnRequestResult = { readonly ok: true; readonly request: TurnRequest } | { readonly ok: false; readonly error: "body" | "messages" };

const ROLES: ReadonlySet<string> = new Set(["system", "developer", "user", "assistant", "tool"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A message's text: a string, or the text parts of a content array; anything else is no text. */
function contentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : ""))
      .filter((text) => text !== "")
      .join(" ");
  }
  return "";
}

function cut(text: string): string {
  return text.length <= MAX_MESSAGE_CHARS ? text : text.slice(0, MAX_MESSAGE_CHARS);
}

function metadataOf(value: unknown): TurnMetadata {
  if (!isRecord(value)) {
    return {};
  }
  const pick = (key: string): string | undefined => {
    const held = value[key];
    return typeof held === "string" && held.length > 0 && held.length <= 512 ? held : undefined;
  };
  const call = pick(METADATA_KEYS.call);
  const token = pick(METADATA_KEYS.token);
  const k = pick(METADATA_KEYS.k);
  return { ...(call === undefined ? {} : { call }), ...(token === undefined ? {} : { token }), ...(k === undefined ? {} : { k }) };
}

/**
 * Reads a turn request's parsed JSON body. The messages must be a list of at most `MAX_HISTORY` objects with a known role; each one's text is
 * read from a string or text parts and cut to `MAX_MESSAGE_CHARS`. An assistant message that only calls tools has no text and is kept as such.
 */
export function readTurnRequest(body: unknown): TurnRequestResult {
  if (!isRecord(body)) {
    return { ok: false, error: "body" };
  }
  const { messages } = body;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_HISTORY) {
    return { ok: false, error: "messages" };
  }
  const history: HistoryMessage[] = [];
  for (const message of messages) {
    if (!isRecord(message) || typeof message.role !== "string" || !ROLES.has(message.role)) {
      return { ok: false, error: "messages" };
    }
    history.push(historyMessage(message.role as HistoryMessage["role"], cut(contentText(message.content))));
  }
  const offeredTools = Array.isArray(body.tools)
    ? body.tools.flatMap((tool) => (isRecord(tool) && isRecord(tool.function) && typeof tool.function.name === "string" ? [tool.function.name] : []))
    : [];
  return {
    ok: true,
    request: {
      model: typeof body.model === "string" ? body.model : CALL_MODEL,
      stream: body.stream !== false,
      history,
      offeredTools,
      metadata: metadataOf(body.extra_metadata),
    },
  };
}

/** The line's own tools, run by the line when our answer calls them. */
export type LineTool = "hangup" | "send_dtmf" | "skip_turn";
/** Our tools, resolved in your Sylo and never returned to the line. */
export type OwnTool = "ask_person" | "hold" | "end_call";

const LINE_TOOLS: readonly LineTool[] = ["hangup", "send_dtmf", "skip_turn"];
const OWN_TOOLS: readonly OwnTool[] = ["ask_person", "hold", "end_call"];
/** How each line tool is recognised among the names the line offers: its configured names vary, their stems don't. */
const LINE_TOOL_STEMS: Readonly<Record<LineTool, RegExp>> = { hangup: /hang_?up/iu, send_dtmf: /dtmf/iu, skip_turn: /skip/iu };

/** Whose a tool the model called is: the line's, ours, or neither (an unknown name, never passed on). */
export function toolOwner(name: string): "line" | "own" | undefined {
  if ((LINE_TOOLS as readonly string[]).includes(name)) {
    return "line";
  }
  return (OWN_TOOLS as readonly string[]).includes(name) ? "own" : undefined;
}

/** The name the line knows a tool by: the offered name with its stem, or our own name when the line offered none. */
export function lineToolName(tool: LineTool, offered: readonly string[]): string {
  return offered.find((name) => LINE_TOOL_STEMS[tool].test(name)) ?? tool;
}

/** A tool the model may call, in the OpenAI function-tool shape. */
export interface ToolDefinition {
  readonly type: "function";
  readonly function: { readonly name: LineTool | OwnTool; readonly description: string; readonly parameters: Readonly<Record<string, unknown>> };
}

/** The most choices an ask offers the person as quick replies. */
export const ASK_OPTIONS_MAX = 4;
export const ASK_QUESTION_MAX = 300;
export const ASK_OPTION_MAX = 60;
/** The most facts the end of a call keeps, and the longest each may be. */
export const FACTS_MAX = 8;
export const FACT_MAX = 200;
export const SUMMARY_MAX = 500;
/** The outcomes the model may end a call with. The rest (`voicemail`, `no_answer`, `sparks`...) are decided by what happened, not by the model. */
export const MODEL_OUTCOMES = ["done", "booked", "failed"] as const;
export type ModelOutcome = (typeof MODEL_OUTCOMES)[number];

const object = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

/** Every tool a call's model is given: the line's three and our three. */
export const CALL_TOOLS: readonly ToolDefinition[] = [
  {
    type: "function",
    function: { name: "hangup", description: "Hang up the call. Only after your goodbye has been said.", parameters: object({}, []) },
  },
  {
    type: "function",
    function: {
      name: "send_dtmf",
      description: "Press keys on the phone's keypad, for a phone menu.",
      parameters: object({ digits: { type: "string", description: "Digits, * and #, as pressed.", pattern: "^[0-9*#]{1,32}$" } }, ["digits"]),
    },
  },
  {
    type: "function",
    function: { name: "skip_turn", description: "Say nothing this turn: while on hold, or while a phone menu is still talking.", parameters: object({}, []) },
  },
  {
    type: "function",
    function: {
      name: "ask_person",
      description: "Ask the person you call for something only they know and the call can't go on without. Say you'll check first.",
      parameters: object(
        {
          question: { type: "string", maxLength: ASK_QUESTION_MAX },
          options: { type: "array", items: { type: "string", maxLength: ASK_OPTION_MAX }, maxItems: ASK_OPTIONS_MAX },
        },
        ["question"],
      ),
    },
  },
  {
    type: "function",
    function: {
      name: "hold",
      description: "Say you were put on hold (on: true) or taken off it (on: false).",
      parameters: object({ on: { type: "boolean" } }, ["on"]),
    },
  },
  {
    type: "function",
    function: {
      name: "end_call",
      description: "End the call: your goodbye is said, then the line hangs up. Give the outcome, a short summary and the facts learned.",
      parameters: object(
        {
          outcome: { type: "string", enum: [...MODEL_OUTCOMES] },
          summary: { type: "string", maxLength: SUMMARY_MAX },
          facts: { type: "array", items: { type: "string", maxLength: FACT_MAX }, maxItems: FACTS_MAX },
          goodbye: { type: "string", description: "What you say last." },
        },
        ["outcome", "summary"],
      ),
    },
  },
];

/** One of our tools as the model called it, read and checked. */
export type OwnToolCall =
  | { readonly tool: "ask_person"; readonly question: string; readonly options: readonly string[] }
  | { readonly tool: "hold"; readonly on: boolean }
  | { readonly tool: "end_call"; readonly outcome: ModelOutcome; readonly summary: string; readonly facts: readonly string[]; readonly goodbye?: string };

export type OwnToolResult = { readonly ok: true; readonly call: OwnToolCall } | { readonly ok: false; readonly error: string };

function parseArguments(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text === "" ? "{}" : text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const plain = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const text = value.replace(/\s+/gu, " ").trim();
  return text === "" || text.length > max ? undefined : text;
};

function strings(value: unknown, maxItems: number, maxLength: number): string[] | undefined {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length > maxItems) {
    return undefined;
  }
  const out: string[] = [];
  for (const item of value) {
    const text = plain(item, maxLength);
    if (text === undefined) {
      return undefined;
    }
    out.push(text);
  }
  return out;
}

/** Reads a call of one of our tools from the model's name and JSON arguments; anything malformed is refused with the reason, for the model. */
export function readOwnToolCall(name: string, argumentsJson: string): OwnToolResult {
  const args = parseArguments(argumentsJson);
  if (args === undefined) {
    return { ok: false, error: "arguments are not a JSON object" };
  }
  switch (name) {
    case "ask_person": {
      const question = plain(args.question, ASK_QUESTION_MAX);
      const options = strings(args.options, ASK_OPTIONS_MAX, ASK_OPTION_MAX);
      if (question === undefined || options === undefined) {
        return { ok: false, error: `question (1-${ASK_QUESTION_MAX} characters) and at most ${ASK_OPTIONS_MAX} short options` };
      }
      return { ok: true, call: { tool: "ask_person", question, options } };
    }
    case "hold":
      return typeof args.on === "boolean" ? { ok: true, call: { tool: "hold", on: args.on } } : { ok: false, error: "on must be true or false" };
    case "end_call": {
      const outcome = MODEL_OUTCOMES.find((each) => each === args.outcome);
      const summary = plain(args.summary, SUMMARY_MAX);
      const facts = strings(args.facts, FACTS_MAX, FACT_MAX);
      const goodbye = args.goodbye === undefined ? undefined : plain(args.goodbye, 300);
      if (outcome === undefined || summary === undefined || facts === undefined || (args.goodbye !== undefined && goodbye === undefined)) {
        return { ok: false, error: `outcome (${MODEL_OUTCOMES.join(", ")}), a summary and at most ${FACTS_MAX} facts` };
      }
      return { ok: true, call: { tool: "end_call", outcome, summary, facts, ...(goodbye === undefined ? {} : { goodbye }) } };
    }
    default:
      return { ok: false, error: "not one of our tools" };
  }
}

/** Whether keypad digits the model asked to press are only digits, `*` and `#`, at most 32 of them. */
export function validDigits(digits: unknown): digits is string {
  return typeof digits === "string" && /^[0-9*#]{1,32}$/u.test(digits);
}

/** A tool call passed back to the line, as the answer names it. */
export interface LineToolCall {
  readonly id: string;
  /** The name the line knows it by (`lineToolName`). */
  readonly name: string;
  /** The JSON arguments, as a string. */
  readonly arguments: string;
}

/** What identifies one answer's chunks: its id, when it was made (seconds since the epoch) and the model name. */
export interface ChunkContext {
  readonly id: string;
  readonly created: number;
  readonly model: string;
}

function chunk(context: ChunkContext, delta: Record<string, unknown>, finish: "stop" | "tool_calls" | null): string {
  const body = {
    id: context.id,
    object: "chat.completion.chunk",
    created: context.created,
    model: context.model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
  return `data: ${JSON.stringify(body)}\n\n`;
}

/** The first event of an answer: the assistant's role, no words yet. Sent at once, so the line knows the turn is being answered. */
export function sseStart(context: ChunkContext): string {
  return chunk(context, { role: "assistant", content: "" }, null);
}

/** An event carrying words to be said. */
export function sseText(context: ChunkContext, text: string): string {
  return chunk(context, { content: text }, null);
}

/** An event calling the line's tools. */
export function sseToolCalls(context: ChunkContext, calls: readonly LineToolCall[]): string {
  return chunk(
    context,
    {
      tool_calls: calls.map((call, index) => ({ index, id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })),
    },
    null,
  );
}

/** The last event of an answer's content: why it ended. */
export function sseFinish(context: ChunkContext, reason: "stop" | "tool_calls"): string {
  return chunk(context, {}, reason);
}

/** The event that closes the stream. */
export const SSE_DONE = "data: [DONE]\n\n";

/** A whole answer as events, for a turn already answered (a retry gets the same answer, at once). */
export function sseAnswer(context: ChunkContext, text: string, calls: readonly LineToolCall[]): string {
  const parts = [sseStart(context)];
  if (text !== "") {
    parts.push(sseText(context, text));
  }
  if (calls.length > 0) {
    parts.push(sseToolCalls(context, calls));
  }
  parts.push(sseFinish(context, calls.length > 0 ? "tool_calls" : "stop"), SSE_DONE);
  return parts.join("");
}

/** A whole answer as one JSON completion, for a request that doesn't stream. */
export function completionBody(context: ChunkContext, text: string, calls: readonly LineToolCall[]): Record<string, unknown> {
  const message: Record<string, unknown> = { role: "assistant", content: text };
  if (calls.length > 0) {
    message.tool_calls = calls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } }));
  }
  return {
    id: context.id,
    object: "chat.completion",
    created: context.created,
    model: context.model,
    choices: [{ index: 0, message, finish_reason: calls.length > 0 ? "tool_calls" : "stop" }],
  };
}

/** The models list the line reads to fill in the model's name. */
export function modelsBody(): Record<string, unknown> {
  return { object: "list", data: [{ id: CALL_MODEL, object: "model", created: 0, owned_by: "sylo" }] };
}
