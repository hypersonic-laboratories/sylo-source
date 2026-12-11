// The person's own model on the computer their Sylo lives on (client protocol rules 1070 to 1073, home spec rule 74): Ollama or LM Studio, reached through the
// keeper (`POST /model` on `HOME_KEEPER`), which forwards the body to the app at the address the person chose, on that computer or a private-network address they typed there. Nothing here names an address: the Worker's egress
// is public-only, the address is in a file the keeper reads, and the prompt goes only there, never through Sylo's services.
//
// A request is built once in OpenAI's chat shape (`request.ts`) and shaped for the provider (`providers.ts`). LM Studio reads that shape, so it goes as it is. Ollama's
// OpenAI-compatible endpoint cannot be given the room for a long chat per request (`num_ctx`), and a default of 4,096 would cut Sylo's own prompt short, so the request
// is translated to Ollama's native `/api/chat` and its stream of JSON lines is translated back into the server-sent chunks every other provider's reply is read from:
// the reply assembler and the deadlines need no case of their own.
import type { LocalChoice, LocalKind } from "@sylo/protocol/client/model";
import type { FetchFn, WireAssistantMessage, WireContentPart, WireMessage, WireTool } from "./request.ts";
import { StreamFormatError } from "./sse.ts";

/** One call to the keeper's `/model`: the app the body is for and the body, exactly as that app reads it. Answered as the app answers, streamed, or with the keeper's own `{"error": code}`. */
export interface LocalPort {
  call(input: { readonly app: LocalKind; readonly body: string; readonly signal?: AbortSignal | undefined }): Promise<Response>;
}

/** The env member a home sets: the way to the person's model app, through the keeper. Absent in the cloud. */
export interface LocalEnv {
  readonly HOME_LOCAL?: LocalPort | undefined;
}

/** Where the keeper takes a model call (home spec, rule 74). */
const KEEPER_MODEL_URL = "http://keeper/model";
/** The header that names the app the body is for; the keeper checks it against the app the computer has chosen. */
const APP_HEADER = "x-local-app";

/** The way to the model app through a keeper, or undefined with no keeper bound. */
export function localPort(keeper: Fetcher | undefined): LocalPort | undefined {
  if (keeper === undefined) {
    return undefined;
  }
  return {
    call: ({ app, body, signal }) =>
      keeper.fetch(KEEPER_MODEL_URL, {
        method: "POST",
        headers: { [APP_HEADER]: app, "content-type": "application/json" },
        body,
        // A redirect is the keeper's to refuse (`bad_upstream`), never this fetch's to follow: a Worker's fetch re-sends a POST body on a 307 or 308, and the prompt would go wherever the app's `Location` named.
        redirect: "manual",
        ...(signal === undefined ? {} : { signal }),
      }),
  };
}

// ─── the request, as Ollama reads it ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The members of a chat request this adapter reads: the request as `shapeRequest` leaves it for a local model. */
interface ChatBody {
  readonly model: string;
  readonly messages: readonly WireMessage[];
  readonly tools?: readonly WireTool[];
  readonly tool_choice?: string;
  readonly max_tokens?: number;
  readonly temperature?: number;
}

interface OllamaMessage {
  role: string;
  content: string;
  images?: string[];
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
  tool_name?: string;
}

/** The base64 of a `data:` URL, or undefined for any other address: only pictures held by Sylo are sent, never a link for the app to fetch. */
function pictureBytes(url: string): string | undefined {
  const comma = url.startsWith("data:") ? url.indexOf(",") : -1;
  return comma === -1 || !url.slice(0, comma).endsWith(";base64") ? undefined : url.slice(comma + 1);
}

function argumentsOf(raw: string): Record<string, unknown> {
  return recordOf(jsonOf(raw)) ?? {};
}

function userMessage(content: string | readonly WireContentPart[]): OllamaMessage {
  if (typeof content === "string") {
    return { role: "user", content };
  }
  const images = content.flatMap((part) => (part.type === "image_url" ? (pictureBytes(part.image_url.url) ?? []) : []));
  const text = content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  return { role: "user", content: text, ...(images.length === 0 ? {} : { images }) };
}

