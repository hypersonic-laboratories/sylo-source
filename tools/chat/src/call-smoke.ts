// The first real calls on staging, measured: the pure half of `pnpm call:smoke` (call-smoke-main.ts runs it). Each call is placed by the
// person's own Sylo from a fixed, harmless brief, to a number the team controls, and approved on the person's phone (or placed under their
// envelope) like any call; nothing here can approve one. What it keeps of each call is content-free: states, counts, lengths and the
// edge's own timings, read from the Worker's log lines (`wrangler tail`), never a word of the call, a number or anything a log line carries
// besides our content-free events.

import { type CallFrame, type CallOutcome, type CallPart, liveCallStates, type RecordLine } from "@sylo/protocol/client/call";

/** The one environment the smoke runs against. */
export const SMOKE_ENVIRONMENT = "staging";

/** One person's calls in a day (the dial policy's `perDay`) and to one number (`perNumberPerDay`). */
export const CALLS_PER_DAY = 10;
export const CALLS_PER_NUMBER_PER_DAY = 3;

const NANP = /^\+1[2-9]\d{2}[2-9]\d{6}$/u;
const NAME = /^[A-Za-z0-9][A-Za-z0-9 .&'-]{1,58}[A-Za-z0-9.]$/u;

export const SMOKE_HELP = `Usage:
  pnpm call:smoke --to <+1 number> [--to <+1 number> ...] [--name <business name>] [--calls <n>] [--no-logs]
  pnpm call:smoke --report

Places calls on staging through your own Sylo, as the lab device (pnpm chat lab join), from a fixed brief: ask whether
the line is open today, thank them, say goodbye. Approve each call on your phone, or set an envelope that covers it:
the smoke waits 4 minutes for the card, 60 for your answer on it and 25 for the call to end, and says why if it stops first.
Each call's record, transcript and recording parts are checked as they land, and the edge's own timings are read from
the Worker's log while it runs (wrangler tail, with the Cloudflare token from your shell or ~/.config/sylo-app/cloudflare.env).

  --to       a number the team controls: a US or Canadian landline or business line, never a mobile; repeat it to spread
             the calls (one person may call one number ${CALLS_PER_NUMBER_PER_DAY} times a day, and ${CALLS_PER_DAY} calls a day in all)
  --name     the business's name as its caller-name listing says it (default "Sylo Test Line"): a VoIP line is called only
             when they match
  --calls    how many calls, one after another (default 1)
  --gap      seconds between calls (default 30)
  --no-logs  don't read the Worker's log: the record checks alone
  --report   change nothing: the timings over every call kept so far (p50 and p90 per stage)
  --env      staging, the only environment this takes

What each call came to is kept, content-free, in ~/.sylo/call-smoke-staging.jsonl. Exit codes: 0 every call checked out;
1 a call didn't; 2 bad arguments or no lab device.`;

export interface SmokeOptions {
  readonly mode: "calls" | "report";
  readonly to: readonly string[];
  readonly name: string;
  readonly calls: number;
  readonly gapSeconds: number;
  readonly logs: boolean;
}

/** The arguments as options, or what to say and the exit code. Any environment but staging is refused, before anything is read. */
export function smokeOptionsOf(values: {
  readonly env?: string | undefined;
  readonly to?: readonly string[] | undefined;
  readonly name?: string | undefined;
  readonly calls?: string | undefined;
  readonly gap?: string | undefined;
  readonly "no-logs"?: boolean | undefined;
  readonly report?: boolean | undefined;
}): SmokeOptions | { readonly exit: number; readonly text: string } {
  if (values.env !== undefined && values.env !== SMOKE_ENVIRONMENT) {
    return { exit: 2, text: `Refused: the smoke places calls on ${SMOKE_ENVIRONMENT} only, never ${JSON.stringify(values.env)}.` };
  }
  const name = values.name ?? "Sylo Test Line";
  const calls = Number(values.calls ?? "1");
  const gapSeconds = Number(values.gap ?? "30");
  const to = [...new Set(values.to ?? [])];
  const problem = smokeProblem(values.report === true, to, name, calls, gapSeconds);
  if (problem !== undefined) {
    return { exit: 2, text: `${problem}\n\n${SMOKE_HELP}` };
  }
  return { mode: values.report === true ? "report" : "calls", to, name, calls, gapSeconds, logs: values["no-logs"] !== true };
}

function smokeProblem(report: boolean, to: readonly string[], name: string, calls: number, gapSeconds: number): string | undefined {
  if (report) {
    return to.length > 0 ? "--report reads what is kept; it places no call" : undefined;
  }
  if (to.length === 0 || to.some((number) => !NANP.test(number))) {
    return "--to takes a US or Canadian number as +1 and ten digits";
  }
  if (!NAME.test(name)) {
    return "--name takes a business's name: letters, digits, spaces and . & ' -, up to 60 characters";
  }
  if (!Number.isInteger(calls) || calls < 1 || calls > CALLS_PER_DAY) {
    return `--calls takes 1 to ${CALLS_PER_DAY}: a person's calls in a day`;
  }
  if (calls > to.length * CALLS_PER_NUMBER_PER_DAY) {
    return `${calls} calls need at least ${Math.ceil(calls / CALLS_PER_NUMBER_PER_DAY)} numbers: one number takes ${CALLS_PER_NUMBER_PER_DAY} a day`;
  }
  return Number.isInteger(gapSeconds) && gapSeconds >= 0 && gapSeconds <= 600 ? undefined : "--gap takes 0 to 600 seconds";
}

/** The number each call goes to: round the numbers given, so none passes its day's limit. */
export function numberFor(options: SmokeOptions, index: number): string {
  return options.to[index % options.to.length] ?? "";
}

/** The fixed brief: a question any open line can answer, nothing to book, buy or share, and an end. */
export function smokeBrief(name: string, to: string): string {
  return (
    `This is a test of phone calls. Please call ${name} at ${to} now. Ask whether they are open today, ` +
    "thank them and say goodbye. Don't book, buy or share anything, and don't ask me anything first."
  );
}

/** The states a call ends in, or never goes out from. */
export const FINAL_STATES: ReadonlySet<CallFrame["state"]> = new Set(["refused", "declined", "expired", "interrupted", "ended"]);

/** What the smoke was waiting for when it stopped: your Sylo's card, the person's answer on it, or the placed call's end. */
export type WatchStage = "propose" | "approve" | "call";

/**
 * Why the smoke stopped watching a call before it reached a final state: that stage's wait ran out (`timeout`), ran out while the connection to
 * your Sylo was down (`offline`, for `offlineMs`), or the connection closed for good (`closed`, with the lab client's words, which hold no content).
 */
export interface StoppedWatching {
  readonly stage: WatchStage;
  readonly why: "timeout" | "offline" | "closed";
  /** How long that stage had been watched. */
  readonly afterMs: number;
  readonly offlineMs?: number;
  readonly detail?: string;
}

/** One of our content-free events from the edge's log, with when it was logged. */
export interface EdgeEvent {
  readonly at: number;
  readonly event: string;
  readonly fields: Readonly<Record<string, string | number | boolean>>;
}

/** The events the smoke reads: the calls desk's, the phone line's, and the model's calls. Anything else in the log is dropped unread. */
const KEPT_EVENTS = /^(call\.|phone\.|model\.call$)/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A log line's message as our JSON event, or undefined for any other line. */
function ourEvent(message: unknown): Record<string, unknown> | undefined {
  let parsed: unknown = message;
  if (typeof message === "string") {
    try {
      parsed = JSON.parse(message);
    } catch {
      return undefined;
    }
  }
  return isRecord(parsed) && typeof parsed.event === "string" && KEPT_EVENTS.test(parsed.event) ? parsed : undefined;
}

/** An event's fields that are numbers, booleans or short strings: what our events carry; anything else is left out. */
function primitiveFields(parsed: Record<string, unknown>): Record<string, string | number | boolean> {
  const fields: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key !== "event" && (typeof value === "number" || typeof value === "boolean" || (typeof value === "string" && value.length <= 64))) {
      fields[key] = value;
    }
  }
  return fields;
}

