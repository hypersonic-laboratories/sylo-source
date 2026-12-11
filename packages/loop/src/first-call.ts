// A turn's first model call, asked while the intake call is still out and used only when the request it made is byte for byte the one the turn would send after the plan.
// The recorded events have one reader: the run that `take`s them, once. Any other end aborts the call and drops them, so a word, a command or a send of a call nobody took
// can never reach the person.
import type { AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { StreamFn } from "./agent-run.ts";

/** What a model call is given: the stream function's three arguments. */
export interface FirstRequest {
  readonly model: Parameters<StreamFn>[0];
  readonly context: Parameters<StreamFn>[1];
  readonly options: NonNullable<Parameters<StreamFn>[2]>;
}

/** The parts of a request a key tells apart, so a mismatch names the one that moved. */
export type RequestPart = "system" | "messages" | "tools" | "options";

type RequestKey = Readonly<Record<RequestPart | "model", string>>;

/** The keys a request's digest leaves out: when a message was made, and what is only this call's wiring. */
const UNKEYED = new Set(["timestamp", "signal", "apiKey"]);

const digest = (value: unknown): string => JSON.stringify(value, (key, each: unknown) => (UNKEYED.has(key) ? undefined : each)) ?? "";

/** A stable digest of a request, by part. Functions and the abort signal are no part of it: they are the call's wiring, never its bytes. */
export function keyOf(model: FirstRequest["model"], context: FirstRequest["context"], options: FirstRequest["options"] | undefined): RequestKey {
  const { messages, tools, systemPrompt, ...rest } = context as { messages?: unknown; tools?: unknown; systemPrompt?: unknown };
  return {
    model: model.id,
    system: digest({ systemPrompt, rest }),
    messages: digest(messages),
    tools: digest(tools),
    options: digest(options ?? {}),
  };
}

/** The first part of two keys that differ, or undefined when they are equal. */
function differing(a: RequestKey, b: RequestKey): RequestPart | "model" | undefined {
  return (["model", "system", "messages", "tools", "options"] as const).find((part) => a[part] !== b[part]);
}

/** How a speculated call ended, for the host's log: content-free. */
export interface SpeculateReport {
  readonly outcome: "adopted" | "mismatch" | "not_chat" | "handed" | "stopped" | "failed";
  /** ms from the call's start to its adoption or discard. */
  readonly ms: number;
  /** The tokens a call nobody used cost: zero when adopted. */
  readonly wastedInput: number;
  readonly wastedOutput: number;
  /** What a call nobody used cost in USD: zero when adopted. */
  readonly wastedCostUsd: number;
  /** For a mismatch, the part of the request that differed. */
  readonly differed?: RequestPart | "model" | "unbuilt";
}

export type DiscardWhy = Exclude<SpeculateReport["outcome"], "adopted" | "mismatch">;

/** How long a discarded call is waited on for the tokens it used before it is booked as none. */
const SETTLE_MS = 4000;

export class FirstCall {
  readonly #streamFn: StreamFn;
  readonly #report: (report: SpeculateReport) => void;
  readonly #now: () => number;
  readonly #controller = new AbortController();
  readonly #startedAt: number;
  #key: RequestKey | undefined = undefined;
  #events: AssistantMessageEvent[] | undefined = [];
  #sink: AssistantMessageEventStream | undefined = undefined;
  #sawEnd: boolean = false;
  #broken: unknown = undefined;
  #broke: boolean = false;
  #settled: boolean = false;
  #usage = { input: 0, output: 0, costUsd: 0 };
  #pumped: Promise<void> = Promise.resolve();
  readonly #unlink: (() => void) | undefined;

  /** `signal` is the person's stop for this turn: it aborts the call. */
  constructor(streamFn: StreamFn, report: (report: SpeculateReport) => void, signal?: AbortSignal, now: () => number = Date.now) {
    this.#streamFn = streamFn;
    this.#report = report;
    this.#now = now;
    this.#startedAt = now();
    if (signal !== undefined) {
      const stop = (): void => this.discard("stopped");
      if (signal.aborted) {
        void Promise.resolve().then(stop);
      } else {
        signal.addEventListener("abort", stop, { once: true });
        this.#unlink = () => signal.removeEventListener("abort", stop);
      }
    }
  }

  /** Whether the call was aborted or taken: nothing more may be asked of it. */
  get closed(): boolean {
    return this.#settled || this.#controller.signal.aborted;
  }

  /** The signal the call runs under. */
  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  /** Makes the call. Nothing waits on it: its events are recorded for `take`. A call already discarded is never made. */
  start(request: FirstRequest): void {
    if (this.closed || this.#key !== undefined) {
      return;
    }
    this.#key = keyOf(request.model, request.context, request.options);
    this.#pumped = this.#pump(request).catch(() => undefined);
  }

  async #pump(request: FirstRequest): Promise<void> {
    try {
      const source = await this.#streamFn(request.model, request.context, { ...request.options, signal: this.#controller.signal });
      for await (const event of source) {
        this.#note(event);
        if (this.#sink !== undefined) {
          this.#sink.push(event);
        } else {
          this.#events?.push(event);
        }
      }
      if (!this.#sawEnd) {
        throw new Error("the call ended with no final event");
      }
    } catch (error) {
      // A failure the run has not taken yet is told to it when it does.
      if (!this.#sawEnd) {
        this.#broke = true;
        this.#broken = error;
        this.#sink?.push({ type: "error", reason: "error", error: failure(request.model, error) });
      }
    }
  }

  #note(event: AssistantMessageEvent): void {
    if (event.type !== "done" && event.type !== "error") {
      return;
    }
    const message: AssistantMessage = event.type === "done" ? event.message : event.error;
    this.#sawEnd = true;
    this.#usage = { input: message.usage.input, output: message.usage.output, costUsd: message.usage.cost.total };
  }

  /**
   * The run's first live call, with its request: the recorded events and then the live ones as one stream when the request is the one this call made and nothing has
   * taken or aborted it; in every other case the call is aborted and the caller makes its own.
   */
  take(model: FirstRequest["model"], context: FirstRequest["context"], options: FirstRequest["options"] | undefined): AssistantMessageEventStream | undefined {
    if (this.#settled || this.#sink !== undefined || this.#controller.signal.aborted) {
      return undefined;
    }
    const key = this.#key;
    const same = key === undefined ? undefined : differing(key, keyOf(model, context, options));
    if (key === undefined || same !== undefined) {
      this.#finish({ outcome: "mismatch", differed: same ?? "unbuilt" });
      return undefined;
    }
    const sink = createAssistantMessageEventStream();
    this.#sink = sink;
    this.#settled = true;
    this.#unlink?.();
    // The run's stop reaches the call it took: its own signal is the one the call now answers to.
    const signal = options?.signal;
    if (signal?.aborted === true) {
      this.#controller.abort();
    } else {
      signal?.addEventListener("abort", () => this.#controller.abort(), { once: true });
    }
    for (const event of this.#events ?? []) {
      sink.push(event);
    }
    this.#events = undefined;
    if (this.#broke) {
      sink.push({ type: "error", reason: "error", error: failure(model, this.#broken) });
    }
    this.#report({ outcome: "adopted", ms: this.#now() - this.#startedAt, wastedInput: 0, wastedOutput: 0, wastedCostUsd: 0 });
    return sink;
  }

  /** Aborts the call and drops what it recorded. After a `take`, or a discard, it does nothing. */
  discard(why: DiscardWhy): void {
    this.#finish({ outcome: why });
  }

  #finish(end: Pick<SpeculateReport, "outcome" | "differed">): void {
    if (this.#settled) {
      return;
    }
    this.#settled = true;
    this.#unlink?.();
    this.#events = undefined;
    const ms = this.#now() - this.#startedAt;
    this.#controller.abort();
    // The tokens a call used before its abort are on its last event: waited for off the turn's path, and booked as none if it never says.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SETTLE_MS);
    });
    void Promise.race([this.#pumped, late]).then(() => {
      clearTimeout(timer);
      this.#report({ ...end, ms, wastedInput: this.#usage.input, wastedOutput: this.#usage.output, wastedCostUsd: this.#usage.costUsd });
    });
  }
}

/** What stands for a call that threw after it was taken: an ended reply with no words, so the run takes it as any failed call. */
function failure(model: FirstRequest["model"], error: unknown): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error",
    errorMessage: error instanceof Error ? error.message : "the call failed",
    timestamp: Date.now(),
  };
}
