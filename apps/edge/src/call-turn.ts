// One turn of a phone call, answered: the call's prompt to the model, the model's words streamed back to the line as OpenAI Server-Sent Events,
// paced so the callee never waits in silence. When the first word is slow a fixed filler goes out first; when the model fails or stalls before
// a word, it is tried once more while a second filler plays; when that fails too, the apology is said and the line is told to hang up. Once
// words have gone out, a failure ends the turn with what was said: a sentence heard can't be started over (@sylo/call/pace holds the rules).
//
// The line's own tools the model calls (hang up, keypad tones, skip a turn) go back as `tool_calls` for the line to run; ours (hold, end the
// call, ask the person) are handed to the desk, which acts on them, and never reach the line. A turn that asks the person and said nothing
// says the fixed "One moment, let me check." first; a turn the desk gives a fixed line to lead with (the follow-up when an ask's wait ran out)
// says it before the model's words, and that line stands in for the filler. What was said, filler or the model's, is told as it goes so the
// person's devices show it live. Nothing here keeps or logs a word: the desk keeps the answer, and the log gets counts and durations.

import {
  type ChunkContext,
  completionBody,
  type LineTool,
  type LineToolCall,
  lineToolName,
  type OwnToolCall,
  readOwnToolCall,
  SSE_DONE,
  sseFinish,
  sseStart,
  sseText,
  sseToolCalls,
  toolOwner,
  validDigits,
} from "@sylo/call/completions";
import { CHECKING_LINE, FAILURE_LINE, GOODBYE_LINE } from "@sylo/call/lines";
import { nextDeadline, type PaceAction, type PaceEvent, type PaceState, startPace, stepPace } from "@sylo/call/pace";
import type { AssistantMessage, AssistantMessageEvent, Message, ToolCall } from "./model/contract.ts";
import type { CallModel } from "./turn-host.ts";

/** The longest answer a turn's model may write: a few spoken sentences. */
export const CALL_TURN_MAX_TOKENS = 400;

/** What was said on the line in this turn, as it went: a fixed filler, the model's words (a clause at a time, growing until `final`), keys pressed. */
export type Spoken =
  | { readonly kind: "filler"; readonly text: string }
  | { readonly kind: "said"; readonly text: string; readonly final: boolean }
  | { readonly kind: "press"; readonly digits: string };

/** A turn as it ended: what was said, the line's tools it called, ours, and whether the model failed and the apology ended it. */
export interface TurnOutcome {
  readonly text: string;
  readonly lineTools: readonly LineToolCall[];
  readonly own: readonly OwnToolCall[];
  readonly failed: boolean;
  /** How many tries of the model it took, and how long until the first word went out, for the log. */
  readonly tries: number;
  readonly firstWordMs: number | undefined;
}

export interface TurnInput {
  /** The model, or undefined where none is configured: the turn is then a failure from the start. */
  readonly model: CallModel | undefined;
  readonly messages: readonly Message[];
  /** The tool names the line offered, to answer with its own names for its tools. */
  readonly offered: readonly string[];
  /** Whether the line asked for Server-Sent Events. */
  readonly stream: boolean;
  readonly context: ChunkContext;
  /** Aborted when the turn is cut: the callee spoke again, or the call ended. The stream then closes with what was said. */
  readonly signal: AbortSignal;
  readonly now: () => number;
  /** Told each thing said as it goes out. Never throws back into the turn. */
  readonly spoken: (spoken: Spoken) => void;
  /** Fixed words said first, before the model's: they cover the model's first word as the filler would. */
  readonly lead?: string;
}

export interface AnsweredTurn {
  readonly response: Response;
  /** The turn as it ended; undefined when it was cut before it ended. */
  readonly outcome: Promise<TurnOutcome | undefined>;
}

const encoder = new TextEncoder();

/** Where a turn's answer goes: streamed as events, or gathered into one completion for a request that doesn't stream. */
interface Sink {
  text(text: string): void;
  end(calls: readonly LineToolCall[]): void;
}

