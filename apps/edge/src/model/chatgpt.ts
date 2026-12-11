// The person's own ChatGPT plan as their model (client protocol, rules 940 to 945). A request is built once, in OpenRouter's chat-completions shape
// (`request.ts`), and shaped here into OpenAI's Responses API, the one a ChatGPT sign-in may call: `store` false and `stream` true on every request, the
// system prompt as `instructions`, the transcript as an `input` array of items, tools as functions, and none of the fields the plan route refuses (a
// token cap, a temperature, a user). The reply's events are told as chat-completions chunks, as Anthropic's are (`anthropic.ts`), so one assembler and
// one set of deadlines read every provider.
//
// What ChatGPT refuses with is read to a kind of trouble (rule 944) and never kept in its own words: an error body can name the account.
import type { ModelProblemKind } from "@sylo/protocol/client/model";
import { ModelCallError } from "./errors.ts";
import type { ChatRequestBody, WireMessage } from "./request.ts";

/** Where a sign-in by OpenAI's Sign in with ChatGPT calls (rule 945): OpenAI's own API host, never ChatGPT's backend. */
export const CHATGPT_RESPONSES_URL = "https://api.openai.com/v1/responses";
/** Where a device-code sign-in calls (rule 945, the `code` route): the route the Codex CLI's sign-in is good for. */
export const CHATGPT_CODE_RESPONSES_URL = "https://chatgpt.com/backend-api/codex/responses";

type Item = Record<string, unknown>;
type Chunk = Record<string, unknown>;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** One user message's content as Responses input parts: text, and pictures by their data URL. */
function userContent(content: Extract<WireMessage, { role: "user" }>["content"]): Item[] {
  if (typeof content === "string") {
    return [{ type: "input_text", text: content }];
  }
  const parts: Item[] = [];
  for (const part of content) {
    const each = record(part);
    if (each.type === "text" && typeof each.text === "string") {
      parts.push({ type: "input_text", text: each.text });
    } else if (each.type === "image_url") {
      const url = record(each.image_url).url;
      if (typeof url === "string") {
        parts.push({ type: "input_image", image_url: url });
      }
    }
  }
  return parts.length === 0 ? [{ type: "input_text", text: "" }] : parts;
}

/** The transcript as Responses `input` items. The first system message is the request's `instructions`; any later one, which the plan route takes only as a developer message, becomes one. */
function inputOf(messages: readonly WireMessage[]): { readonly instructions: string | undefined; readonly input: Item[] } {
  let instructions: string | undefined;
  const input: Item[] = [];
  for (const message of messages) {
    switch (message.role) {
      case "system":
        if (instructions === undefined && input.length === 0) {
          instructions = message.content;
        } else {
          input.push({ role: "developer", content: [{ type: "input_text", text: message.content }] });
        }
        break;
      case "user":
        input.push({ role: "user", content: userContent(message.content) });
        break;
      case "assistant":
        if (typeof message.content === "string" && message.content !== "") {
          input.push({ role: "assistant", content: [{ type: "output_text", text: message.content }] });
        }
        for (const call of message.tool_calls ?? []) {
          input.push({ type: "function_call", call_id: call.id, name: call.function.name, arguments: call.function.arguments });
        }
        break;
      case "tool":
        input.push({ type: "function_call_output", call_id: message.tool_call_id, output: message.content });
        break;
    }
  }
  return { instructions, input };
}

/**
 * A chat-completions request as the Responses API's, for the plan route (rule 945): `store` false, `stream` true, the reasoning effort as `reasoning`,
 * tools as top-level functions. A token cap, a temperature, the routing and the models list are left out: the plan route refuses them.
 */
export function responsesBody(body: ChatRequestBody): Record<string, unknown> {
  const { instructions, input } = inputOf(body.messages);
  const tools = (body.tools ?? []).map((tool) => ({
    type: "function",
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters,
  }));
  return {
    model: body.model,
    ...(instructions === undefined ? {} : { instructions }),
    input,
    ...(tools.length === 0 ? {} : { tools, tool_choice: body.tool_choice ?? "auto" }),
    ...(body.reasoning.effort === "none" ? {} : { reasoning: { effort: body.reasoning.effort } }),
    store: false,
    stream: true,
  };
}

/**
 * One reply's Responses events as chat-completions chunks. Stateful, so a reply gets a new one: it numbers the function calls as they open (the API
 * names them by output index and item id), and ends on `response.completed`, the only event that means the reply is whole. `response.failed` and
 * `error` throw the trouble's kind; `response.incomplete` ends the reply as cut off.
 */
