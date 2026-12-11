import { commandOfCall } from "@sylo/cli/tool";
import { type CommandBook, commandBook, type Known, NOTHING_KNOWN, TypedFilter } from "@sylo/loop/typed-command";
import { MODEL_PROBLEM_PREFIX, SPEND_LIMIT_PREFIX } from "@sylo/protocol/client/model";
import type { AssistantEventSink, AssistantMessage, JsonObject, Message, TextContent, ThinkingContent, Tool, ToolCall, Usage } from "./contract.ts";
import { isRetryableStatus, ModelCallError } from "./errors.ts";
import { callsWritten, MarkupWatch, markupSpan } from "./native-markup.ts";
import { classifyStreamError } from "./providers.ts";

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fields(value: unknown): Fields {
  return isFields(value) ? value : {};
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function emptyUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/**
 * OpenRouter's usage block, in pi's terms: `input` excludes cached tokens, as pi counts them. OpenRouter reports the call's actual cost in
 * USD but no split, so it lands in `cost.total` alone.
 */
export function parseUsage(raw: unknown): Usage {
  const usage = fields(raw);
  const prompt = fields(usage.prompt_tokens_details);
  const cacheRead = count(prompt.cached_tokens);
  const cacheWrite = count(prompt.cache_write_tokens);
  const input = Math.max(0, count(usage.prompt_tokens) - cacheRead - cacheWrite);
  const output = count(usage.completion_tokens);
  const reasoning = count(fields(usage.completion_tokens_details).reasoning_tokens);
  const total = count(usage.cost);
  return { input, output, cacheRead, cacheWrite, reasoning, totalTokens: input + output + cacheRead + cacheWrite, cost: { ...emptyUsage().cost, total } };
}

// Plaintext reasoning fields, in the order pi's adapter reads them; OpenRouter normalizes to `reasoning`.
const REASONING_FIELDS = Object.freeze(["reasoning_content", "reasoning", "reasoning_text"] as const);

interface OpenThinking {
  readonly block: ThinkingContent;
  readonly field: string;
  readonly details: Fields[];
}

interface OpenToolCall {
  readonly block: ToolCall;
  raw: string;
}

/**
 * What a reply did with call markup written into its words (`native-markup.ts`). Markup is never made a call: `lost` is markup the person never gets that
 * the model is to be asked about once more; `dropped` is markup the person never gets where nothing is asked (the request allowed no call, the reply was
 * cut off, the reply made a call of its own, or the markup repeats a command the run already ran); `quoted` is markup the model read back from a tool result,
 * which is words and stays in them.
 */
export type MarkupOutcome = "lost" | "dropped" | "quoted";

/** What the assembler knows of the request it reads the reply of, to tell what a model's own call markup in its words is. */
export interface MarkupContext {
  /** The tools the request offered. */
  readonly tools: readonly Tool[];
  /** Whether the request lets the model call them: false under `tool_choice: none`, where markup is words that are never shown and asks nothing. */
  readonly calls: boolean;
  /** The reply of an attempt that is carried on, whose blocks this one adds to: its start has been sent. */
  readonly carry?: AssistantMessage | undefined;
  /** The carried reply was cut off at its length limit and this one goes on from its last character: no break is put between them, and the space it starts with is its own. */
  readonly joined?: boolean | undefined;
  /** What the transcript shows (`transcriptKnown`): a command or markup the run already ran, or that a tool result holds, is reporting or quoting, so it is words and is never asked again. */
  readonly known?: Known | undefined;
  /** What tells a command from words: the catalogue, and the person's own command line's additions (their Hub apps). The catalogue's when absent. */
  readonly book?: CommandBook | undefined;
  /** The ids of the calls the request's transcript already holds (`callIdsOf`): a call of this reply that repeats one is renamed (`uniqueCallId`). None when absent. */
  readonly ids?: ReadonlySet<string> | undefined;
}

/** The longest id a renamed call is given: the shortest limit among the providers' (40 characters). */
const MAX_CALL_ID = 40;
/** What a renamed id keeps of the provider's: room is left for the number that follows it. */
const CALL_ID_STEM = MAX_CALL_ID - 6;

/** The ids of every call a transcript holds: the model's own, and those of the results it was given (a call made in its place has only its result's). */
export function callIdsOf(messages: readonly Message[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role === "toolResult") {
      ids.add(message.toolCallId);
    } else if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type === "toolCall") {
          ids.add(part.id);
        }
      }
    }
  }
  return ids;
}

