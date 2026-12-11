// The feed's reader: one bounded loop of the model with four tools, for one plan item. It sees the plan item and what its tools return and
// never the person's memory. The tools are plain functions the host hands in, not `sylo` commands, so what a page says can reach nothing but
// the one post it appears in: `feed_write` and `feed_skip` end the loop, and what `feed_write` gives is checked by the caller before it is kept.
import type { JsonObject, Message, ToolCall, ToolResultMessage } from "./model/contract.ts";
import type { ToolModel } from "./turn-host.ts";

/** A tool the model may call: its declaration, as a plain JSON Schema. */
export interface ReaderTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
}

/** What the host runs for the model's calls. Each answers the text the model reads, or throws `ReaderToolError` with the words it reads. */
export interface ReaderTools {
  search(query: string, signal: AbortSignal): Promise<string>;
  read(url: string, signal: AbortSignal): Promise<string>;
  /** Checks the arguments of `feed_write`; answers the draft, or the words that tell the model what to fix. */
  write(args: JsonObject): { readonly ok: true; readonly draft: unknown } | { readonly ok: false; readonly problem: string };
}

/** A tool call that failed in a way the model can read and may act on, such as a limit reached or a page that would not open. */
export class ReaderToolError extends Error {}

export interface ReaderLimits {
  readonly steps: number;
  readonly searches: number;
  readonly reads: number;
}

/** What the loop may spend: asked before each step, and told what each step cost. */
export interface ReaderBudget {
  readonly mayStep: () => boolean;
  readonly charge: (costUsd: number) => void;
}

export interface ReaderInput {
  readonly model: ToolModel;
  readonly system: string;
  readonly user: string;
  readonly declarations: readonly ReaderTool[];
  readonly tools: ReaderTools;
  readonly limits: ReaderLimits;
  readonly budget: ReaderBudget;
  readonly signal: AbortSignal;
  readonly now: () => number;
}

/**
 * How a loop ended, content-free: `wrote` (a draft is waiting to be checked), `skipped` (the model found nothing worth a post), `ended` (it
 * answered without either), `stepped_out` (the steps ran out), `spent` (the budget would not allow another step), `failed` (a call failed).
 */
export type ReaderEnd = "wrote" | "skipped" | "ended" | "stepped_out" | "spent" | "failed";

export interface ReaderResult {
  readonly end: ReaderEnd;
  readonly draft?: unknown;
  readonly skip?: string;
  readonly steps: number;
  readonly searches: number;
  readonly reads: number;
  /** Calls of the model that failed, and tool calls refused for a limit or an argument. */
  readonly failedCalls: number;
  readonly refusedTools: number;
}

const MAX_CALLS_PER_STEP = 3;
const MAX_TOKENS = 1200;
const SKIP_REASONS = ["stale", "thin", "duplicate"] as const;

/**
 * The work's answer, or that the signal aborted it (the person came back, or the keys dropped): such an end is not a failure and must not unwind
 * the posts already written. Any other failure is thrown.
 */