export class ResponsesStream {
  readonly #calls = new Map<string, number>();
  readonly #byOutput = new Map<number, number>();
  #done = false;

  /** Whether `response.completed` or `response.incomplete` came: a stream that ends before either was cut. */
  get done(): boolean {
    return this.#done;
  }

  feed(raw: unknown): Chunk[] {
    const event = record(raw);
    switch (event.type) {
      case "response.created": {
        const response = record(event.response);
        return [{ id: response.id, model: response.model, choices: [] }];
      }
      case "response.output_text.delta":
        return typeof event.delta === "string" ? [{ choices: [{ delta: { content: event.delta } }] }] : [];
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_text.delta":
        return typeof event.delta === "string" ? [{ choices: [{ delta: { reasoning_content: event.delta } }] }] : [];
      case "response.output_item.added":
        return this.#opened(event);
      case "response.function_call_arguments.delta":
        return this.#arguments(event);
      case "response.completed":
      case "response.incomplete":
        return this.#ended(event);
      case "response.failed":
        throw chatgptStreamError(record(record(event.response).error));
      case "error":
        throw chatgptStreamError(event);
      default:
        // Item and part boundaries, `.done` events that repeat what the deltas said, and any type a later API adds carry nothing the assembler needs.
        return [];
    }
  }

  #opened(event: Record<string, unknown>): Chunk[] {
    const item = record(event.item);
    if (item.type !== "function_call") {
      return [];
    }
    const at = this.#calls.size;
    const key = typeof item.id === "string" ? item.id : `call-${at}`;
    this.#calls.set(key, at);
    if (typeof event.output_index === "number") {
      this.#byOutput.set(event.output_index, at);
    }
    const args = typeof item.arguments === "string" ? item.arguments : "";
    return [{ choices: [{ delta: { tool_calls: [{ index: at, id: item.call_id, type: "function", function: { name: item.name, arguments: args } }] } }] }];
  }

  #arguments(event: Record<string, unknown>): Chunk[] {
    if (typeof event.delta !== "string") {
      return [];
    }
    const at =
      (typeof event.item_id === "string" ? this.#calls.get(event.item_id) : undefined) ??
      (typeof event.output_index === "number" ? this.#byOutput.get(event.output_index) : undefined);
    return at === undefined ? [] : [{ choices: [{ delta: { tool_calls: [{ index: at, function: { arguments: event.delta } }] } }] }];
  }

  #ended(event: Record<string, unknown>): Chunk[] {
    this.#done = true;
    const response = record(event.response);
    const usage = record(response.usage);
    const cached = count(record(usage.input_tokens_details).cached_tokens);
    const cut = event.type === "response.incomplete";
    const called = this.#calls.size > 0 ? "tool_calls" : "stop";
    const reason = cut ? "length" : called;
    return [
      {
        choices: [{ delta: {}, finish_reason: reason }],
        usage: { prompt_tokens: count(usage.input_tokens), completion_tokens: count(usage.output_tokens), prompt_tokens_details: { cached_tokens: cached } },
      },
    ];
  }
}

/** The error codes of the plan route (OpenAI's Errors and recovery page) and the kind each reads as (rule 944). */
const KINDS: Readonly<Record<string, ModelProblemKind>> = Object.freeze({
  subscription_sharing_usage_limit_exceeded: "plan_limit",
  usage_limit_reached: "plan_limit",
  subscription_sharing_user_not_eligible: "not_eligible",
  subscription_sharing_invalid_user: "signed_out",
  subscription_sharing_usage_unavailable: "down",
  subscription_sharing_user_unavailable: "down",
  subscription_sharing_unsupported_capability: "bad_model",
  subscription_sharing_route_not_supported: "refused",
  chatpass_v2_scope_not_authorized: "refused",
  chatpass_v2_invalid_authorization_context: "refused",
  model_not_found: "bad_model",
});

/**
 * The words of a refusal that say it is about the model, and those that say it is about the person's plan. Read to a kind and dropped, never kept: a
 * refusal's text can name the account.
 */
const MODEL_WORDS = /\bmodel\b.{0,80}\b(?:not supported|unsupported|not found|does not exist|not available|no access|not enabled)\b|\bunknown model\b/;
const PLAN_WORDS = /\b(?:plan|subscription|eligib\w*|entitle\w*)\b/;

