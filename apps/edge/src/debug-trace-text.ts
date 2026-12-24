// What a debug trace holds (client protocol, rule 649): one turn's or run's pi messages as its model was given and wrote them, the content-free
// reports of its commands, its errors and its timings, made into one JSON text to seal. Pure. Before anything is sealed: pictures and files
// become their kind and size, and text shaped like a one-time code, a card number or a bearer token is masked, on top of the rails that
// already keep credentials out of the model's context.
import { CONTACT_RESULT_LINE, unkeptLine } from "@sylo/loop/work-history";
import type { Message } from "./model/contract.ts";

/** The most characters any one text of a trace keeps; the rest is cut, saying how much. */
export const MAX_TRACE_TEXT = 16_000;
/** The most bytes a trace's JSON is before it is sealed; past it, messages are dropped from the middle, the first and the latest kept. */
export const MAX_TRACE_BYTES = 512 * 1024;

/** How one command the model called ended, as `CommandReport` says it: content-free. */
export interface TraceCommand {
  readonly action: string | undefined;
  readonly outcome: string;
  readonly code?: string;
  readonly card?: string;
  readonly durationMs: number;
  /** How many items of contacts `sylo people inbox` read: a count, never one of them. */
  readonly rows?: number;
}

/** A command's handler that threw: its action and the error's name. Its message may quote what it was handling, so none is kept. */
export interface TraceError {
  readonly action: string;
  readonly error: string;
}

/** What the host knows of the work when it ends, beside its messages: the loop's report, content-free. */
export interface TraceReport {
  readonly outcome: string;
  /** A run's finer outcome (`RunOutcome`: step_cap, cost_ceiling and the like), where `outcome` is how its devices heard it end. A code. */
  readonly runOutcome?: string | undefined;
  /** The limit a run's wrap-up call was made for (`WrapUpKind`), when it had one. A code. */
  readonly wrapUp?: string | undefined;
  readonly stopReason?: string | undefined;
  readonly notice?: string | undefined;
  readonly steps: number;
  readonly toolCalls: number;
  readonly durationMs: number;
  readonly usage: { readonly input: number; readonly output: number; readonly cacheRead: number; readonly costUsd: number };
}

export interface TraceInput {
  readonly kind: "turn" | "run";
  readonly id: string;
  readonly endedAt: number;
  readonly report: TraceReport;
  readonly messages: readonly Message[];
  readonly commands: readonly TraceCommand[];
  readonly errors: readonly TraceError[];
  /**
   * When the work first read a sensitive fact (rule 372) or Personal Info, in ms; `FROM_THE_START` for work whose brief may hold some; absent when it read
   * none. From the first result that ended then or after, a trace keeps no result, no reply and no call's arguments: the team's copy holds none of it.
   */
  readonly sensitiveAt?: number;
  /** Why only the work's command skeleton is kept, as a code: it touched a sensitive fact or may quote one, so no message and no text of any kind. */
  readonly skeleton?: SkeletonReason;
}

/** Why a turn or run keeps its command skeleton in place of its trace (rule 649): it read or wrote a sensitive fact, it may have been given words that quote one, or its text does. */
export type SkeletonReason = "sensitive_work" | "work_open" | "conversation_marked" | "quotes_sensitive_fact";

/** The `sensitiveAt` of work that was handed what another read: nothing it was given or said is kept. */
export const FROM_THE_START = 0;

/** What stands where words of a sensitive turn were. */
export const SENSITIVE_PLACEHOLDER = "[sensitive fact, not kept]";

const encoder = new TextEncoder();