/** Answers one turn: the response starts at once (its first event), and the words follow as the model writes them. */
export function answerTurn(input: TurnInput): AnsweredTurn {
  const outcome = Promise.withResolvers<TurnOutcome | undefined>();
  if (input.stream) {
    const abortOnCancel = new AbortController();
    let send: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        send = controller;
        controller.enqueue(encoder.encode(sseStart(input.context)));
      },
      cancel() {
        // The line hung up on the request: what is being said is cut, as a barge-in cuts it.
        abortOnCancel.abort();
      },
    });
    const write = (text: string): void => {
      try {
        send?.enqueue(encoder.encode(text));
      } catch {
        // The stream was cancelled: nothing more reaches the line.
      }
    };
    const sink: Sink = {
      text: (text) => write(sseText(input.context, text)),
      end: (calls) => {
        if (calls.length > 0) {
          write(sseToolCalls(input.context, calls));
        }
        write(sseFinish(input.context, calls.length > 0 ? "tool_calls" : "stop"));
        write(SSE_DONE);
        try {
          send?.close();
        } catch {
          // Already closed by a cancel.
        }
      },
    };
    const signal = AbortSignal.any([input.signal, abortOnCancel.signal]);
    new Turn({ ...input, signal }, sink).run().then(outcome.resolve, outcome.reject);
    const response = new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
    return { response, outcome: outcome.promise };
  }
  // A request that doesn't stream gets the whole answer at its end: the fillers would only make it longer, so none is said.
  let gathered = "";
  const finished = Promise.withResolvers<readonly LineToolCall[]>();
  const sink: Sink = {
    text: (text) => {
      gathered += text;
    },
    end: (calls) => finished.resolve(calls),
  };
  new Turn(input, sink, { fillers: false }).run().then(outcome.resolve, outcome.reject);
  const response = finished.promise.then((calls) => Response.json(completionBody(input.context, gathered.trim(), calls)));
  return { response: responseOf(response), outcome: outcome.promise };
}