/**
 * The id a call is kept under: the provider's own, unless a call of that id, or one renamed from it, is already in `used`. A result is paired with its call by
 * id alone (the run's ledger of commands, the request that replays them), so where a provider numbers its calls from the start in every reply, or sends no id,
 * a second command was answered with the first one's result and never ran. A repeat is numbered one past the highest number its id has in `used`, which never
 * comes round again while any call of the family is still in view. The rename is made once, as the reply is read, and is kept in the transcript with the call
 * and its result: a replay after a restart sends the ids it saved.
 */
export function uniqueCallId(given: string, used: ReadonlySet<string>): string {
  const stem = given === "" ? "call" : given.slice(0, CALL_ID_STEM);
  // A call sent with no id is always given one: an empty id pairs with every other empty one, in this request and in the run's record.
  if (given === "") {
    return `call_${familyTop(stem, used) + 1}`;
  }
  const top = Math.max(used.has(given) ? 1 : 0, familyTop(stem, used));
  return top === 0 ? given : `${stem}_${top + 1}`;
}

/** The highest number an id of `stem`'s family (`stem_2`, `stem_3`, ...) has in `used`; 0 when none is there. */
function familyTop(stem: string, used: ReadonlySet<string>): number {
  let top = 0;
  for (const id of used) {
    const number = id.startsWith(`${stem}_`) ? id.slice(stem.length + 1) : "";
    if (/^[1-9]\d{0,4}$/u.test(number)) {
      top = Math.max(top, Number(number));
    }
  }
  return top;
}

// Whitespace at the end of the words held back, so the space before markup that follows is never shown.
const TRAILING_SPACE = /\s+$/;
const LEADING_SPACE = /^\s+/;
const BLANK = /\s/;

/**
 * Builds one reply from OpenRouter's stream chunks and writes pi's events as it goes. Nothing reaches the sink before the first delta, so a
 * call that fails before then can be retried unseen.
 *
 * A model's own call markup in its words (`native-markup.ts`) never reaches the sink and never runs: the words stop where it starts, and `markup` says what it
 * was, for the caller to ask the model once more to make the call with the tool. The one exception is markup the model read back from a tool result (the
 * command it holds stands in one): that is quoting, it is words, and the reply is whole as it was written. A `sylo` command typed in the words (`@sylo/loop/typed-command`) is cut the same way: the words stop where
 * it starts and `typed` counts it. What was cut is kept by nothing: not the command, not the markup, so nothing after the sink, the model's ask among it, can carry it.
 */
export class ReplyAssembler {
  readonly output: AssistantMessage;
  upstream: string | undefined;
  /** The model the stream says is writing, in the provider's own words, and whether it has said another since: for `answeredBy` alone, never logged. */
  named: string | undefined;
  renamed = false;
  /** What call markup in the words was, once the reply is finished; undefined when there was none. */
  markup: MarkupOutcome | undefined;
  /** How many `sylo` commands the words wrote as text, once the reply is finished: 1 when the first cut them short, else 0. */
  typed = 0;
  readonly #sink: AssistantEventSink;
  readonly #context: MarkupContext;
  /** All the words the model wrote, shown or not (`MarkupWatch.text`), and where call markup starts in them and how much of their end may yet become some. */
  readonly #raw: MarkupWatch;
  /** How much of `#raw` has been read by `#words`: all of it that is no markup, less a tail that may yet become markup. */
  #read = 0;
  readonly #words: TypedFilter;
  /**
   * The words as the person gets them, commands cut, `#cleaned` long: `#shown` of them are in the reply and `#unsent` is the rest; `#bare` is their length
   * without the blanks they end with. Only what is added and what is sent is read, never the whole words.
   */
  #cleaned = 0;
  #unsent = "";
  #shown = 0;
  #bare = 0;
  /** Where call markup starts in `#raw`, once it does. */
  #cut = -1;
  #started: boolean = false;
  #text: TextContent | undefined;
  #thinking: OpenThinking | undefined;
  readonly #calls = new Map<number, OpenToolCall>();
  /** The ids of the calls in view: the transcript's, the carried reply's, and each call of this reply once it is closed. */
  readonly #ids: Set<string>;
  #finishReason: string | undefined;
  #costReported = false;
  /** The kind of the first delta the stream carried: the model's thinking, its words or a call. */
  #first: FirstDelta | undefined;
  /** Whether a delta of the reply's words has come. */
  #textBegan = false as boolean;
  /** `finish` has closed the blocks: a second `finish` (the reply made to stand as cut after its stream failed at its end) closes none again. */
  #closed = false as boolean;