function assistantMessage(message: WireAssistantMessage): OllamaMessage {
  const calls = (message.tool_calls ?? []).map((call) => ({ function: { name: call.function.name, arguments: argumentsOf(call.function.arguments) } }));
  return { role: "assistant", content: message.content ?? "", ...(calls.length === 0 ? {} : { tool_calls: calls }) };
}

function ollamaMessages(messages: readonly WireMessage[]): OllamaMessage[] {
  // A tool result names its call by id; Ollama names the tool, so the names of the calls seen so far are kept.
  const names = new Map<string, string>();
  const out: OllamaMessage[] = [];
  for (const message of messages) {
    if (message.role === "system") {
      out.push({ role: "system", content: message.content });
    } else if (message.role === "user") {
      out.push(userMessage(message.content));
    } else if (message.role === "assistant") {
      for (const call of message.tool_calls ?? []) {
        names.set(call.id, call.function.name);
      }
      out.push(assistantMessage(message));
    } else {
      const name = names.get(message.tool_call_id);
      out.push({ role: "tool", content: message.content, ...(name === undefined ? {} : { tool_name: name }) });
    }
  }
  return out;
}

/**
 * The request as Ollama's native `/api/chat` reads it: `options.num_ctx` is the room the connection holds, which Ollama sizes the model's memory to. `tool_choice`
 * `none` is a request without tools, as Ollama has no such member. The reasoning effort is not sent: a model that thinks does so by its own default.
 */
export function ollamaRequest(body: ChatBody, context: number): Record<string, unknown> {
  const tools = body.tool_choice === "none" ? [] : (body.tools ?? []);
  return {
    model: body.model,
    messages: ollamaMessages(body.messages),
    stream: true,
    ...(tools.length === 0 ? {} : { tools }),
    options: {
      num_ctx: context,
      ...(body.max_tokens === undefined ? {} : { num_predict: body.max_tokens }),
      ...(body.temperature === undefined ? {} : { temperature: body.temperature }),
    },
  };
}

// ─── the reply, as the chunks every provider's is read from ───────────────────────────────────────────────────────────────────────────

// The words an app uses for a model it does not have or cannot use for this: Ollama's "model 'x' not found" and "does not support tools", LM Studio's "model not found".
const MODEL_MISSING = /not found|no such model|does not support|try pulling|unknown model|failed to load model/i;