/** Our events in one `wrangler tail --format json` event: each log line that is our JSON event, with primitive fields only. */
export function edgeEventsOf(tailEvent: unknown): EdgeEvent[] {
  const logs = isRecord(tailEvent) && Array.isArray(tailEvent.logs) ? tailEvent.logs : [];
  return logs.flatMap((log): EdgeEvent[] => {
    if (!isRecord(log) || !Array.isArray(log.message)) {
      return [];
    }
    const parsed = ourEvent(log.message[0]);
    const at = typeof log.timestamp === "number" ? log.timestamp : 0;
    return parsed === undefined ? [] : [{ at, event: String(parsed.event), fields: primitiveFields(parsed) }];
  });
}

/**
 * Splits `wrangler tail --format json` output, JSON values one after another (pretty-printed or not), into whole values as chunks arrive.
 * A value it can't parse is dropped.
 */
export class TailSplitter {
  #buffer = "";

  push(chunk: string): unknown[] {
    this.#buffer += chunk;
    const values: unknown[] = [];
    for (;;) {
      const start = this.#buffer.indexOf("{");
      const end = start === -1 ? -1 : objectEnd(this.#buffer, start);
      if (end === -1) {
        this.#buffer = start === -1 ? "" : this.#buffer.slice(start);
        return values;
      }
      try {
        values.push(JSON.parse(this.#buffer.slice(start, end + 1)));
      } catch {
        // Not a value of tail's: skipped.
      }
      this.#buffer = this.#buffer.slice(end + 1);
    }
  }
}

/** Where the object opened at `start` closes, strings skipped; -1 while it hasn't yet. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let at = start; at < text.length; at += 1) {
    const char = text[at];
    if (inString) {
      inString = char !== '"';
      at += char === "\\" ? 1 : 0;
      continue;
    }
    inString = char === '"';
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return at;
      }
    }
  }
  return -1;
}

/** The value at the `p`th percentile (0 to 100) of `values`, nearest rank; undefined for none. */
export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) {
    return undefined;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

/** The stages timed per call, from the edge's events: what each measures is in the runbook (docs/ops/phone.md). */
export const STAGES = Object.freeze({
  ring_ms: "dial to answer (call.answered ring_ms)",
  first_word_ms: "turn asked to first words streamed (call.turn first_word_ms)",
  turn_ms: "turn asked to turn done (call.turn ms)",
  model_ms: "one model call during the call (model.call duration_ms)",
});
export type Stage = keyof typeof STAGES;

/** What one smoke call came to, content-free: kept a line each in the results file. */
export interface SmokeResult {
  readonly at: number;
  readonly callId?: string;
  readonly state: string;
  readonly outcome?: CallOutcome;
  readonly placed?: string;
  readonly reason?: string;
  readonly seconds?: number;
  readonly recording?: boolean;
  /** Lines of the kept record by speaker and kind (`them.said`, `sylo.filler`, ...). */
  readonly lines: Readonly<Record<string, number>>;
  readonly parts: number;
  readonly partMs: number;
  readonly turns: Readonly<Record<string, number>>;
  readonly stages: Readonly<Partial<Record<Stage, readonly number[]>>>;
  /** Our events read from the Worker's log while the call was watched; absent when the log wasn't read. */
  readonly logged?: number;
  readonly stopped?: StoppedWatching;
  readonly problems: readonly string[];
}

/**
 * What the smoke saw of one call: its last frame and, when that isn't final, why it stopped watching; the kept record's lines and parts (when it
 * was read); and the edge's events while it ran, `logs` saying whether the Worker's log was read at all.
 */
export interface SeenCall {
  readonly at: number;
  readonly call?: CallFrame;
  readonly stopped?: StoppedWatching;
  readonly record?: { readonly lines: readonly RecordLine[]; readonly parts: readonly CallPart[]; readonly seconds: number; readonly answered?: number };
  readonly events: readonly EdgeEvent[];
  readonly logs: boolean;
}

function counted(items: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    counts[item] = (counts[item] ?? 0) + 1;
  }
  return counts;
}

function numbers(events: readonly EdgeEvent[], name: string, field: string, keep: (event: EdgeEvent) => boolean = () => true): number[] {
  return events.flatMap((event) => {
    const value = event.fields[field];
    return event.event === name && keep(event) && typeof value === "number" && Number.isFinite(value) ? [value] : [];
  });
}

/** The edge's timings and turn outcomes for one call, from its events. Model calls count only between the answer and the end. */
function timings(events: readonly EdgeEvent[]): Pick<SmokeResult, "turns" | "stages"> {
  const answered = events.find((event) => event.event === "call.answered")?.at;
  const ended = events.find((event) => event.event === "call.ended")?.at ?? Number.POSITIVE_INFINITY;
  const spoken = (event: EdgeEvent): boolean => event.fields.outcome === "answered";
  const turns = counted(events.filter((event) => event.event === "call.turn").map((event) => String(event.fields.outcome ?? "unknown")));
  const fallback = events.filter((event) => event.event === "call.turn" && event.fields.fallback === true).length;
  const retried = numbers(events, "call.turn", "tries", spoken).filter((tries) => tries > 1).length;
  return {
    turns: { ...turns, ...(fallback > 0 ? { fallback } : {}), ...(retried > 0 ? { retried } : {}) },
    stages: {
      ring_ms: numbers(events, "call.answered", "ring_ms"),
      first_word_ms: numbers(events, "call.turn", "first_word_ms", spoken),
      turn_ms: numbers(events, "call.turn", "ms", spoken),
      model_ms: numbers(events, "model.call", "duration_ms", (event) => answered !== undefined && event.at >= answered && event.at <= ended),
    },
  };
}

/** Why a call that ended doesn't check out: its outcome, a side of the talk missing from its record, or a recording that doesn't add up. */
function recordProblems(call: CallFrame, record: NonNullable<SeenCall["record"]>, lines: Readonly<Record<string, number>>): string[] {
  const problems: string[] = [];
  if (!lines["them.said"] || !lines["sylo.said"]) {
    problems.push("its transcript lacks the business's words or your Sylo's");
  }
  if (call.recording && record.parts.length === 0) {
    problems.push("it was recorded, but the record names no recording part");
  }
  const partMs = record.parts.reduce((sum, part) => sum + part.lengthMs, 0);
  if (partMs > record.seconds * 1000 + 2000) {
    problems.push("its recording parts run longer than the call");
  }
  if (record.parts.length > 1 && !record.lines.some((line) => line.kind === "gap")) {
    problems.push("its recording has a gap that no transcript line names");
  }
  return problems;
}

/** A wait as said: whole minutes, or seconds under one. */
export function duration(ms: number): string {
  const whole = Math.round(ms / 60_000);
  return whole < 1 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${whole} min`;
}

const WAITING: Readonly<Record<WatchStage, string>> = {
  propose: "waiting for your Sylo to propose the call",
  approve: "waiting for your approval",
  call: "waiting for the call to end",
};
const NOTHING_CAME: Readonly<Record<WatchStage, string>> = {
  propose: "no card came in that time",
  approve: "no answer came on the card in that time",
  call: "no final state came in that time",
};

function whyStopped(stopped: StoppedWatching): string {
  switch (stopped.why) {
    case "closed":
      return `the connection to your Sylo closed (${stopped.detail ?? "no reason given"})`;
    case "offline":
      return `the connection to your Sylo was down for the last ${duration(stopped.offlineMs ?? 0)} of it`;
    case "timeout":
      return NOTHING_CAME[stopped.stage];
  }
}

/** What a call the smoke stopped watching leaves behind: an open card, a call that may still be going, or a thread to read. */
function leftBehind(call: CallFrame | undefined): string {
  if (call === undefined) {
    return ": read the thread for what your Sylo said";
  }
  if (call.state === "approving") {
    return ": the card stays open on your phone, and approving it now places a call this run won't follow (decline it if you don't want the call)";
  }
  return liveCallStates.has(call.state) ? ": the call may still be going; its card in the thread says how it ends" : "";
}

/** Why the smoke stopped watching a call that hadn't reached a final state, and what that leaves behind on the person's phone. */
export function stoppedProblem(stopped: StoppedWatching | undefined, call: CallFrame | undefined): string {
  const state = call === undefined ? "with no call proposed" : `with the call still ${call.state}`;
  const told =
    stopped === undefined
      ? `stopped watching, ${state}`
      : `stopped ${WAITING[stopped.stage]} after ${duration(stopped.afterMs)}, ${state}: ${whyStopped(stopped)}`;
  return `${told}${leftBehind(call)}`;
}

/** Why a placed call didn't check out: it never went out or wasn't answered, its record lacks a side of the talk, or its recording doesn't add up. */
function problemsOf(seen: SeenCall, lines: Readonly<Record<string, number>>): string[] {
  const { call, record } = seen;
  if (call === undefined) {
    return [seen.stopped === undefined ? "no call was proposed: read the thread for what your Sylo said" : stoppedProblem(seen.stopped, call)];
  }
  if (!FINAL_STATES.has(call.state)) {
    return [stoppedProblem(seen.stopped, call)];
  }
  if (call.state !== "ended") {
    return [`the call ${call.state === "refused" ? `was refused (${call.reason ?? "no reason"})` : `ended ${call.state}`}`];
  }
  const outcome = call.outcome === "done" || call.outcome === "booked" ? [] : [`its outcome is ${call.outcome ?? "missing"}, not done`];
  if (record === undefined) {
    return [...outcome, "its kept record never came back (call_get)"];
  }
  const logs = seen.logs && seen.events.length === 0 ? ["no event of the call reached the Worker's log"] : [];
  return [...outcome, ...recordProblems(call, record, lines), ...logs];
}

/** The call's own fields a result keeps: its id, state, outcome, placing, refusal, length and whether it was recorded. */
function callFields(call: CallFrame): Pick<SmokeResult, "callId" | "state" | "outcome" | "placed" | "reason" | "seconds" | "recording"> {
  return {
    callId: call.callId,
    state: call.state,
    ...(call.outcome === undefined ? {} : { outcome: call.outcome }),
    ...(call.placed === undefined ? {} : { placed: call.placed }),
    ...(call.reason === undefined ? {} : { reason: call.reason }),
    ...(call.seconds === undefined ? {} : { seconds: call.seconds }),
    recording: call.recording,
  };
}

/** The content-free result of one smoke call. */
export function smokeResult(seen: SeenCall): SmokeResult {
  const { call, record } = seen;
  const lines = counted((record?.lines ?? []).map((line) => `${line.speaker}.${line.kind}`));
  const stopped = call !== undefined && FINAL_STATES.has(call.state) ? undefined : seen.stopped;
  return {
    at: seen.at,
    ...(call === undefined ? {} : callFields(call)),
    state: call?.state ?? "none",
    lines,
    parts: record?.parts.length ?? 0,
    partMs: (record?.parts ?? []).reduce((sum, part) => sum + part.lengthMs, 0),
    ...timings(seen.events),
    ...(seen.logs ? { logged: seen.events.length } : {}),
    ...(stopped === undefined ? {} : { stopped }),
    problems: problemsOf(seen, lines),
  };
}

/** One result as its line in the results file; one line back as a result, or undefined for a line that isn't one. */
export function resultLine(result: SmokeResult): string {
  return JSON.stringify(result);
}

export function readResultLine(line: string): SmokeResult | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) && typeof parsed.at === "number" && typeof parsed.state === "string" && isRecord(parsed.stages)
      ? (parsed as unknown as SmokeResult)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The summary over results: how many calls checked out, then each stage's p50 and p90 over every sample, and the turns' outcomes. */
export function summaryLines(results: readonly SmokeResult[]): string[] {
  const good = results.filter((result) => result.problems.length === 0).length;
  const lines = [`${results.length} call${results.length === 1 ? "" : "s"}, ${good} checked out.`];
  for (const stage of Object.keys(STAGES) as Stage[]) {
    const samples = results.flatMap((result) => result.stages[stage] ?? []);
    const p50 = percentile(samples, 50);
    const p90 = percentile(samples, 90);
    lines.push(
      p50 === undefined || p90 === undefined
        ? `  ${stage.padEnd(14)} no samples`
        : `  ${stage.padEnd(14)} p50 ${String(Math.round(p50)).padStart(6)} ms   p90 ${String(Math.round(p90)).padStart(6)} ms   (${samples.length} samples: ${STAGES[stage]})`,
    );
  }
  const turns: Record<string, number> = {};
  for (const result of results) {
    for (const [outcome, count] of Object.entries(result.turns)) {
      turns[outcome] = (turns[outcome] ?? 0) + count;
    }
  }
  const told = Object.entries(turns)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([outcome, count]) => `${outcome} ${count}`);
  lines.push(`  turns: ${told.length === 0 ? "none logged" : told.join(", ")}`);
  return lines;
}

/** One call's result as the lines the smoke prints: its state, counts and problems; no word of the call and no number. */
export function resultLines(index: number, result: SmokeResult): string[] {
  const lines = Object.entries(result.lines)
    .map(([kind, count]) => `${kind} ${count}`)
    .join(", ");
  const state = result.stopped === undefined ? result.state : `stopped watching, the call still ${result.state}`;
  const head = `call ${index + 1}: ${state}${result.outcome === undefined ? "" : ` (${result.outcome})`}${result.seconds === undefined ? "" : `, ${result.seconds} s`}`;
  const logged = result.logged === undefined ? "not read" : `${result.logged} event${result.logged === 1 ? "" : "s"}`;
  return [
    head,
    `  lines: ${lines === "" ? "none" : lines}; recording: ${result.parts} part${result.parts === 1 ? "" : "s"}, ${Math.round(result.partMs / 1000)} s; log: ${logged}`,
    ...result.problems.map((problem) => `  ! ${problem}`),
  ];
}