  constructor(model: string, sink: AssistantEventSink, context: MarkupContext = { tools: [], calls: false }) {
    this.#sink = sink;
    this.#context = context;
    this.#words = new TypedFilter(context.book ?? commandBook(), context.known);
    this.#raw = new MarkupWatch(context.tools);
    this.#ids = new Set([...(context.ids ?? []), ...(context.carry === undefined ? [] : callIdsOf([context.carry]))]);
    this.output = {
      role: "assistant",
      content: [],
      api: "openai-completions",
      provider: "openrouter",
      model,
      usage: emptyUsage(),
      stopReason: "pending",
      timestamp: Date.now(),
    };
    if (context.carry !== undefined) {
      this.output.content.push(...context.carry.content);
      if (context.carry.responseId !== undefined) {
        this.output.responseId = context.carry.responseId;
      }
      this.#started = true;
    }
  }

  /** Whether any event has reached the sink. After that, the call is never retried, unless the sink holds its events back (a background call's). */
  get started(): boolean {
    return this.#started;
  }

  /** How much has streamed so far: the characters of text, reasoning and tool-call arguments. */
  get streamedChars(): number {
    let chars = 0;
    for (const block of this.output.content) {
      if (block.type === "text") {
        chars += block.text.length;
      } else if (block.type === "thinking") {
        chars += block.thinking.length;
      }
    }
    for (const call of this.#calls.values()) {
      chars += call.raw.length;
    }
    return chars + this.#raw.length - this.#shown;
  }

  /** Whether the provider said what the call cost: false for one that sent no usage, or usage without a cost. */
  get costReported(): boolean {
    return this.#costReported;
  }

  /** What the first delta of the stream was, or undefined while none has come: content-free, for the call's report. */
  get firstDelta(): FirstDelta | undefined {
    return this.#first;
  }

  /** Whether the stream has carried any of the reply's words yet: content-free, for the call's report. */
  get textBegan(): boolean {
    return this.#textBegan;
  }

  /** Whether the stream has said how it ends; what follows is the usage and the end. */
  get finished(): boolean {
    return this.#finishReason !== undefined;
  }

