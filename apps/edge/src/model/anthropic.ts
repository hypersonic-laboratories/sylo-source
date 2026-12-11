// Anthropic's own Messages API for the person's own key (client protocol, rules 900 and 907). The rest of the model layer speaks one wire, the OpenAI chat
// completions request and its streamed chunks, so this file is the two translations at its edge: the request as built (`messagesBody`) becomes a Messages
// request, and Anthropic's stream events (`AnthropicStream`) become the chunks the reply assembler already reads. Tool calls, pictures, usage, the
// timeouts and the retries are then the same code for every provider, tested once.
//
// Anthropic's OpenAI-compatibility endpoint is not used: its own documentation calls it a test aid, and it has no prompt caching, which a prompt of
// about 8k tokens repeated every turn would pay for on the person's own bill. Here the system prompt carries a cache breakpoint (the tools come before
// it in Anthropic's prefix order, so they are cached with it) and the words of the turn come after.
//
// Extended thinking is not asked for: it needs signed thinking blocks replayed across a tool loop, which this slice does not keep. A Claude model
// answers without it.
import type { ChatRequestBody, WireMessage, WireTool } from "./request.ts";

export const DEFAULT_MAX_TOKENS = 16_384;
const NO_OUTPUT = "(no output)";
// Anthropic's tool ids are `[a-zA-Z0-9_-]{1,64}`; another provider's, kept in the transcript, may not be.
const MAX_ID = 64;

type Block = Record<string, unknown>;
interface WireTurn {
  role: "user" | "assistant";
  content: Block[];
}

const TOOL_ID = /^[A-Za-z0-9_-]{1,64}$/;

// A 53-bit hash of the id (cyrb53), as 14 hex digits: not a secret, only a tag that tells two ids apart which clean to the same words.
function tagOf(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/**
 * A tool-call id as Anthropic takes it. An id that already is one stays as it is; any other is cleaned and ends in a tag of the original, so two ids that clean to
 * the same words (`a.b` and `a:b`, or two long ids with one beginning) stay two. The same id always cleans to the same string, so a call and its result match.
 */
export function cleanToolId(id: string): string {
  if (TOOL_ID.test(id)) {
    return id;
  }
  const tag = tagOf(id);
  const base = id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, MAX_ID - tag.length - 1);
  return `${base === "" ? "call" : base}_${tag}`;
}

/**
 * The ids of one request: each tool call id of the transcript cleaned (`cleanToolId`), and, should two different ids still land on one string (an id that
 * already looks like another's cleaned form), the later one numbered. Anthropic refuses a request with two `tool_use` blocks of one id.
 */
function toolIds(): (id: string) => string {
  const given = new Map<string, string>();
  const taken = new Set<string>();
  return (id) => {
    const had = given.get(id);
    if (had !== undefined) {
      return had;
    }
    let clean = cleanToolId(id);
    for (let number = 2; taken.has(clean); number += 1) {
      clean = `${clean.slice(0, MAX_ID - String(number).length - 1)}_${number}`;
    }
    taken.add(clean);
    given.set(id, clean);
    return clean;
  };
}

const DATA_PICTURE = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/;

function imageBlock(url: string): Block | undefined {
  // Only a picture carried in the request itself: Anthropic is never asked to fetch an address the transcript names.
  const [, mediaType, data] = url.match(DATA_PICTURE) ?? [];
  return mediaType === undefined || data === undefined ? undefined : { type: "image", source: { type: "base64", media_type: mediaType, data } };
}

function userBlocks(content: Extract<WireMessage, { role: "user" }>["content"]): Block[] {
  if (typeof content === "string") {
    return content.trim() === "" ? [] : [{ type: "text", text: content }];
  }
  return content.flatMap((part): Block[] => {
    if (part.type === "text") {
      return part.text.trim() === "" ? [] : [{ type: "text", text: part.text }];
    }
    const image = imageBlock(part.image_url.url);
    return image === undefined ? [] : [image];
  });
}