async function unlessAborted<T>(
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<{ readonly aborted: true } | { readonly aborted: false; readonly value: T }> {
  try {
    return { aborted: false, value: await work() };
  } catch (error) {
    if (signal.aborted) {
      return { aborted: true };
    }
    throw error;
  }
}

export async function runReader(input: ReaderInput): Promise<ReaderResult> {
  const { model, limits, budget, signal } = input;
  const messages: Message[] = [
    {
      role: "system",
      content: input.system,
      toolsAdded: input.declarations.map(({ name, description, parameters }) => ({ name, description, parameters })),
      timestamp: input.now(),
    },
    { role: "user", content: input.user, timestamp: input.now() },
  ];
  const counts: Counts = { steps: 0, searches: 0, reads: 0, failedCalls: 0, refusedTools: 0 };
  const done = (end: ReaderEnd, rest: { draft?: unknown; skip?: string } = {}): ReaderResult => ({ end, ...rest, ...counts });
  while (counts.steps < limits.steps) {
    if (signal.aborted || !budget.mayStep()) {
      return done("spent");
    }
    counts.steps += 1;
    const called = await unlessAborted(signal, () => model(messages, { maxTokens: MAX_TOKENS, signal }));
    if (called.aborted) {
      return done("spent");
    }
    const reply = called.value;
    budget.charge(reply.usage.cost.total);
    if (reply.stopReason !== "stop" && reply.stopReason !== "toolUse") {
      counts.failedCalls += 1;
      return done("failed");
    }
    messages.push(reply);
    const calls = reply.content.filter((part): part is ToolCall => part.type === "toolCall");
    if (calls.length === 0) {
      return done("ended");
    }
    const ran = await unlessAborted(signal, () => runCalls(calls, input, counts, messages));
    if (ran.aborted) {
      return done("spent");
    }
    if (ran.value !== undefined) {
      return done(ran.value.end, ran.value);
    }
  }
  return done("stepped_out");
}

interface Counts {
  steps: number;
  searches: number;
  reads: number;
  failedCalls: number;
  refusedTools: number;
}

type Ended = { readonly end: ReaderEnd; readonly draft?: unknown; readonly skip?: string };

/**
 * One reply's calls, the first few answered in order; a call that ends the loop stops the rest. Every call gets an answer, so the transcript
 * stays well formed. The searches and page reads of one reply go out together: they change nothing and wait on the network, so a reply that
 * asks for two searches costs the slower one, not both. They are counted before they go, so the limits hold.
 */
async function runCalls(calls: readonly ToolCall[], input: ReaderInput, counts: Counts, messages: Message[]): Promise<Ended | undefined> {
  // Only the looking calls before the first one that could end the loop go out together: nothing after a write or a skip is ever run.
  const going: (Promise<Outcome> | undefined)[] = [];
  for (const call of calls.slice(0, MAX_CALLS_PER_STEP)) {
    if (!isLooking(call)) {
      break;
    }
    const outcome = runCall(call, input, counts);
    // An abort rejects it; the loop below meets that at its own await, so the others still in the air must not be unhandled.
    outcome.catch(() => undefined);
    going.push(outcome);
  }
  // Whatever the loop ends on, the calls still in the air are waited for: their cost is booked before the run's last write.
  try {
    for (const [index, call] of calls.entries()) {
      if (index >= MAX_CALLS_PER_STEP) {
        messages.push(result(call, "error limit_reached: A reply runs at most three tool calls; call the rest next.", true, input.now()));
        continue;
      }
      const outcome = await (going[index] ?? runCall(call, input, counts));
      if (outcome.error) {
        counts.refusedTools += 1;
      }
      messages.push(result(call, outcome.text, outcome.error, input.now()));
      if (outcome.ended !== undefined) {
        return outcome.ended;
      }
    }
    return undefined;
  } finally {
    await Promise.allSettled(going);
  }
}

const isLooking = (call: ToolCall): boolean => call.name === "web_search" || call.name === "web_read";

interface Outcome {
  readonly text: string;
  readonly error: boolean;
  readonly ended?: Ended;
}

const refusal = (text: string): Outcome => ({ text, error: true });

async function runCall(call: ToolCall, input: ReaderInput, counts: Counts): Promise<Outcome> {
  const argument = (key: string): string | undefined => (typeof call.arguments[key] === "string" ? call.arguments[key] : undefined);
  try {
    switch (call.name) {
      case "web_search":
        return await search(argument("query"), input, counts);
      case "web_read":
        return await read(argument("url"), input, counts);
      case "feed_write": {
        const checked = input.tools.write(call.arguments);
        return checked.ok
          ? { text: "ok", error: false, ended: { end: "wrote", draft: checked.draft } }
          : refusal(`error invalid_flag_value: ${checked.problem}`);
      }
      case "feed_skip": {
        const reason = SKIP_REASONS.find((each) => each === argument("reason"));
        return reason === undefined
          ? refusal("error invalid_flag_value: feed_skip takes a reason: stale, thin or duplicate.")
          : { text: "ok", error: false, ended: { end: "skipped", skip: reason } };
      }
      default:
        return refusal(`error unknown_command: There is no tool ${call.name.slice(0, 40)}.`);
    }
  } catch (error) {
    if (input.signal.aborted) {
      throw error;
    }
    return refusal(error instanceof ReaderToolError ? error.message : "error unavailable: That didn't work. Try something else, or skip this post.");
  }
}

async function search(query: string | undefined, input: ReaderInput, counts: Counts): Promise<Outcome> {
  if (query === undefined || query.trim() === "") {
    return refusal("error invalid_flag_value: web_search takes a query.");
  }
  if (counts.searches >= input.limits.searches) {
    return refusal("error limit_reached: No more searches for this post; write it with what you have, or skip it.");
  }
  counts.searches += 1;
  return { text: await input.tools.search(query, input.signal), error: false };
}

async function read(url: string | undefined, input: ReaderInput, counts: Counts): Promise<Outcome> {
  if (url === undefined) {
    return refusal("error invalid_flag_value: web_read takes a url.");
  }
  if (counts.reads >= input.limits.reads) {
    return refusal("error limit_reached: No more pages to read for this post; write it with what you have, or skip it.");
  }
  counts.reads += 1;
  return { text: await input.tools.read(url, input.signal), error: false };
}

function result(call: ToolCall, text: string, isError: boolean, timestamp: number): ToolResultMessage {
  return { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text }], isError, timestamp };
}