  /** Whether every call's arguments, as far as they streamed, are whole: none at all, or a JSON object, which is all `parseArguments` reads as written. */
  get callsWhole(): boolean {
    return [...this.#calls.values()].every((call) => wholeArguments(call.raw));
  }

  /** Applies one chunk and returns whether it carried a delta. An error chunk throws. */
  apply(chunk: unknown): boolean {
    if (!isFields(chunk)) {
      throw new ModelCallError("bad_stream", "The model stream sent a chunk that isn't an object", { retryable: true });
    }
    if (chunk.error !== undefined) {
      throw streamError(chunk.error);
    }
    this.#meta(chunk);
    if (chunk.usage !== undefined && chunk.usage !== null) {
      this.output.usage = parseUsage(chunk.usage);
      this.#costReported = isFields(chunk.usage) && typeof chunk.usage.cost === "number" && Number.isFinite(chunk.usage.cost);
    }
    const choice = fields(Array.isArray(chunk.choices) ? chunk.choices[0] : undefined);
    const delta = fields(choice.delta);
    const reasoning = this.#reasoning(delta);
    const content = this.#content(delta);
    const calls = this.#toolCalls(delta.tool_calls);
    this.#finishReason = text(choice.finish_reason) ?? this.#finishReason;
    this.#first ??= firstOf(reasoning, content, calls);
    this.#textBegan ||= content;
    return reasoning || content || calls;
  }

  /**
   * Closes every block and settles the stop reason. Throws when the stream ended without one, or with an error or filter reason. `stands`: the reply ends
   * where it is, as one cut at its length limit, whatever its stream said: the words that went on after a cut reply failed, and what the person has is the reply.
   */
  finish(stands?: "length"): void {
    this.#closeBlocks();
    const reason = stands ?? this.#finishReason;
    if (reason === undefined) {
      throw new ModelCallError("bad_stream", "The model stream ended without a finish reason", { retryable: true });
    }
    this.output.rawStopReason = reason;
    const stopReason = mapStopReason(reason);
    if (stopReason === undefined) {
      // "error" is how a gateway tells that the upstream provider dropped the reply mid-stream: the lab mode asks again once (`#askDropped`), a filter never.
      throw new ModelCallError("finish_reason", `The model stopped with finish reason ${reason}`, { upstreamDropped: reason === "error" });
    }
    // A reply that stopped to call a tool and holds no call, no words and no markup lost its call on the way: the provider dropped it, so it is asked
    // again as a dropped reply is (`#askDropped`). A reply that stopped with nothing is the model's own silence, and stands.
    if (stopReason === "toolUse" && this.markup === undefined && this.typed === 0 && !this.output.content.some((block) => block.type !== "thinking")) {
      throw new ModelCallError("finish_reason", `The model stopped with finish reason ${reason} and no call`, { upstreamDropped: true });
    }
    this.output.stopReason = stopReason;
  }

  /** Lets the held words go, settles markup and ends every block of this attempt, once: the blocks carried from an earlier attempt were closed with it. */
  #closeBlocks(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#release(true);
    this.#settleMarkup();
    for (const [contentIndex, block] of this.output.content.entries()) {
      if (contentIndex >= (this.#context.carry?.content.length ?? 0)) {
        this.#close(contentIndex, block);
      }
    }
  }

  done(): void {
    const reason = this.output.stopReason;
    if (reason !== "stop" && reason !== "length" && reason !== "toolUse") {
      throw new ModelCallError("bad_stream", "The reply isn't finished");
    }
    this.#start();
    this.#sink.push({ type: "done", reason, message: this.output });
  }

  fail(error: ModelCallError): void {
    if (this.#thinking !== undefined) {
      this.#seal(this.#thinking);
    }
    this.output.stopReason = error.code === "aborted" ? "aborted" : "error";
    this.output.errorMessage = error.message;
    // Why the model did not answer, content-free, for the turn that ends on it (rule 926): `problem:` and a kind of rule 923.
    if (error.problem !== undefined) {
      this.output.rawStopReason = `${MODEL_PROBLEM_PREFIX}${error.problem}`;
    }
    // Which of the account's limits refused the call, so the run that ends on it says that limit, not the state the account is in by then.
    if (error.limit !== undefined) {
      this.output.rawStopReason = `${SPEND_LIMIT_PREFIX}${error.limit}`;
    }
    this.#sink.push({ type: "error", reason: this.output.stopReason, error: this.output });
  }

  #meta(chunk: Fields): void {
    const id = text(chunk.id);
    const model = text(chunk.model);
    if (this.output.responseId === undefined && id !== undefined) {
      this.output.responseId = id;
    }
    if (this.output.responseModel === undefined && model !== undefined && model !== this.output.model) {
      this.output.responseModel = model;
    }
    this.named ??= model;
    this.renamed ||= model !== undefined && model !== this.named;
    this.upstream ??= text(chunk.provider);
  }