/** A line longer than this is not one of Ollama's: a reply's lines are a few hundred bytes, a tool call's arguments at most a few thousand. */
const MAX_LINE_CHARS = 1_000_000;

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** A call's id: Ollama gives none, and the transcript names a call by one. */
function callId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return `call_${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** One line of Ollama's reply as an object. A line that is not one is a malformed stream, which the reader takes as a cut one. */
function parseLine(text: string): Record<string, unknown> {
  const line = recordOf(jsonOf(text));
  if (line === undefined) {
    throw new StreamFormatError("a line of the model's reply isn't a JSON object");
  }
  return line;
}

// JSON.parse never yields undefined, so it marks a failure; the SyntaxError is dropped as it can quote the data.
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Ollama's lines, one at a time, as the chunks of an OpenAI-shaped stream. Holds what a reply needs across lines: the tool calls seen and whether it has ended. */
export class OllamaChunks {
  #calls = 0;
  #ended = false as boolean;

  /** Whether the reply said how it ends, with a finish reason or an error. */
  get ended(): boolean {
    return this.#ended;
  }

  /** The chunks one line makes: none for a line with nothing to say. A line that is not JSON is a malformed stream. */
  line(text: string): unknown[] {
    if (this.#ended || text.trim() === "") {
      return [];
    }
    const line = parseLine(text);
    if (line.error !== undefined) {
      this.#ended = true;
      return [{ error: streamError(line.error) }];
    }
    const delta = this.#delta(recordOf(line.message) ?? {});
    const done = line.done === true;
    if (!done && Object.keys(delta).length === 0) {
      return [];
    }
    this.#ended = done;
    const usage = done ? usageOf(line) : undefined;
    return [
      {
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason: done ? this.#finishReason(line.done_reason) : null }],
        ...(usage === undefined ? {} : { usage }),
      },
    ];
  }

  #delta(message: Record<string, unknown>): Record<string, unknown> {
    const content = textOf(message.content);
    const thinking = textOf(message.thinking);
    const calls = this.#toolCalls(message.tool_calls);
    return {
      ...(content === undefined ? {} : { content }),
      ...(thinking === undefined ? {} : { reasoning_content: thinking }),
      ...(calls.length === 0 ? {} : { tool_calls: calls }),
    };
  }

  #toolCalls(raw: unknown): unknown[] {
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.flatMap((item) => {
      const call = recordOf(recordOf(item)?.function);
      const name = textOf(call?.name);
      if (call === undefined || name === undefined) {
        return [];
      }
      const args = call.arguments;
      const index = this.#calls;
      this.#calls += 1;
      // Ollama's arguments are an object; what the chunks carry is the string the assembler parses.
      return [{ index, id: callId(), type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}) } }];
    });
  }

  /** A reply that called a tool ends in `tool_calls`, whatever Ollama's own reason was; `length` is a reply cut at its limit. Any other reason is an ordinary end. */
  #finishReason(reason: unknown): string {
    if (this.#calls > 0) {
      return "tool_calls";
    }
    return reason === "length" ? "length" : "stop";
  }
}

function usageOf(line: Record<string, unknown>): { prompt_tokens: number; completion_tokens: number; total_tokens: number } | undefined {
  const prompt = numberOf(line.prompt_eval_count);
  const completion = numberOf(line.eval_count);
  if (prompt === undefined && completion === undefined) {
    return undefined;
  }
  return { prompt_tokens: prompt ?? 0, completion_tokens: completion ?? 0, total_tokens: (prompt ?? 0) + (completion ?? 0) };
}

/** An error Ollama sent inside its stream, as the error chunk the assembler reads: only its meaning is kept, never its words. */
function streamError(raw: unknown): { code: string; message: string } {
  const text = typeof raw === "string" ? raw : (textOf(recordOf(raw)?.message) ?? "");
  return MODEL_MISSING.test(text)
    ? { code: "model_not_found", message: "the model is not there" }
    : { code: "server_error", message: "the model stopped answering" };
}

/** Ollama's bytes in, server-sent events out: lines are cut as they complete, and the end of the reply is marked once, after the chunk that says how it ends. */
class SseOfLines {
  readonly #chunks = new OllamaChunks();
  readonly #decoder = new TextDecoder();
  readonly #encoder = new TextEncoder();
  #buffer = "";
  #marked = false as boolean;

  /** The events the next bytes complete, or undefined when they complete none; `final` when the body has ended. */
  feed(bytes: Uint8Array | undefined, final: boolean): Uint8Array | undefined {
    const lines = (this.#buffer + this.#decoder.decode(bytes, { stream: !final })).split("\n");
    this.#buffer = final ? "" : (lines.pop() ?? "");
    if (this.#buffer.length > MAX_LINE_CHARS) {
      throw new StreamFormatError("a line of the model's reply is too long");
    }
    const events = lines.flatMap((text) => this.#chunks.line(text)).map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`);
    if (this.#chunks.ended && !this.#marked) {
      this.#marked = true;
      events.push("data: [DONE]\n\n");
    }
    return events.length === 0 ? undefined : this.#encoder.encode(events.join(""));
  }
}