// Each pattern is made per call: a global one keeps its place between uses, which module scope would share across objects.
// The words that name a one-time code, and what may come between the word and its digits (any text but a digit, a line break and `.` included).
// biome-ignore lint/security/noSecrets: a list of words.
const CODE_WORDS = "code|codes|otp|passcode|pin|verification|verify|2fa|one[- ]time|security code|sign[- ]in code|login code|confirmation|authenticator";
// A one-time code: 4 to 8 digits (a space, a dot or a dash allowed between them) within a few words after a word that names one, or before it
// ("123456 is your code").
const CODE_AFTER_WORD = (): RegExp => new RegExp(`\\b(${CODE_WORDS})\\b([^\\d]{0,40}?)(\\d(?:[ .-]{0,3}\\d){3,7})(?!\\d)`, "gi");
const CODE_BEFORE_WORD = (): RegExp => new RegExp(`(?<!\\d)(\\d(?:[ .-]{0,3}\\d){3,7})([^\\d]{0,40}?)\\b(${CODE_WORDS})\\b`, "gi");
// A run of 13 to 19 digits, spaces or dashes between them allowed: masked when it passes the Luhn check, as a card number would.
const DIGIT_RUN = (): RegExp => /\b\d(?:[ .-]?\d){12,18}\b/g;
// A password, secret or key typed or written out: `password: x`, `token=x`, `--password x`, `my password is x`. The value is replaced whole.
const SECRET_ASSIGNED = (): RegExp =>
  /\b(pass(?:word|wd|phrase|code)?|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|token|credential)s?(\s*[:=]\s*|\s+is\s+|\s+was\s+)(?!\[)("[^"\n]{1,200}"|'[^'\n]{1,200}'|[^\s"',;&]{3,200})/gi;
// A password written out after its word and a colon or "is", whatever it holds: the rest of the line goes (`Password: correct horse battery staple`).
const PASSWORD_LINE = (): RegExp => /(?<!-)\b(pass(?:word|wd|phrase)|pwd|pw)\b([^\n]{0,40}?(?::|\bis\b)\s*)(?!\[)[^\n]{1,200}/gi;
// An app password, whose groups of letters have no word of their own.
const APP_PASSWORD = (): RegExp => /\b(app(?:lication)?[- ](?:specific[- ])?password\b\s*)(?!\[)[^\n]{1,200}/gi;
// A card's security code (3 or 4 digits), and a code with letters and a digit written after "code:" or "pin:".
const CARD_CODE = (): RegExp => /\b(cvv2?|cvc2?|csc|security code)\b([^\d\n]{0,10})(\d{3,4})(?!\d)/gi;
const CODE_ASSIGNED = (): RegExp => /\b(code|otp|pin)\b(\s*[:=]\s*)(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{4,10}\b/gi;
// "Use 482913", "enter 482913": a number told to be typed in.
const USE_NUMBER = (): RegExp => /\b(use|enter|type|input)(\s+)(\d(?:[ .-]?\d){3,7})(?!\d)/gi;
// An authorization header whatever its scheme, and a login written as `name / password`.
const AUTH_HEADER = (): RegExp => /\b(authorization\s*[:=]\s*(?:[A-Za-z]+\s+)?)[^\s"',;]{8,}/gi;
const LOGIN_PAIR = (): RegExp => /\b((?:login|credentials?|creds)\s*[:=]\s*\S+\s*[/|]\s*)\S+/gi;
// A password in an address (`postgres://admin:pass@host`), a cookie header's values, an environment-style secret (`aws_secret_access_key=x`) and a
// private key's block.
const URL_PASSWORD = (): RegExp => /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+(@)/gi;
const COOKIE = (): RegExp => /\b((?:set-)?cookie\s*:\s*)[^\n]{1,400}/gi;
const ENV_SECRET = (): RegExp =>
  /((?<![A-Za-z0-9_])[A-Za-z0-9_]*?(?:secret|token|password)[A-Za-z0-9_]*\s*[=:]\s*)(?!\[)("[^"\n]{8,200}"|'[^'\n]{8,200}'|[^\s"',;&]{8,200})/gi;
const PRIVATE_KEY = (): RegExp => /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const SECRET_FLAG = (): RegExp => /(--(?:pass(?:word|phrase)?|secret|token|api-key|key|otp|code)(?:=|\s+))("[^"\n]{1,200}"|'[^'\n]{1,200}'|\S+)/gi;
// A query string's secret: `?token=x&code=y`.
const QUERY_SECRET = (): RegExp => /([?&](?:token|access_token|id_token|refresh_token|key|api_key|apikey|code|otp|password|sig|signature|secret)=)[^&\s"']+/gi;
// Tokens a key or session would show as: a bearer or basic header's value, an API key's usual prefixes, and a JWT's three base64url parts.
const BEARER = (): RegExp => /\b((?:bearer|basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const KEY_PREFIX = (): RegExp =>
  /\b(?:sk|pk|rk|ghp|gho|ghs|ghu|ghr|github_pat|glpat|xox[abprs]|AKIA|ASIA|AIza)[-_A-Za-z0-9]{16,}\b|\bya29\.[A-Za-z0-9._-]{16,}/g;
const JWT = (): RegExp => /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

const masked = (text: string): string => text.replace(/\d/g, "•");

/** `text` cut to `MAX_TRACE_TEXT` characters, then with what may be a one-time code, a card number, a password or a token masked. */
export function scrubText(text: string): string {
  // Cut first: a pattern runs over at most one text's length, never a megabyte a command printed.
  const cut = text.length <= MAX_TRACE_TEXT ? text : text.slice(0, MAX_TRACE_TEXT);
  const scrubbed = cut
    .replace(CODE_AFTER_WORD(), (_, word: string, between: string, code: string) => `${word}${between}${masked(code)}`)
    .replace(CODE_BEFORE_WORD(), (_, code: string, between: string, word: string) => `${masked(code)}${between}${word}`)
    .replace(DIGIT_RUN(), (run) => (luhn(run.replace(/[ .-]/g, "")) ? masked(run) : run))
    .replace(PRIVATE_KEY(), "[private key]")
    .replace(URL_PASSWORD(), (_, head: string, at: string) => `${head}[secret]${at}`)
    .replace(COOKIE(), (_, head: string) => `${head}[token]`)
    .replace(PASSWORD_LINE(), (_, word: string, between: string) => `${word}${between}[secret]`)
    .replace(APP_PASSWORD(), (_, head: string) => `${head}[secret]`)
    .replace(CARD_CODE(), (_, word: string, between: string, code: string) => `${word}${between}${masked(code)}`)
    .replace(CODE_ASSIGNED(), (_, word: string, between: string) => `${word}${between}[secret]`)
    .replace(USE_NUMBER(), (_, verb: string, gap: string, code: string) => `${verb}${gap}${masked(code)}`)
    .replace(AUTH_HEADER(), (_, head: string) => `${head}[token]`)
    .replace(LOGIN_PAIR(), (_, head: string) => `${head}[secret]`)
    .replace(ENV_SECRET(), (_, head: string) => `${head}[secret]`)
    .replace(SECRET_ASSIGNED(), (_, word: string, between: string) => `${word}${between}[secret]`)
    .replace(SECRET_FLAG(), (_, flag: string) => `${flag}[secret]`)
    .replace(QUERY_SECRET(), (_, head: string) => `${head}[token]`)
    .replace(BEARER(), (_, head: string) => `${head}[token]`)
    .replace(KEY_PREFIX(), "[token]")
    .replace(JWT(), "[token]");
  return text.length <= MAX_TRACE_TEXT ? scrubbed : `${scrubbed} [cut: ${text.length - MAX_TRACE_TEXT} more characters]`;
}

/** A JSON value with every string in it scrubbed, keys kept. */
function scrubValue(value: unknown): unknown {
  if (typeof value === "string") {
    return scrubText(value);
  }
  if (Array.isArray(value)) {
    return value.map(scrubValue);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, scrubValue(each)]));
  }
  return value;
}

type Part = { readonly type: string } & Record<string, unknown>;

/** One content part as the trace keeps it: text and thinking scrubbed, a command call with its arguments, a picture as its kind and size. */
function partOf(part: Part): Record<string, unknown> {
  switch (part.type) {
    case "text":
      return { text: scrubText(String(part.text ?? "")) };
    case "thinking":
      return part.redacted === true ? { thinking: "[redacted by the provider]" } : { thinking: scrubText(String(part.thinking ?? "")) };
    case "toolCall":
      return { call: { id: part.id, name: part.name, arguments: scrubValue(part.arguments) } };
    case "image":
      return { image: { mimeType: part.mimeType, bytes: Math.floor((String(part.data ?? "").length * 3) / 4) } };
    default:
      return { part: part.type };
  }
}

function contentOf(content: unknown, hidden: boolean): readonly Record<string, unknown>[] {
  if (hidden) {
    return [{ text: SENSITIVE_PLACEHOLDER }];
  }
  if (typeof content === "string") {
    return [{ text: scrubText(content) }];
  }
  return Array.isArray(content) ? content.filter((part): part is Part => typeof part?.type === "string").map(partOf) : [];
}

/** One pi message as the trace keeps it: its role, time and content, and for a reply its model, stop and usage, for a result its call. */
function messageOf(message: Message, hidden: boolean, kind: "turn" | "run"): Record<string, unknown> {
  const held = message as unknown as Record<string, unknown>;
  // A person's own words in a turn stay; what a sensitive fact may have reached (a result, a reply, a call's arguments, and in a run the brief
  // and mail a turn wrote) is replaced.
  const cover = hidden && (held.role !== "user" || kind === "run");
  const kept: Record<string, unknown> = { role: held.role, at: held.timestamp, content: contentOf(held.content, cover) };
  if (held.role === "assistant") {
    Object.assign(kept, {
      model: held.model,
      stopReason: held.stopReason,
      ...(typeof held.errorMessage === "string" ? { error: cover ? SENSITIVE_PLACEHOLDER : scrubText(held.errorMessage) } : {}),
      usage: held.usage,
    });
  }
  if (held.role === "toolResult") {
    Object.assign(kept, {
      callId: held.toolCallId,
      tool: held.toolName,
      isError: held.isError,
      ...(cover ? {} : { details: scrubValue(held.details) }),
    });
  }
  return kept;
}

/**
 * Where the covered part of the messages starts (Infinity where nothing is): with the first result of `sylo people inbox`, which the messages themselves show, or
 * where `sensitiveAt` points, whichever is first. A run that went on after a restart has its messages and not that time.
 */
function coveredFrom(messages: readonly Message[], sensitiveAt: number | undefined): number {
  const inboxes = new Set(
    messages.flatMap((message) =>
      message.role === "assistant"
        ? message.content.flatMap((part) => (part.type === "toolCall" && unkeptLine(part.arguments) === CONTACT_RESULT_LINE ? [part.id] : []))
        : [],
    ),
  );
  const first = messages.findIndex((message) => message.role === "toolResult" && inboxes.has(message.toolCallId));
  return Math.min(first === -1 ? Number.POSITIVE_INFINITY : batchStart(messages, first), timedFrom(messages, sensitiveAt));
}

/** The first result of the batch the one at `at` came with. */
function batchStart(messages: readonly Message[], at: number): number {
  let start = at;
  while (start > 0 && messages[start - 1]?.role === "toolResult") {
    start -= 1;
  }
  return start;
}

/**
 * Where the time says the covered part starts: the first result of the batch of calls that ran when the work first read a sensitive fact.
 * Calls of one step run together and end in any order, so the first result that ended at `sensitiveAt` or after points into the batch, never past its start. Told
 * by when each ended, never by how many had: a long run's saved messages no longer have the results its summary stands for, and not every command noted has one.
 * Past the last result, the reading call's own result isn't kept yet: what follows the last result is covered. Infinity where nothing is.
 */
function timedFrom(messages: readonly Message[], sensitiveAt: number | undefined): number {
  if (sensitiveAt === undefined) {
    return Number.POSITIVE_INFINITY;
  }
  if (sensitiveAt === FROM_THE_START) {
    return 0;
  }
  const results = messages.flatMap((message, index) => (message.role === "toolResult" ? [index] : []));
  const target = results.find((index) => (messages[index]?.timestamp ?? sensitiveAt) >= sensitiveAt);
  if (target === undefined) {
    const last = results.at(-1);
    return last === undefined
      ? Math.max(
          0,
          messages.findLastIndex((message) => message.role === "assistant"),
        )
      : last + 1;
  }
  return batchStart(messages, target);
}

/**
 * A command line whose namespace is `details` or `detail`, however it is written, may hold a detail's value: whatever its action, whether it exists or not, and
 * on a later line without `sylo`; after a flag, wherever the word stands. It decides what a trace keeps, never what runs, so a line that only looks like one is covered too.
 */
const NAMES_DETAILS = /(?:^|[\n;|&(]|\bsylo\b)[\s"'`\\:.]*(?:-\S[\s\S]{0,1000}?[\s"'`\\:.])?detail/iu;

const stringsIn = (value: unknown): readonly string[] => {
  if (typeof value === "string") {
    return [value];
  }
  return value !== null && typeof value === "object" ? Object.values(value).flatMap(stringsIn) : [];
};

/** The first reply that calls `sylo details`: its arguments may hold a value, and so may what it says beside them. Infinity for none. */
function givenFrom(messages: readonly Message[]): number {
  const first = messages.findIndex(
    (message) =>
      message.role === "assistant" &&
      message.content.some((part) => part.type === "toolCall" && stringsIn(part.arguments).some((line) => NAMES_DETAILS.test(line))),
  );
  return first < 0 ? Number.POSITIVE_INFINITY : first;
}

/** Each message as the trace keeps it; from the covered part on, a sensitive fact or a detail may be in what follows. */
function messagesOf(messages: readonly Message[], from: number, kind: "turn" | "run"): Record<string, unknown>[] {
  return messages.map((message, index) => messageOf(message, index >= from, kind));
}

/** One command call of a step: what the model typed, and when it failed the words it was given back. */
interface TraceStepCall {
  readonly id: string;
  readonly name?: string;
  readonly line?: unknown;
  readonly failed?: boolean;
  readonly seen?: string;
}

/** One model call: how it stopped, and its commands as typed with what each answered. */
interface TraceStep {
  readonly step: number;
  readonly stopReason?: unknown;
  readonly calls: readonly TraceStepCall[];
}

const MAX_SEEN = 400;
const MAX_LINE = 2000;

/** The command line as the model typed it, scrubbed and cut; a call that isn't a text command line keeps its arguments, cut the same. */
function lineOf(args: Record<string, unknown> | undefined): string {
  const typed = args?.command;
  return scrubText((typeof typed === "string" ? typed : JSON.stringify(args ?? {})).slice(0, MAX_LINE));
}

function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content) ? (content as Part[]).map((part) => (part.type === "text" ? String(part.text ?? "") : "")).join("") : "";
}

/**
 * The model calls in order, for finding where a turn went: each command line as typed (scrubbed) with the error text the model saw when it
 * failed. Kept where the messages are dropped for size. Covered from `from` on.
 */
function stepsOf(messages: readonly Message[], from: number): TraceStep[] {
  const steps: TraceStep[] = [];
  messages.forEach((message, index) => {
    const held = message as unknown as Record<string, unknown>;
    if (held.role !== "assistant") {
      return;
    }
    const calls = (Array.isArray(held.content) ? (held.content as Part[]) : []).filter((part) => part?.type === "toolCall");
    const results = new Map<unknown, { readonly error: boolean; readonly text: string; readonly covered: boolean }>();
    for (let next = index + 1; next < messages.length && messages[next]?.role === "toolResult"; next += 1) {
      const result = messages[next] as unknown as Record<string, unknown>;
      results.set(result.toolCallId, {
        error: result.isError === true,
        text: textOf(result.content),
        covered: next >= from,
      });
    }
    steps.push({
      step: steps.length + 1,
      stopReason: held.stopReason,
      calls: calls.map((call): TraceStepCall => {
        const result = results.get(call.id);
        const covered = index >= from;
        const args = call.arguments as Record<string, unknown> | undefined;
        return {
          id: String(call.id),
          name: String(call.name),
          line: covered ? SENSITIVE_PLACEHOLDER : lineOf(args),
          ...(result?.error === true ? { failed: true, seen: result.covered ? SENSITIVE_PLACEHOLDER : scrubText(result.text.slice(0, MAX_SEEN)) } : {}),
        };
      }),
    });
  });
  return steps;
}

/** The trace's JSON text, at most `MAX_TRACE_BYTES` bytes: messages dropped from the middle first, how many said. */
export function traceText(input: TraceInput): string {
  const { report } = input;
  const head = {
    v: 1,
    kind: input.kind,
    id: input.id,
    startedAt: input.endedAt - report.durationMs,
    endedAt: input.endedAt,
    durationMs: report.durationMs,
    outcome: report.outcome,
    ...(report.runOutcome === undefined ? {} : { runOutcome: report.runOutcome }),
    ...(report.wrapUp === undefined ? {} : { wrapUp: report.wrapUp }),
    ...(report.stopReason === undefined ? {} : { stopReason: report.stopReason }),
    ...(report.notice === undefined ? {} : { notice: report.notice }),
    steps: report.steps,
    toolCalls: report.toolCalls,
    usage: report.usage,
    commands: input.commands,
    ...(input.skeleton === undefined ? {} : { skeleton: true, reason: input.skeleton }),
    errors: input.errors.map((error) => ({ action: error.action, error: error.error })),
  };
  const from = Math.min(coveredFrom(input.messages, input.sensitiveAt), givenFrom(input.messages));
  const stepLog = stepsOf(input.messages, from);
  const messages = messagesOf(input.messages, from, input.kind);
  let dropped = 0;
  let text = JSON.stringify({ ...head, stepLog, messages });
  while (encoder.encode(text).byteLength > MAX_TRACE_BYTES && messages.length > 2) {
    messages.splice(Math.floor(messages.length / 2), 1);
    dropped += 1;
    text = JSON.stringify({ ...head, stepLog, dropped, messages });
  }
  if (encoder.encode(text).byteLength > MAX_TRACE_BYTES) {
    text = JSON.stringify({ ...head, stepLog, dropped: dropped + messages.length, messages: [] });
  }
  return text;
}

const WORD_BREAKS = (): RegExp => /[^\p{L}\p{N}_-]+/u;
const SEPARATORS = (): RegExp => /[\s\-._]+/g;
const NOT_ASCII = (): RegExp => /\P{ASCII}/u;
const LATIN_RUNS = (): RegExp => /[A-Za-z0-9]+/g;
const EDGE_PUNCTUATION = (): RegExp => /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

/** `text` as the net compares it: lower-cased, with spaces, dashes, dots and underscores taken out, so "X-1234 567" and "x1234567" are one. */
export function comparable(text: string): string {
  return text.toLowerCase().replace(SEPARATORS(), "");
}

/**
 * The words of a sensitive fact that would give it away if they turned up in a trace: a long word (nine characters or more) and a token with a
 * digit in it (four characters or more), each in the form `comparable` gives, from the words as written and from the runs of Latin letters and
 * digits in text with no spaces (Japanese, Chinese). A trace that holds one is dropped, whatever route took it there (client protocol, rule 649).
 */
export function distinctiveWords(text: string): string[] {
  const written = text.split(WORD_BREAKS()).map((word) => comparable(word.replace(EDGE_PUNCTUATION(), "")));
  // The same words with the dashes and dots between them kept: "X-1234-567" is one number.
  const joined = text.split(/\s+/).map((word) => comparable(word.replace(EDGE_PUNCTUATION(), "")));
  const runs = NOT_ASCII().test(text) ? (text.match(LATIN_RUNS()) ?? []).map((run) => comparable(run)) : [];
  const words = [...written, ...joined, ...runs].filter((word) => word.length >= 9 || (word.length >= 4 && /\d/.test(word)));
  return [...new Set(words)];
}