  #start(): void {
    if (!this.#started) {
      this.#started = true;
      this.#sink.push({ type: "start", partial: this.output });
    }
  }

  #open<B extends TextContent | ThinkingContent | ToolCall>(block: B, type: "text_start" | "thinking_start" | "toolcall_start"): number {
    this.#start();
    const contentIndex = this.output.content.push(block) - 1;
    this.#sink.push({ type, contentIndex, partial: this.output });
    return contentIndex;
  }

  #content(delta: Fields): boolean {
    const chunk = text(delta.content);
    if (chunk === undefined) {
      return false;
    }
    this.#raw.add(chunk);
    this.#release(false);
    return true;
  }

  /**
   * Sends the words that are safe to show: those before any call markup, less, until the reply is whole, a tail that may be the start of some
   * (`<｜DS`); and, of those, the words before a `sylo` command typed as text (`TypedFilter` holds back the end that may yet become one). Whitespace at the
   * end is held until more words follow, so the space before markup or a command that follows is never shown. A reply that starts with either opens no
   * text at all.
   */
  #release(whole: boolean): void {
    if (this.#cut === -1 && this.markup !== "quoted") {
      this.#cut = this.#raw.start();
    }
    // Once the reply is whole, markup that stands in a tool result is the model quoting what it read: words, so everything held back at it is let go.
    if (whole && this.#cut !== -1 && this.#quoted()) {
      this.markup = "quoted";
      this.#cut = -1;
    }
    let end = this.#raw.length;
    if (this.#cut !== -1) {
      end = this.#cut;
    } else if (!whole) {
      end -= this.#raw.holdBack();
    }
    end = Math.max(this.#read, end);
    if (end > this.#read) {
      this.#words.feed(this.#raw.slice(this.#read, end));
    }
    this.#read = end;
    if (whole) {
      const done = this.#words.finish();
      this.#grow(done.rest);
      this.typed = done.commands;
    } else {
      this.#grow(this.#words.grown());
    }
    const held = !whole || this.#cut !== -1 || this.typed > 0;
    const safe = Math.max(this.#shown, held ? this.#bare : this.#cleaned);
    let chunk = "";
    if (safe > this.#shown) {
      chunk = this.#unsent.slice(0, safe - this.#shown);
      this.#unsent = this.#unsent.slice(safe - this.#shown);
    }
    if (this.#text === undefined) {
      chunk = this.#firstWords(chunk);
    }
    this.#shown = safe;
    if (chunk === "") {
      return;
    }
    if (this.#text === undefined) {
      this.#text = { type: "text", text: "" };
      this.#open(this.#text, "text_start");
      chunk = `${this.#seam()}${chunk}`;
    }
    this.#text.text += chunk;
    this.#sink.push({ type: "text_delta", contentIndex: this.output.content.indexOf(this.#text), delta: chunk, partial: this.output });
  }

  /** Adds to the words as the person gets them, keeping where the blanks they end with start: only the words added are read for it. */
  #grow(words: string): void {
    const end = wordsEnd(words);
    if (end > 0) {
      this.#bare = this.#cleaned + end;
    }
    this.#cleaned += words.length;
    this.#unsent += words;
  }

  /**
   * The words a text opens with, as they are shown: without the space they start with, except where they go on after a cut reply (`MarkupContext.joined`), whose
   * first space may be the one between two words and is kept unless the cut left one already.
   */
  #firstWords(chunk: string): string {
    const joins = this.#context.joined === true && !TRAILING_SPACE.test(lastWords(this.#context.carry));
    return joins ? chunk : chunk.replace(LEADING_SPACE, "");
  }

  /**
   * What stands between the words carried from an earlier attempt and this reply's: a reply that goes on after the words of one asked again starts a paragraph of
   * its own, so it never joins the line they end on; one that goes on after a cut reply is the rest of the same sentence.
   */
  #seam(): string {
    const { carry, joined } = this.#context;
    return joined !== true && carry?.content.some((block) => block.type === "text" && block.text.trim() !== "") === true ? "\n\n" : "";
  }

  /**
   * Whether the markup the words hold is the model quoting a tool result (`Known.quotes`): every call it writes holds text that stands in one (the command, for a
   * `sylo` call), or, when it writes no call the tools take, its opening stands in one. A page that holds markup, read back to the person, is quoted in any of
   * the forms a model quotes in (a blockquote, inline code, quotes, mid-sentence), and where the model got the text from is the only thing that tells it from a call
   * the model means to make.
   */
  #quoted(): boolean {
    const known = this.#context.known ?? NOTHING_KNOWN;
    const tail = this.#raw.text.slice(this.#cut);
    const written = callsWritten(tail, this.#context.tools);
    if (written === undefined) {
      return known.echoes(tail);
    }
    // the markup's own text may be the quote, whatever escapes its values were written in and whatever words follow it (`markupSpan`), and the call it parses
    // to may be: every text it holds stands in a result
    return (
      known.quotes(markupSpan(tail, this.#context.tools)) ||
      written.every((call) => {
        const texts = Object.values(call.arguments).filter((value): value is string => typeof value === "string" && value !== "");
        return texts.length > 0 ? texts.every((value) => known.quotes(value)) : known.echoes(tail);
      })
    );
  }

  /** Settles call markup in the words once the reply is whole: what it was, and the calls it wrote. It is never made a call. */
  #settleMarkup(): void {
    if (this.#cut === -1) {
      return;
    }
    const { tools, calls: allowed } = this.#context;
    const written = callsWritten(this.#raw.text.slice(this.#cut), tools);
    const asks = allowed && tools.length > 0 && this.#calls.size === 0 && this.#finishReason !== "length";
    // markup that repeats commands the run already ran is the model reporting on them: it is cut like any other, and asks nothing
    this.markup = asks && !(written !== undefined && this.#ranAll(written)) ? "lost" : "dropped";
  }

  /** Whether every call is a `sylo` command this run already ran. */
  #ranAll(written: readonly { readonly name: string; readonly arguments: JsonObject }[]): boolean {
    const known = this.#context.known ?? NOTHING_KNOWN;
    return written.every((call) => {
      const command = commandOfCall(call.arguments);
      return command !== undefined && known.ran(command);
    });
  }

  #reasoning(delta: Fields): boolean {
    const field = REASONING_FIELDS.find((name) => text(delta[name]) !== undefined);
    const chunk = field === undefined ? undefined : text(delta[field]);
    const details = Array.isArray(delta.reasoning_details) ? delta.reasoning_details.filter(isReasoningDetail) : [];
    if (chunk === undefined && details.length === 0) {
      return false;
    }
    const thinking = this.#openThinking(field ?? "reasoning");
    for (const detail of details) {
      appendDetail(thinking.details, detail);
    }
    if (chunk !== undefined) {
      thinking.block.thinking += chunk;
      const contentIndex = this.output.content.indexOf(thinking.block);
      this.#sink.push({ type: "thinking_delta", contentIndex, delta: chunk, partial: this.output });
    }
    return true;
  }

  #openThinking(field: string): OpenThinking {
    if (this.#thinking === undefined) {
      this.#thinking = { block: { type: "thinking", thinking: "" }, field, details: [] };
      this.#open(this.#thinking.block, "thinking_start");
    }
    return this.#thinking;
  }

  #toolCalls(raw: unknown): boolean {
    if (!Array.isArray(raw) || raw.length === 0) {
      return false;
    }
    for (const part of raw.filter(isFields)) {
      const fn = fields(part.function);
      const index = typeof part.index === "number" ? part.index : this.#calls.size;
      let call = this.#calls.get(index);
      if (call === undefined) {
        call = { block: { type: "toolCall", id: "", name: "", arguments: {} }, raw: "" };
        this.#calls.set(index, call);
        this.#open(call.block, "toolcall_start");
      }
      call.block.id ||= text(part.id) ?? "";
      call.block.name ||= text(fn.name) ?? "";
      const chunk = typeof fn.arguments === "string" ? fn.arguments : "";
      call.raw += chunk;
      this.#sink.push({ type: "toolcall_delta", contentIndex: this.output.content.indexOf(call.block), delta: chunk, partial: this.output });
    }
    return true;
  }

  #close(contentIndex: number, block: TextContent | ThinkingContent | ToolCall): void {
    switch (block.type) {
      case "text":
        this.#sink.push({ type: "text_end", contentIndex, content: block.text, partial: this.output });
        return;
      case "thinking":
        if (this.#thinking !== undefined) {
          this.#seal(this.#thinking);
        }
        this.#sink.push({ type: "thinking_end", contentIndex, content: block.thinking, partial: this.output });
        return;
      case "toolCall": {
        const raw = [...this.#calls.values()].find((call) => call.block === block)?.raw ?? "";
        block.arguments = parseArguments(raw);
        block.id = uniqueCallId(block.id, this.#ids);
        this.#ids.add(block.id);
        this.#sink.push({ type: "toolcall_end", contentIndex, toolCall: block, partial: this.output });
        return;
      }
    }
  }

  // pi's replay format: the structured details as JSON when the stream sent them, else the name of the plaintext field.
  #seal(thinking: OpenThinking): void {
    thinking.block.thinkingSignature = thinking.details.length > 0 ? JSON.stringify(thinking.details) : thinking.field;
  }
}