/** Ollama's JSON lines as server-sent events. A reply that ends without saying how it ends ends without a finish reason, which the reader takes as a cut stream. */
export function ndjsonToSse(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const sse = new SseOfLines();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          const out = sse.feed(value, done);
          if (out !== undefined) {
            controller.enqueue(out);
          }
          if (done) {
            controller.close();
            return;
          }
          if (out !== undefined) {
            return;
          }
        }
      } catch (error) {
        // A malformed line ends the reply: the app is let go of rather than read to its end.
        reader.cancel(error).catch(() => undefined);
        throw error;
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

// ─── what the keeper and the app answer instead ───────────────────────────────────────────────────────────────────────────────────────

/** The keeper's own codes (home spec, rule 74) and the status each reads as to `stream-fn`: nothing is answering (503, `down`), or the request is not one it takes. */
const KEEPER_CODES: Readonly<Record<string, number>> = Object.freeze({
  not_set: 503,
  not_running: 503,
  changed: 503,
  /** The Mac's own choice is another model or less room than this call names (it runs what that Mac tested, not what a frame says): nothing is answering this one. */
  not_tested: 503,
  /** The keeper's few places for the person's model are all taken by calls still waiting. */
  busy: 503,
  timeout: 504,
  /** The app answered with a redirect or with something that is not HTTP. */
  bad_upstream: 502,
  too_large: 413,
  bad_request: 400,
});

/** An answer in the shape a provider's refusal has, with a word of our own: nothing the app or the keeper said is kept. */
function refusal(status: number, word: string): Response {
  return Response.json({ error: { message: word } }, { status });
}

const MAX_ERROR_READ = 4096;

async function errorText(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, MAX_ERROR_READ);
  } catch {
    return "";
  }
}

/**
 * A refused call, as the status `stream-fn` reads it to a kind (rule 923): the keeper's `not_set`, `not_running`, `changed`, `not_tested` and `busy` and a gateway timeout read as the
 * app not answering (`down`), a model the app does not have as 404 (`bad_model`), the rest as they came. Whether the app's own words said the model is the trouble is
 * read here and no further: they may quote the person's prompt.
 */
export async function localFailure(response: Response): Promise<Response> {
  const status = response.status;
  // A redirect, from the keeper (which never passes one on) or from anything standing in for it: refused unread, its `Location` never followed or kept.
  if (status >= 300 && status < 400) {
    return refusal(502, "bad_upstream");
  }
  const text = await errorText(response);
  const code = keeperCode(text);
  if (code !== undefined && code in KEEPER_CODES) {
    return refusal(KEEPER_CODES[code] ?? 503, code);
  }
  if (status === 404 || ((status === 400 || status === 500) && MODEL_MISSING.test(text))) {
    return refusal(404, "model_not_found");
  }
  return refusal(status, `local_model_${status}`);
}

/** The keeper's own `{"error": code}`: a string member; the app's errors are objects or longer words. */
function keeperCode(text: string): string | undefined {
  const error = recordOf(jsonOf(text))?.error;
  return typeof error === "string" && /^[a-z_]{1,32}$/.test(error) ? error : undefined;
}

/** The body for the app: Ollama's own shape of the request, the OpenAI shape the one it was built in (LM Studio and any other app that speaks it). Undefined for a body that is not a chat request. */
function bodyFor(choice: LocalChoice, text: string): string | undefined {
  if (choice.app !== "ollama") {
    return text;
  }
  const request = recordOf(jsonOf(text));
  return request === undefined ? undefined : JSON.stringify(ollamaRequest(request as unknown as ChatBody, choice.context));
}

/** One call to the keeper; one that cannot be made reads as the app not answering, unless the call was stopped, which is the caller's to hear. */
async function callKeeper(port: LocalPort, app: LocalKind, body: string, signal: AbortSignal | undefined): Promise<Response> {
  try {
    return await port.call({ app, body, signal });
  } catch (error) {
    if (signal?.aborted === true) {
      throw error;
    }
    return refusal(503, "keeper_unreachable");
  }
}

/**
 * The fetch a local model's chat calls go through: one request to the reserved address becomes one call to the keeper, in the shape the connection's app reads, and
 * its answer comes back as server-sent chunks. A keeper that cannot be reached, or none bound, reads as the app not answering.
 */
export function localSend(port: LocalPort | undefined, choice: LocalChoice): FetchFn {
  return async (_url, init) => {
    if (port === undefined) {
      return refusal(503, "no_keeper");
    }
    const body = typeof init.body === "string" ? bodyFor(choice, init.body) : undefined;
    if (body === undefined) {
      return refusal(400, "bad_request");
    }
    const response = await callKeeper(port, choice.app, body, init.signal ?? undefined);
    if (!response.ok) {
      return localFailure(response);
    }
    if (choice.app !== "ollama" || response.body === null) {
      return response;
    }
    return new Response(ndjsonToSse(response.body), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
}