function parseInput(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw === "" ? "{}" : raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function tool(wire: WireTool): Block {
  return { name: wire.function.name, description: wire.function.description, input_schema: wire.function.parameters };
}

/**
 * The Messages request for a request built in the chat-completions shape. System text becomes the `system` blocks, the last one carrying the cache
 * breakpoint; an assistant message's tool calls become `tool_use` blocks and the results that follow them one user turn of `tool_result` blocks; two
 * turns of one role are one; an empty text block (which Anthropic refuses) is left out. The routing, the usage option and the reasoning member are
 * OpenRouter's and are not sent.
 */
export function messagesBody(body: ChatRequestBody): unknown {
  const system: Block[] = [];
  const turns: WireTurn[] = [];
  const ids = toolIds();
  for (const message of body.messages) {
    if (message.role === "system") {
      system.push(...userBlocks(message.content));
    } else {
      addTurn(turns, message.role === "assistant" ? "assistant" : "user", blocksOf(message, ids));
    }
  }
  const last = system.at(-1);
  if (last !== undefined) {
    last.cache_control = { type: "ephemeral" };
  }
  const tools = body.tools ?? [];
  return {
    model: body.model,
    max_tokens: body.max_tokens ?? DEFAULT_MAX_TOKENS,
    stream: true,
    ...(system.length === 0 ? {} : { system }),
    messages: turns,
    ...(tools.length === 0 ? {} : { tools: tools.map(tool), tool_choice: { type: body.tool_choice === "none" ? "none" : "auto" } }),
    ...(body.temperature === undefined ? {} : { temperature: Math.min(1, Math.max(0, body.temperature)) }),
  };
}

/** Adds blocks as a turn of `role`, joined to the turn before it when that is the same role; no blocks, no turn. */
function addTurn(turns: WireTurn[], role: WireTurn["role"], blocks: Block[]): void {
  if (blocks.length === 0) {
    return;
  }
  const last = turns.at(-1);
  if (last?.role === role) {
    last.content.push(...blocks);
  } else {
    turns.push({ role, content: blocks });
  }
}

/** The blocks of one user, assistant or tool message. */
function blocksOf(message: Exclude<WireMessage, { role: "system" }>, ids: (id: string) => string): Block[] {
  switch (message.role) {
    case "user":
      return userBlocks(message.content);
    case "assistant":
      return [
        ...(message.content === null || message.content.trim() === "" ? [] : [{ type: "text", text: message.content }]),
        ...(message.tool_calls ?? []).map((call) => ({
          type: "tool_use",
          id: ids(call.id),
          name: call.function.name,
          input: parseInput(call.function.arguments),
        })),
      ];
    case "tool":
      return [{ type: "tool_result", tool_use_id: ids(message.tool_call_id), content: message.content === "" ? NO_OUTPUT : message.content }];
  }
}

// ─── the stream, as the chunks the assembler reads ────────────────────────────────────────────────────────────────────────────────────

type Chunk = Record<string, unknown>;

const FINISH: Readonly<Record<string, string>> = Object.freeze({
  end_turn: "stop",
  stop_sequence: "stop",
  pause_turn: "stop",
  max_tokens: "length",
  model_context_window_exceeded: "length",
  tool_use: "tool_calls",
  refusal: "content_filter",
});

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * One reply's stream events as chat-completions chunks. Stateful, so a reply gets a new one: it keeps which content block is a tool call (Anthropic
 * numbers every block, a chunk numbers only the calls) and the usage the start event and the last delta report between them. An `error` event becomes a
 * chunk with an `error` member, which the assembler turns into a failure of its own kind.
 */
export class AnthropicStream {
  readonly #toolAt = new Map<number, number>();
  #input = 0;
  #cacheRead = 0;
  #cacheWrite = 0;

  feed(raw: unknown): Chunk[] {
    const event = record(raw);
    switch (event.type) {
      case "message_start": {
        const message = record(event.message);
        this.#usage(record(message.usage));
        return [{ id: message.id, model: message.model, choices: [] }];
      }
      case "content_block_start": {
        const block = record(event.content_block);
        if (block.type !== "tool_use" || typeof event.index !== "number") {
          return [];
        }
        const at = this.#toolAt.size;
        this.#toolAt.set(event.index, at);
        return [{ choices: [{ delta: { tool_calls: [{ index: at, id: block.id, type: "function", function: { name: block.name, arguments: "" } }] } }] }];
      }
      case "content_block_delta":
        return this.#delta(event);
      case "message_delta": {
        const delta = record(event.delta);
        const usage = record(event.usage);
        this.#usage(usage);
        const reason = typeof delta.stop_reason === "string" ? (FINISH[delta.stop_reason] ?? delta.stop_reason) : undefined;
        const output = count(usage.output_tokens);
        return [
          {
            choices: [{ delta: {}, ...(reason === undefined ? {} : { finish_reason: reason }) }],
            usage: {
              prompt_tokens: this.#input + this.#cacheRead + this.#cacheWrite,
              completion_tokens: output,
              prompt_tokens_details: { cached_tokens: this.#cacheRead, cache_write_tokens: this.#cacheWrite },
            },
          },
        ];
      }
      case "error": {
        const error = record(event.error);
        return [{ error: { code: typeof error.type === "string" ? error.type : "unknown", message: typeof error.message === "string" ? error.message : "" } }];
      }
      default:
        // `ping`, `content_block_stop` and `message_stop` carry nothing the assembler needs; a type a later API adds is ignored, not failed on.
        return [];
    }
  }

  #usage(usage: Record<string, unknown>): void {
    this.#input = usage.input_tokens === undefined ? this.#input : count(usage.input_tokens);
    this.#cacheRead = usage.cache_read_input_tokens === undefined ? this.#cacheRead : count(usage.cache_read_input_tokens);
    this.#cacheWrite = usage.cache_creation_input_tokens === undefined ? this.#cacheWrite : count(usage.cache_creation_input_tokens);
  }

  #delta(event: Record<string, unknown>): Chunk[] {
    const delta = record(event.delta);
    if (delta.type === "text_delta" && typeof delta.text === "string") {
      return [{ choices: [{ delta: { content: delta.text } }] }];
    }
    if (delta.type === "input_json_delta" && typeof delta.partial_json === "string" && typeof event.index === "number") {
      const at = this.#toolAt.get(event.index);
      return at === undefined ? [] : [{ choices: [{ delta: { tool_calls: [{ index: at, function: { arguments: delta.partial_json } }] } }] }];
    }
    if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
      return [{ choices: [{ delta: { reasoning_content: delta.thinking } }] }];
    }
    return [];
  }
}