/** The kind of a stream's first delta: the model's thinking, its words, or a call. */
export type FirstDelta = "thinking" | "text" | "tool";

/** Which kind a chunk's delta was, thinking before words before a call when it carried more than one; undefined for a chunk with none. */
function firstOf(reasoning: boolean, content: boolean, calls: boolean): FirstDelta | undefined {
  if (reasoning) {
    return "thinking";
  }
  if (content) {
    return "text";
  }
  return calls ? "tool" : undefined;
}

/** Where `words` end without the blanks they end with (`TRAILING_SPACE`), read from their end: 0 when they are all blanks. */
function wordsEnd(words: string): number {
  let end = words.length;
  while (end > 0 && BLANK.test(words.charAt(end - 1))) {
    end -= 1;
  }
  return end;
}

/** The words a carried reply ends with: its last text, or none. */
function lastWords(carry: AssistantMessage | undefined): string {
  const last = carry?.content.findLast((block) => block.type === "text");
  return last?.type === "text" ? last.text : "";
}

function mapStopReason(reason: string): "stop" | "length" | "toolUse" | undefined {
  switch (reason) {
    case "stop":
    case "end":
      return "stop";
    case "length":
      return "length";
    case "tool_calls":
    case "function_call":
      return "toolUse";
    default:
      return undefined;
  }
}