/** A response whose body waits on `later`, so the request is answered as soon as it is whole. */
function responseOf(later: Promise<Response>): Response {
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const response = await later;
      controller.enqueue(new Uint8Array(await response.arrayBuffer()));
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

/** One try of the model: its events read one at a time, and its own abort. */
interface Attempt {
  readonly abort: AbortController;
  readonly events: AsyncIterator<AssistantMessageEvent>;
  next: Promise<IteratorResult<AssistantMessageEvent>> | undefined;
}

class Turn {
  readonly #input: TurnInput;
  readonly #sink: Sink;
  readonly #fillers: boolean;
  #pace: PaceState;
  #said = "";
  /** The model's words since the last clause that ended: shown growing, then as a line of its own once it ends. */
  #pending = "";
  #tries = 0;
  readonly #startedAt: number;
  #firstWordAt: number | undefined;

  constructor(input: TurnInput, sink: Sink, options: { readonly fillers: boolean } = { fillers: true }) {
    this.#input = input;
    this.#sink = sink;
    this.#fillers = options.fillers;
    this.#startedAt = input.now();
    const pace = startPace(this.#startedAt);
    this.#pace = input.lead === undefined ? pace : { ...pace, fillerSaid: true };
  }

  async run(): Promise<TurnOutcome | undefined> {
    if (this.#input.lead !== undefined) {
      this.#fixedWords(this.#input.lead);
    }
    let attempt = this.#attempt();
    let final: AssistantMessage | undefined;
    let failed = false;
    for (;;) {
      if (this.#input.signal.aborted) {
        attempt?.abort.abort();
        this.#flushClause();
        this.#sink.end([]);
        return undefined;
      }
      const event = await this.#nextEvent(attempt);
      const step = stepPace(this.#pace, this.#paceEvent(event));
      this.#pace = step.state;
      if (event.type === "model" && event.event.type === "text_delta" && event.event.delta !== "") {
        this.#words(event.event.delta);
      }
      if (event.type === "model" && event.event.type === "done") {
        final = event.event.message;
      }
      const acted = this.#act(step.actions, attempt);
      attempt = acted.attempt;
      if (acted.hangup) {
        failed = true;
        break;
      }
      if (acted.finish) {
        break;
      }
    }
    attempt?.abort.abort();
    this.#flushClause();
    return this.#finish(final, failed);
  }

  /** The next thing that happens: the running try's next event, its end, or the pace's deadline. */
  async #nextEvent(
    attempt: Attempt | undefined,
  ): Promise<
    { readonly type: "model"; readonly event: AssistantMessageEvent } | { readonly type: "ended" } | { readonly type: "tick" } | { readonly type: "abort" }
  > {
    const deadline = nextDeadline(this.#pace);
    const waits: Promise<
      { readonly type: "model"; readonly event: AssistantMessageEvent } | { readonly type: "ended" } | { readonly type: "tick" } | { readonly type: "abort" }
    >[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (attempt !== undefined) {
      attempt.next ??= attempt.events.next();
      waits.push(attempt.next.then((result) => (result.done === true ? { type: "ended" as const } : { type: "model" as const, event: result.value })));
    }
    if (deadline !== undefined) {
      waits.push(
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ type: "tick" }), Math.max(0, deadline - this.#input.now()));
        }),
      );
    }
    waits.push(
      new Promise((resolve) => {
        if (this.#input.signal.aborted) {
          resolve({ type: "abort" });
        }
        this.#input.signal.addEventListener("abort", () => resolve({ type: "abort" }), { once: true });
      }),
    );
    const next = await Promise.race(waits);
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (next.type === "model" || next.type === "ended") {
      if (attempt !== undefined) {
        attempt.next = undefined;
      }
    }
    return next;
  }

  #paceEvent(
    event:
      | { readonly type: "model"; readonly event: AssistantMessageEvent }
      | { readonly type: "ended" }
      | { readonly type: "tick" }
      | { readonly type: "abort" },
  ): PaceEvent {
    const at = this.#input.now();
    if (event.type === "tick" || event.type === "abort") {
      return { type: "tick", at };
    }
    if (event.type === "ended") {
      // A stream that ended without its last event failed.
      return { type: "error", at };
    }
    switch (event.event.type) {
      case "text_delta":
        return event.event.delta === "" ? { type: "tick", at } : { type: "token", at };
      case "toolcall_start":
      case "toolcall_delta":
      case "toolcall_end":
        return { type: "token", at };
      case "done":
        return { type: "end", at };
      case "error":
        return { type: "error", at };
      default:
        return { type: "tick", at };
    }
  }

  /** Does what the pace said: says a fixed line, starts the next try, or ends the turn. */
  #act(
    actions: readonly PaceAction[],
    attempt: Attempt | undefined,
  ): { readonly attempt: Attempt | undefined; readonly finish: boolean; readonly hangup: boolean } {
    let running = attempt;
    for (const action of actions) {
      switch (action.type) {
        case "say":
          if (action.text === FAILURE_LINE || this.#fillers) {
            this.#fixed(action.text);
          }
          break;
        case "retry":
          running?.abort.abort();
          running = this.#attempt();
          break;
        case "hangup":
          return { attempt: running, finish: true, hangup: true };
        case "finish":
          return { attempt: running, finish: true, hangup: false };
      }
    }
    return { attempt: running, finish: false, hangup: false };
  }

  /** Starts a try of the model; with none configured, a try that fails at once. */
  #attempt(): Attempt | undefined {
    this.#tries += 1;
    const model = this.#input.model;
    const abort = new AbortController();
    if (model === undefined) {
      const failing: AsyncIterator<AssistantMessageEvent> = { next: () => Promise.resolve({ done: true, value: undefined }) };
      return { abort, events: failing, next: undefined };
    }
    const signal = AbortSignal.any([abort.signal, this.#input.signal]);
    const stream = model(this.#input.messages, { maxTokens: CALL_TURN_MAX_TOKENS, signal });
    return { abort, events: stream[Symbol.asyncIterator](), next: undefined };
  }

  #fixed(text: string): void {
    this.#flushClause();
    this.#markFirstWord();
    const lead = this.#said === "" ? "" : " ";
    this.#said += `${lead}${text}`;
    this.#sink.text(`${lead}${text}`);
    this.#tell({ kind: "filler", text });
  }

  #words(delta: string): void {
    this.#markFirstWord();
    // A filler said before the model's words ends with its own full stop; the model's words follow after a space.
    const text = this.#said !== "" && this.#pending === "" && !/^\s/u.test(delta) && /[.!?]$/u.test(this.#said) ? ` ${delta}` : delta;
    this.#said += text;
    this.#sink.text(text);
    this.#pending += delta;
    // A clause ends at `.`, `!`, `?` or `;` before a space, or at a line break, as @sylo/call/transcript's splitter cuts them.
    for (;;) {
      const match = this.#pending.match(/[.!?;](?=\s)|\n/u);
      if (match?.index === undefined) {
        break;
      }
      const end = match.index + match[0].length;
      const clause = this.#pending.slice(0, end).trim();
      this.#pending = this.#pending.slice(end);
      if (clause !== "") {
        this.#tell({ kind: "said", text: clause, final: true });
      }
    }
    const held = this.#pending.trim();
    if (held !== "") {
      this.#tell({ kind: "said", text: held, final: false });
    }
  }

  #flushClause(): void {
    const rest = this.#pending.trim();
    this.#pending = "";
    if (rest !== "") {
      this.#tell({ kind: "said", text: rest, final: true });
    }
  }

  #markFirstWord(): void {
    this.#firstWordAt ??= this.#input.now();
  }

  #tell(spoken: Spoken): void {
    try {
      this.#input.spoken(spoken);
    } catch {
      // What the person's devices are shown never holds up what the callee hears.
    }
  }

  /** The turn's end: the line's tools and ours read from the model's last reply, the goodbye said when ending with none, then the stream closed. */
  #finish(final: AssistantMessage | undefined, failed: boolean): TurnOutcome {
    const lineTools: LineToolCall[] = [];
    const own: OwnToolCall[] = [];
    if (failed) {
      lineTools.push(this.#lineCall("hangup", "{}"));
    } else {
      for (const call of toolCalls(final)) {
        this.#readTool(call, lineTools, own);
      }
      this.#ending(own, lineTools);
    }
    this.#sink.end(lineTools);
    return {
      text: this.#said.trim(),
      lineTools,
      own,
      failed,
      tries: this.#tries,
      firstWordMs: this.#firstWordAt === undefined ? undefined : this.#firstWordAt - this.#startedAt,
    };
  }

  /**
   * The end of a turn's answer: a turn that asks the person and said nothing says it will check; a call the model ended says its goodbye (the fixed one when the model said nothing) and then hangs up; an answer
   * with nothing to say and nothing to do tells the line to say nothing this turn, rather than leaving it an empty answer.
   */
  #ending(own: readonly OwnToolCall[], lineTools: LineToolCall[]): void {
    if (this.#said.trim() === "" && own.some((each) => each.tool === "ask_person")) {
      this.#fixedWords(CHECKING_LINE);
    }
    const ending = own.find((each) => each.tool === "end_call");
    if (ending?.tool === "end_call") {
      if (this.#said.trim() === "") {
        this.#fixedWords(ending.goodbye ?? GOODBYE_LINE);
      }
      if (!lineTools.some((each) => each.name === lineToolName("hangup", this.#input.offered))) {
        lineTools.push(this.#lineCall("hangup", "{}"));
      }
    }
    if (this.#said.trim() === "" && lineTools.length === 0) {
      lineTools.push(this.#lineCall("skip_turn", "{}"));
    }
  }

  /** Fixed words said in your Sylo's voice as a line of the call: a lead, the line that it will check, or a goodbye (the model's own or ours). */
  #fixedWords(text: string): void {
    this.#markFirstWord();
    const lead = this.#said === "" ? "" : " ";
    this.#said += `${lead}${text}`;
    this.#sink.text(`${lead}${text}`);
    this.#tell({ kind: "said", text, final: true });
  }

  #readTool(call: ToolCall, lineTools: LineToolCall[], own: OwnToolCall[]): void {
    const owner = toolOwner(call.name);
    if (owner === "own") {
      const read = readOwnToolCall(call.name, JSON.stringify(call.arguments));
      if (read.ok) {
        own.push(read.call);
      }
      return;
    }
    if (owner !== "line") {
      return;
    }
    const tool = call.name as LineTool;
    if (tool === "send_dtmf") {
      const digits = call.arguments.digits;
      if (validDigits(digits)) {
        lineTools.push(this.#lineCall("send_dtmf", JSON.stringify({ digits })));
        this.#tell({ kind: "press", digits });
      }
      return;
    }
    lineTools.push(this.#lineCall(tool, "{}"));
  }

  #lineCall(tool: LineTool, args: string): LineToolCall {
    return { id: `call_${tool}_${crypto.randomUUID().slice(0, 8)}`, name: lineToolName(tool, this.#input.offered), arguments: args };
  }
}

function toolCalls(message: AssistantMessage | undefined): ToolCall[] {
  return (message?.content ?? []).flatMap((part) => (part.type === "toolCall" ? [part] : []));
}