/**
 * The kind a refusal of the plan route reads as (rule 944), from its status, its code and, for a status that alone says too little, what its body said
 * (`chatgptSaid`). A 403 is the plan's only when it says so: ChatGPT's front door (a Cloudflare challenge page, a wrong account header) answers 403 too,
 * and telling the person their plan lacks something it has sends them to the wrong fix. None for a status that says nothing of the plan.
 */
export function chatgptKind(status: number, code: string | undefined, said = ""): ModelProblemKind | undefined {
  const named = code === undefined ? undefined : KINDS[code];
  if (named !== undefined) {
    return named;
  }
  switch (status) {
    case 401:
      return "signed_out";
    case 403:
      if (MODEL_WORDS.test(said)) {
        return "bad_model";
      }
      return PLAN_WORDS.test(said) ? "not_eligible" : "down";
    case 404:
      return "bad_model";
    case 429:
      return "plan_limit";
    case 500:
    case 502:
    case 503:
    case 504:
      return "down";
    case 400:
    case 422:
      // A 400 that names the model is the plan not serving it (`The 'x' model is not supported when using Codex with a ChatGPT account`); any other
      // refusal of the request itself is not about the plan or the model, and reads as ChatGPT not taking it.
      return MODEL_WORDS.test(said) ? "bad_model" : "down";
    default:
      return undefined;
  }
}

/**
 * What a refusal said, to be read and dropped: its `detail` (a string, or an object's message or code) or `error.message`, lowercased and cut. A page
 * that is not JSON (a challenge) says nothing.
 */
export function chatgptSaid(body: string): string {
  try {
    const parsed = record(JSON.parse(body));
    const detail = parsed.detail;
    const inner = record(detail);
    const text = [typeof detail === "string" ? detail : undefined, inner.message, inner.code, record(parsed.error).message, parsed.message].find(
      (part): part is string => typeof part === "string",
    );
    return (text ?? "").toLowerCase().slice(0, 300);
  } catch {
    return "";
  }
}

/** The `error.code` of a refusal's body, or of a `{"detail": ...}` one (which has none). Nothing else of it is read. */
export function chatgptCode(body: string): string | undefined {
  try {
    const parsed = record(JSON.parse(body));
    const error = record(parsed.error);
    const named = typeof error.type === "string" ? error.type : undefined;
    const code = typeof error.code === "string" ? error.code : named;
    return code !== undefined && /^[a-z0-9_]{1,80}$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * When the plan's limit resets, from the headers the device-code route sends (`x-codex-primary-reset-after-seconds` and its secondary window): the later
 * of the windows that are used up. The Sign in with ChatGPT route sends none, and a reset time is never guessed (rule 944).
 */
export function resetAtOf(headers: Headers, now: number): number | undefined {
  let latest: number | undefined;
  for (const window of ["primary", "secondary"]) {
    const used = Number(headers.get(`x-codex-${window}-used-percent`));
    const after = Number(headers.get(`x-codex-${window}-reset-after-seconds`));
    if (Number.isFinite(after) && after > 0 && after < 31 * 86_400 && (!Number.isFinite(used) || used >= 100)) {
      const at = now + Math.round(after) * 1000;
      latest = latest === undefined ? at : Math.max(latest, at);
    }
  }
  return latest;
}

/** A failure inside a reply's stream, read to its kind in our own words. A plan limit mid-reply is the same plan limit as one before it. */
function chatgptStreamError(error: Record<string, unknown>): ModelCallError {
  const code = typeof error.code === "string" && /^[a-z0-9_]{1,80}$/.test(error.code) ? error.code : undefined;
  const kind = code === undefined ? undefined : KINDS[code];
  return new ModelCallError("stream_error", `Your ChatGPT plan's reply failed (${code ?? "unknown"})`, {
    retryable: kind === undefined || kind === "down",
    ...(kind === undefined ? {} : { problem: kind }),
  });
}

/** A refusal before the stream opened (rule 944), with no word of ChatGPT's kept: only the status and what it means. */
export function chatgptHttpError(status: number, body: string, retryAfterMs: number | undefined): ModelCallError {
  const kind = chatgptKind(status, chatgptCode(body), chatgptSaid(body));
  return new ModelCallError("http", `Your ChatGPT plan answered HTTP ${status}`, {
    status,
    // Only a passing trouble is worth a retry: a plan limit, a plan that doesn't include this, a sign-out and a request ChatGPT turned away (a 4xx) are not,
    // so the turn falls back or ends at once.
    retryable: status >= 500 && (kind === "down" || kind === undefined),
    ...(kind === undefined ? {} : { problem: kind }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  });
}