function isReasoningDetail(value: unknown): value is Fields {
  return isFields(value) && typeof value.type === "string" && value.type.startsWith("reasoning.");
}

function mergedField(type: unknown): "text" | "summary" | undefined {
  if (type === "reasoning.text") {
    return "text";
  }
  return type === "reasoning.summary" ? "summary" : undefined;
}

// OpenRouter streams reasoning details as deltas: consecutive text or summary pieces join into one entry, encrypted ones stay apart (as pi does).
function appendDetail(details: Fields[], detail: Fields): void {
  const last = details.at(-1);
  const key = mergedField(detail.type);
  if (last === undefined || key === undefined || last.type !== detail.type) {
    details.push({ ...detail });
    return;
  }
  last[key] = `${String(last[key] ?? "")}${String(detail[key] ?? "")}`;
  for (const name of ["id", "format", "index", "signature"]) {
    if (last[name] === undefined || last[name] === null || last[name] === "") {
      last[name] = detail[name];
    }
  }
}

/** Whether a call's arguments as written are whole: none, or a JSON object (`parseArguments` reads anything else as none). */
function wholeArguments(raw: string): boolean {
  if (raw.trim() === "") {
    return true;
  }
  try {
    return isJsonObject(JSON.parse(raw));
  } catch {
    return false;
  }
}

function parseArguments(raw: string): JsonObject {
  if (raw.trim() === "") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isJsonObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// JSON.parse only ever yields JSON values, so an object it returned is a JSON object all the way down.
function isJsonObject(value: unknown): value is JsonObject {
  return isFields(value);
}

function streamError(raw: unknown): ModelCallError {
  const error = fields(raw);
  const code = typeof error.code === "number" || typeof error.code === "string" ? error.code : "unknown";
  const message = (text(error.message) ?? "no message").slice(0, 300);
  // What the error means (rule 923), read from its code and text; the text itself is not kept past the reply's own `errorMessage`.
  const problem = classifyStreamError(code, message);
  const retryable = typeof code === "number" ? isRetryableStatus(code) : code === "server_error" || problem === "overloaded" || problem === "down";
  return new ModelCallError("stream_error", `The model stream failed (${code}): ${message}`, { retryable, ...(problem === undefined ? {} : { problem }) });
}
