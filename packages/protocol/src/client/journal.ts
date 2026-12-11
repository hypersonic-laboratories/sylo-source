// Your Sylo's journal (the client protocol, rules 312 to 325): what it did for the person, one entry for each thing, kept by the server in the
// person's own sealed store and shown by the app. This file is what the frames and the server share: the kinds of entry, the one schema an entry
// and a day are read by, the limits, and the rule for the words an entry may hold. The app writes every title and line from the kind and a few
// params, so the model writes no row; the one thing the model writes is a day's summary, which the server holds to the check below.
//
// An entry says what the person's Sylo did for them, so it is the person's content: it travels only in frames to the person's own connections
// and sealed in their store, never in a log line, an error report, diagnostics, a push notification or analytics.
import * as z from "zod";
import { taskEmojiSchema } from "./task-emoji.ts";

/** The kinds of entry, grouped as the app shows them. A kind says what happened, so it is content (rule 325). */
export const journalKinds = [
  "memory.recalled",
  "memory.missed",
  "memory.added",
  "memory.edited",
  "memory.deleted",
  "task.created",
  "task.started",
  "task.finished",
  "task.failed",
  "task.stopped",
  "task.completed",
  "routine.fired",
  "routine.skipped",
  "connector.connected",
  "connector.disconnected",
  "connector.sent",
  "connector.event",
  "connector.purchase",
  "connector.deleted",
  "connector.shared",
  "approval.given",
  "approval.declined",
  "approval.expired",
] as const;
export type JournalKind = (typeof journalKinds)[number];

/** The kinds that are not things done: looking something up, which the journal keeps but neither counts nor summarizes (rule 316). */
const QUIET_KINDS: ReadonlySet<string> = new Set<JournalKind>(["memory.recalled", "memory.missed"]);

/** Whether an entry of this kind counts in "14 things" and is read by a day's summary (rule 316): every kind but the two recalls. */
export function isNotable(kind: JournalKind): boolean {
  return !QUIET_KINDS.has(kind);
}

/** The longest a param's text is, in code points (rule 314): longer is cut by the writer, never by the app. */
export const MAX_JOURNAL_TEXT = 120;
/** The most code points all of an entry's params hold together (rule 314). */
export const MAX_JOURNAL_ENTRY_TEXT = 480;
/** The most entries one `journal_page` carries, and the most code points all of their params hold together (rule 321): a frame within these fits. */
export const MAX_JOURNAL_PAGE_ENTRIES = 100;
export const MAX_JOURNAL_PAGE_TEXT = 16_000;
/** The most days one `journal_page` carries (rule 320). */
export const MAX_JOURNAL_PAGE_DAYS = 7;
/** The longest a summary is, in code points (rule 318): the check keeps it to 220, and a frame allows a little more. */
export const MAX_JOURNAL_SUMMARY = 240;
/** The most entries one local day holds, and how many it holds before the server stops writing recalls (rule 313). */
export const MAX_JOURNAL_DAY_ENTRIES = 300;
export const MAX_JOURNAL_DAY_RECALLS_BELOW = 200;
/** How long an entry is kept, in days (rule 323). */
export const JOURNAL_RETENTION_DAYS = 400;
/** The most steps a `run_detail` carries (rule 322): a page of a run's steps. */
export const MAX_RUN_DETAIL_STEPS = 50;
/** The most steps a run keeps, which `run_detail_get` pages back through from the newest (rules 322 and 849). */
export const MAX_RUN_HISTORY_STEPS = 400;

/** An entry's id: `j` and its sequence number, never reused (rule 313). */
export const JOURNAL_ENTRY_ID = /^j[1-9][0-9]{0,14}$/;
const JOURNAL_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
// A line or paragraph separator, which breaks a line as a control character does without being one.
const BREAKS = /[\p{Cc}\u2028\u2029]/u;

/** Whether `day` is a calendar day, `YYYY-MM-DD` (rule 313). */
export function isJournalDay(day: string): boolean {
  if (!JOURNAL_DAY.test(day)) {
    return false;
  }
  const [year = 0, month = 0, date = 0] = day.split("-").map(Number);
  const probe = new Date(Date.UTC(2000, month - 1, date));
  probe.setUTCFullYear(year);
  return month >= 1 && month <= 12 && probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === date;
}

/**
 * The words an entry's param may hold (rule 314): one line, no control character, no space at either end, well formed, 1 to 120 code points.
 * `clampJournalText` makes any text that, so a writer never has an entry it can't send.
 */
export function isJournalText(words: string): boolean {
  return words.length > 0 && words.isWellFormed() && !BREAKS.test(words) && words.trim() === words && [...words].length <= MAX_JOURNAL_TEXT;
}

/** Turns any text into a param's words: lone surrogates and control characters become spaces, runs of white space one space, cut at 120 code points. Undefined when nothing is left. */
export function clampJournalText(text: string): string | undefined {
  const flat = text
    .toWellFormed()
    .replace(/[\p{Cc}\u2028\u2029]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const cut = [...flat].slice(0, MAX_JOURNAL_TEXT).join("").trim();
  return cut === "" ? undefined : cut;
}

const paramText = z.string().refine(isJournalText, "one line of at most 120 characters");
const count = z.int().min(0).max(1_000_000);
const refId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);

/** What an entry refers to, so a row can open what it is about (rule 315): a run, a routine, a note by its number, a card, a to-do or a thread. */
export const journalRefSchema = z.strictObject({
  run: refId.exactOptional(),
  routine: refId.exactOptional(),
  note: z.int().min(1).exactOptional(),
  card: refId.exactOptional(),
  todo: refId.exactOptional(),
  thread: refId.exactOptional(),
});

/**
 * An entry's params (rule 314): the few words a kind's title and line are built from. Never a note's words, a message, a token or a model's prose
 * beyond a run's own title (rule 315).
 */
export const journalParamsSchema = z.strictObject({
  title: paramText.exactOptional(),
  // The emoji a task carries (rule 692), on the entries of a task's start and end.
  emoji: taskEmojiSchema.exactOptional(),
  subject: paramText.exactOptional(),
  topic: paramText.exactOptional(),
  query: paramText.exactOptional(),
  n: count.exactOptional(),
  provider: paramText.exactOptional(),
  outcome: paramText.exactOptional(),
  reason: paramText.exactOptional(),
  to: paramText.exactOptional(),
  what: paramText.exactOptional(),
  who: paramText.exactOptional(),
  merchant: paramText.exactOptional(),
  amount: paramText.exactOptional(),
  when: paramText.exactOptional(),
  act: paramText.exactOptional(),
});

/** How many code points an entry's params hold together. */
export function journalEntryTextLength(p: z.infer<typeof journalParamsSchema> | undefined): number {
  let length = 0;
  for (const value of Object.values(p ?? {})) {
    if (typeof value === "string") {
      length += [...value].length;
    }
  }
  return length;
}

/** One entry of the journal (rule 313). */
export const journalEntrySchema = z
  .strictObject({
    id: z.string().regex(JOURNAL_ENTRY_ID),
    at: z.int().min(0),
    day: z.string().refine(isJournalDay, "a calendar day"),
    kind: z.enum(journalKinds),
    ref: journalRefSchema.exactOptional(),
    p: journalParamsSchema.exactOptional(),
  })
  .refine((entry) => journalEntryTextLength(entry.p) <= MAX_JOURNAL_ENTRY_TEXT, { message: "the params hold at most 480 characters together" });
export type JournalEntry = z.infer<typeof journalEntrySchema>;

/** The sequence number an entry's id names (rule 313). */
export function journalSeq(id: string): number {
  return Number(id.slice(1));
}

/** The id of the entry with this sequence number. */
export function journalEntryId(seq: number): string {
  return `j${seq}`;
}

/**
 * A page's days and entries fit (rule 321): the days newest first and none twice, each day's entries newest first and none twice, and across the
 * page at most 100 entries and 16,000 code points of params, so a `journal_page` is always within the largest frame.
 */
export function journalPageProblem(days: readonly { readonly day: string; readonly entries?: readonly JournalEntry[] | undefined }[]): string | undefined {
  let entries = 0;
  let words = 0;
  for (let index = 0; index < days.length; index += 1) {
    const day = days[index] as (typeof days)[number];
    if (index > 0 && (days[index - 1] as (typeof days)[number]).day <= day.day) {
      return "days newest first, none twice";
    }
    const list = day.entries ?? [];
    for (let at = 0; at < list.length; at += 1) {
      const entry = list[at] as JournalEntry;
      entries += 1;
      words += journalEntryTextLength(entry.p);
      const above = list[at - 1];
      if (above !== undefined && journalSeq(above.id) <= journalSeq(entry.id)) {
        return "entries newest first, none twice";
      }
    }
  }
  return entries > MAX_JOURNAL_PAGE_ENTRIES || words > MAX_JOURNAL_PAGE_TEXT ? "at most 100 entries and 16000 characters of params together" : undefined;
}

const summaryText = z
  .string()
  .min(1)
  .max(MAX_JOURNAL_SUMMARY)
  .refine((summary) => summary.isWellFormed() && !BREAKS.test(summary) && summary.trim() === summary);

/** One local day as a list gives it (rule 320): how many things, how many of them notable, its summary, and, when asked for, its entries. */
export const journalDaySchema = z
  .strictObject({
    day: z.string().refine(isJournalDay, "a calendar day"),
    count: z.int().min(0).max(MAX_JOURNAL_DAY_ENTRIES),
    notable: z.int().min(0).max(MAX_JOURNAL_DAY_ENTRIES),
    summary: summaryText.exactOptional(),
    summaryAt: z.int().min(0).exactOptional(),
    entries: z.array(journalEntrySchema).max(MAX_JOURNAL_PAGE_ENTRIES).exactOptional(),
  })
  .refine((day) => day.notable <= day.count && (day.summary === undefined) === (day.summaryAt === undefined), {
    message: "notable within count, a summary with its time",
  })
  .refine((day) => day.entries === undefined || (day.entries.length <= day.count && day.entries.every((entry) => entry.day === day.day)), {
    message: "entries of that day, no more than it counts",
  });
export type JournalDay = z.infer<typeof journalDaySchema>;

/** The words of a day's summary the server accepts (rule 318): `ok` with the summary, or why not. See `checkJournalSummary`. */
export type SummaryCheck =
  | { readonly ok: true; readonly summary: string }
  | { readonly ok: false; readonly reason: "empty" | "long" | "shape" | "markup" | "link" | "number" | "start" | "name" };

const URL_LIKE = /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|net|org|io|app|dev|im|co|uk|eu|de|fr|ai)\b)/iu;
// What a summary may not hold whatever the top-level domain, after NFKC has folded the full-width and compatibility forms: a dot (or a full stop of
// another script, which a domain name may be written with) between two word characters unless both are digits, a numeric address, an @, a slash, a
// colon between a letter and a word character, and a dot that follows a space. "a.m." and "p.m." are the one dotted abbreviation let through.
const DOTS = String.raw`.\u2027\u0589\u06D4\u0701\u0702\u166E\u1803\u1809\u3002`;
const ADDRESS_LIKE = new RegExp(
  String.raw`\p{L}\p{M}*[${DOTS}]\p{M}*[\p{L}\p{N}]|\p{N}[${DOTS}]\p{L}|\p{N}+[${DOTS}]\p{N}+[${DOTS}]\p{N}|\s[${DOTS}]\s*\p{L}|[@/]|\p{L}:[\p{L}\p{N}]|\p{N}:\p{L}`,
  "u",
);
const AM_PM = /(?<![\p{L}\p{N}])[ap]\.m\.?(?![\p{L}\p{N}])/giu;
// Digits, and whatever sits between them that does not read as a word: a number to ring can be written with any separator, a modifier letter, a
// lone letter, a dingbat or circled numeral, or an "o" for a 0 and an "l" or "I" for a 1, so a run is read whole and only a word of two letters
// or more ends it. The alternatives are disjoint, so a failed match can't backtrack through them.
const DIGITISH = /[oOlI]*\p{N}[\p{N}oOlI]*/gu;
const DIGIT_RUN = /\p{N}(?:(?:[^\p{L}\p{N}]|\p{Lm}|(?!\p{Lm})(?<!\p{L})\p{L}(?![\p{L}\p{M}]))*\p{N})*/gu;
const NOT_DIGIT = /\P{N}/gu;
// Characters that are not text: format controls (zero-width joiners and spaces, direction overrides, tags), private use, unassigned, variation selectors,
// the ones a renderer ignores (the combining grapheme joiner, Hangul fillers) and pictographs.
const NOT_TEXT = /[\p{Cf}\p{Co}\p{Cn}\p{Variation_Selector}\p{Default_Ignorable_Code_Point}]|\p{Extended_Pictographic}/u;
const MARKUP = /[*_`#<>[\]|~\\"\u201C\u201D\u201E\u201F\u00AB\u00BB]|^\s*[-+]\s/mu;
const CAPITALIZED = /\p{Lu}[\p{L}\p{M}'’-]*/gu;
// A run of letters from a script with no capitals: a name in it cannot be told from a word, so only a run of the entries' own words may appear.
const CASELESS = /\p{Lo}[\p{Lo}\p{M}]*/gu;
// Words that begin a sentence, and the ones a summary may capitalize without naming anyone.
const PLAIN_WORDS: ReadonlySet<string> = new Set(["Today", "I", "I'm", "I've", "I'd", "I'll", "Yesterday", "Then", "Also", "And", "But", "After", "Before"]);

/**
 * Holds a day's summary to what the server may store and show (rule 318): one or two sentences of plain text, at most 220 characters, starting
 * "Today I" for today or "I" for another day, with no link, address, markup, quote or pictograph, no name and no number that is not in `allowed`
 * (the person's and their Sylo's names and the words of the entries it was made from: a number the entries do not hold is one a model made up, and
 * could be one to ring). The check reads the text in NFKC, and the summary it returns is
 * that text. A summary that fails is replaced by the template fallback; it is never shown.
 */
export function checkJournalSummary(summary: string, options: { readonly today: boolean; readonly allowed: readonly string[] }): SummaryCheck {
  const said = summary.normalize("NFKC").trim();
  const allowed = options.allowed.map((value) => value.normalize("NFKC"));
  const reason = summaryProblem(said, options.today) ?? unknownNumber(said, allowed) ?? unknownName(said, allowed);
  return reason === undefined ? { ok: true, summary: said } : { ok: false, reason };
}

/**
 * The minor that added a helper's debrief (rules 874 to 876): `debrief` on `run_end`, in the sync's `run_end` and on `run_detail`. No frame type is
 * new; a connection below it gets those frames without the member. The highest, so `PROTOCOL_MINOR` and the server's follow it; 87 is the routine card's and 89 is another branch's claim, and the first to land keeps its number. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const RUN_DEBRIEF_MINOR = 88;
/**
 * The minor that raised a run's one line of what it found, `summary` on `run_end` and `run_detail` (rule 634), from 160 to `MAX_RUN_SUMMARY`: a bound against abuse, not a
 * width to draw at. A server never cuts a summary, because the person's device clamps it at the width it draws and a cut made earlier is one the clamp cannot see; a
 * line over the bound is left out. A connection below it still validates 160, so it is sent a summary only when it fits and none otherwise. This number,
 * `PROTOCOL_MINOR` and the spec are all a renumbering touches; 146 is spec-only.
 */
export const RUN_SUMMARY_MINOR = 147;
/** The most a run's summary holds (rule 634), in the units a frame's text is counted in, from `RUN_SUMMARY_MINOR` on. */
export const MAX_RUN_SUMMARY = 1000;
/** The most a run's summary held below `RUN_SUMMARY_MINOR`, and still does on a connection below it. */
export const MAX_OLD_RUN_SUMMARY = 160;
/** The most code points of a helper's debrief (rule 874). */
export const MAX_DEBRIEF = 400;

/**
 * The minor that added what a task keeps for the person at its end (rules 634 and 322 as amended): `next`, `notes` and `blockers` on `run_end` and on `run_detail`,
 * written only by `sylo task finish`. No frame type is new; a connection below it gets those frames without the members.
 */
export const TASK_END_MINOR = 272;
/** The most lines each of a task's `next`, `notes` and `blockers` holds (rule 634). */
export const MAX_END_ITEMS = 5;
/** The most code points of one such line (rule 634). */
export const MAX_END_LINE = 300;

/** What a task keeps for the person at its end: things they could do next, things they should know, and what stopped part of the work. Each absent when empty. */
export interface TaskEnd {
  next?: string[];
  notes?: string[];
  blockers?: string[];
}

/** The three members of a `TaskEnd`, in the order they are told. */
export const TASK_END_KEYS = ["next", "notes", "blockers"] as const;

// What one line of them may not hold: a control or format character, a line or paragraph separator.
const END_LINE_BREAKS = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const END_LINE_SPACE = /[\p{Cc}\p{Cf}\p{White_Space}\u2028\u2029]+/gu;
/** One line of a task's end (rule 634): plain text of at most `MAX_END_LINE` code points, counted as the spec counts every length, on one line, with no control or format character. */
export const endLineSchema = z
  .string()
  .min(1)
  .refine((line) => line.isWellFormed() && !END_LINE_BREAKS.test(line) && line.trim() === line && [...line].length <= MAX_END_LINE);
/** The `next`, `notes` or `blockers` of a `run_end` and a `run_detail` (rule 634): one to `MAX_END_ITEMS` lines, none twice. */
export const endLinesSchema = z
  .array(endLineSchema)
  .min(1)
  .max(MAX_END_ITEMS)
  .refine((lines) => new Set(lines.map((line) => line.toLowerCase())).size === lines.length, { message: "no line twice" });

/** One list of a task's end as it is kept: each value laid flat on one line, blanks and what would not validate dropped, a repeat (ignoring case) dropped, the first `MAX_END_ITEMS` kept. Empty when nothing is left. */
export function keptEndLines(values: unknown): string[] {
  if (!Array.isArray(values)) {
    return [];
  }
  const kept: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || !value.isWellFormed()) {
      continue;
    }
    const line = value.replace(END_LINE_SPACE, " ").trim();
    if (line === "" || [...line].length > MAX_END_LINE || seen.has(line.toLowerCase())) {
      continue;
    }
    seen.add(line.toLowerCase());
    kept.push(line);
  }
  return kept.slice(0, MAX_END_ITEMS);
}

/**
 * What a task keeps for the person at its end, as the server may store and send it (rule 634): each list through `keptEndLines`, and a list with nothing
 * left absent. The one place a task's fields are made, so what is stored always validates; anything that is not a list of lines is read as none.
 */
export function keptTaskEnd(fields: { readonly next?: unknown; readonly notes?: unknown; readonly blockers?: unknown } | undefined): TaskEnd {
  const out: TaskEnd = {};
  for (const key of TASK_END_KEYS) {
    const lines = keptEndLines(fields?.[key]);
    if (lines.length > 0) {
      out[key] = lines;
    }
  }
  return out;
}

/** A helper's debrief as the server accepts it (rule 874): `ok` with the words to keep, or why not. See `checkDebrief`. */
export type DebriefCheck =
  | { readonly ok: true; readonly debrief: string }
  | { readonly ok: false; readonly reason: "empty" | "long" | "shape" | "markup" | "link" | "number" };

// What a debrief may not hold: markup a renderer could read as structure. Quotation marks and apostrophes are plain text in a first-person
// account ("I couldn't find it"), and a person's own language may use any of them, so they pass.
/** The `debrief` of a `run_end` and a `run_detail` (rule 874): one paragraph of plain text, counted in code points as the spec counts every length. */
export const debriefSchema = z
  .string()
  .min(1)
  .refine((debrief) => debrief.isWellFormed() && !BREAKS.test(debrief) && debrief.trim() === debrief && [...debrief].length <= MAX_DEBRIEF);

const DEBRIEF_MARKUP = /[*_`#<>[\]|~\\]|^\s*[-+]\s/mu;
// "e.g.", "U.S.": letters set apart by dots read as an address to the check below and are not one.
const ABBREVIATION = /^(?:\p{L}\.){2,}$/u;
const TRAILING_PUNCTUATION = /[.,;:!?)\]'"\u2019\u201D]+$/u;
const LEADING_PUNCTUATION = /^[(['"\u2018\u201C]+/u;
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//iu;

/**
 * Holds a helper's debrief to what the server may store and show (rule 874): the helper's own account, in the person's language, of at most
 * `MAX_DEBRIEF` code points, as one paragraph of plain text with no markup, pictograph or control character. A link, an address or a number is
 * kept only if it stands in `allowed` (the words the debrief was made from: the run's title, brief, steps and end message), so a model can neither
 * bring a link nor a number of its own. No word of any language is looked for. The check reads the text in NFKC with its white space folded to
 * single spaces, and the debrief it returns is that text. One that fails is never shown or kept.
 */
export function checkDebrief(text: string, options: { readonly allowed: readonly string[] }): DebriefCheck {
  const said = text.normalize("NFKC").replace(/\s+/gu, " ").trim();
  const allowed = options.allowed.map((value) => value.normalize("NFKC"));
  const reason = debriefProblem(said) ?? unknownLink(said, allowed) ?? unknownNumber(said, allowed, true);
  return reason === undefined ? { ok: true, debrief: said } : { ok: false, reason };
}

function debriefProblem(said: string, most: number = MAX_DEBRIEF): Extract<DebriefCheck, { ok: false }>["reason"] | undefined {
  if (said === "") {
    return "empty";
  }
  if ([...said].length > most) {
    return "long";
  }
  if (!said.isWellFormed() || BREAKS.test(said) || NOT_TEXT.test(said)) {
    return "shape";
  }
  return DEBRIEF_MARKUP.test(said) ? "markup" : undefined;
}

/** The most code points of the one line a task's end writes for its head (rule 634): far under the wire's `MAX_RUN_SUMMARY`, as a head line is one sentence. */
export const MAX_HEAD_LINE = 240;

/** Why a head was refused (`checkTaskHead`). */
export type TaskHeadReason = "empty" | "long" | "shape" | "markup" | "link" | "number" | "dash";

/** A done task's head as the server accepts it (rules 634 and 874): `ok` with the words to keep, or why not. See `checkTaskHead`. */
export type TaskHeadCheck = { readonly ok: true; readonly line: string; readonly more?: string } | { readonly ok: false; readonly reason: TaskHeadReason };

/**
 * Holds the head a done task's end was written (`line`: what it found, one sentence; `more`: what else matters, up to three) to what the server may
 * store and show. Each is plain text in one line with no markup, pictograph or control character, and no em dash (Sylo's copy has none). A link, an
 * address stands only if `linkable` holds it (the task's title and brief; `allowed` when not given), and a number only if `allowed` holds it, whole
 * (the title, brief and closing words), so a model can bring neither, and a page the task quoted can't plant a link in the head. `line` is at
 * most `MAX_HEAD_LINE` code points and `more` at most `MAX_DEBRIEF`. A `line` that fails fails the head (the caller keeps today's first sentence); a
 * `more` that fails keeps the sentences of it that pass (none: it is dropped) and an empty one is dropped, and the line stands. No word of any language is looked for. Each is read in NFKC with its white space
 * folded, and what is returned is that text.
 */
export function checkTaskHead(
  head: { readonly line: string; readonly more?: string },
  options: { readonly allowed: readonly string[]; readonly linkable?: readonly string[] },
): TaskHeadCheck {
  const allowed = options.allowed.map((value) => value.normalize("NFKC"));
  const linkable = options.linkable === undefined ? allowed : options.linkable.map((value) => value.normalize("NFKC"));
  const line = headRead(head.line, MAX_HEAD_LINE, allowed, linkable);
  if (line.reason !== undefined) {
    return { ok: false, reason: line.reason };
  }
  const more = head.more === undefined ? undefined : moreRead(head.more, allowed, linkable);
  return more?.said === undefined ? { ok: true, line: line.said } : { ok: true, line: line.said, more: more.said };
}

// The account of a head: whole when it passes, else the sentences of it that do (a link or a number among them drops that sentence alone), read again as one text.
function moreRead(
  text: string,
  allowed: readonly string[],
  linkable: readonly string[],
): { readonly said: string; readonly reason?: undefined } | { readonly said?: undefined; readonly reason: TaskHeadReason } {
  const whole = headRead(text, MAX_DEBRIEF, allowed, linkable);
  if (whole.reason === undefined || whole.reason === "empty") {
    return whole;
  }
  const kept = text
    .normalize("NFKC")
    .split(/(?<=[.!?])\s+/u)
    .filter((sentence) => headRead(sentence, MAX_DEBRIEF, allowed, linkable).reason === undefined);
  return kept.length === 0 ? whole : headRead(kept.join(" "), MAX_DEBRIEF, allowed, linkable);
}

// One text of a head, read as `checkTaskHead` says: what it says, or why it may not be kept.
function headRead(
  text: string,
  most: number,
  allowed: readonly string[],
  linkable: readonly string[],
): { readonly said: string; readonly reason?: undefined } | { readonly said?: undefined; readonly reason: TaskHeadReason } {
  const said = text.normalize("NFKC").replace(/\s+/gu, " ").trim();
  const reason =
    debriefProblem(said, most) ?? (said.includes("\u2014") ? "dash" : undefined) ?? unknownLink(said, linkable) ?? unknownNumber(said, allowed, true, true);
  return reason === undefined ? { said } : { reason };
}

// A word that reads as a link or an address must be one the input holds, so a model can't point the person anywhere the helper didn't.
function unknownLink(said: string, allowed: readonly string[]): "link" | undefined {
  const held = heldWords(allowed);
  for (const word of said.replace(AM_PM, "am").split(" ")) {
    const bare = word.replace(LEADING_PUNCTUATION, "").replace(TRAILING_PUNCTUATION, "");
    if (ABBREVIATION.test(word)) {
      continue;
    }
    if ((URL_LIKE.test(bare) || ADDRESS_LIKE.test(bare)) && !held.has(bare.replace(SCHEME, "").toLowerCase())) {
      return "link";
    }
  }
  return undefined;
}

// The whole words the input holds, as a link or an address is written in them: without a scheme or the marks around it, so `notexample.com` is not `example.com`.
function heldWords(allowed: readonly string[]): ReadonlySet<string> {
  const words = new Set<string>();
  for (const value of allowed) {
    for (const word of value.split(/\s+/u)) {
      const bare = word.replace(LEADING_PUNCTUATION, "").replace(TRAILING_PUNCTUATION, "");
      const plain = bare.replace(SCHEME, "").toLowerCase();
      words.add(plain);
      words.add(plain.split(/[/?#]/u)[0] ?? plain);
    }
  }
  return words;
}

type SummaryReason = Extract<SummaryCheck, { ok: false }>["reason"];

// The shape of a summary, in the order the reasons are reported.
function summaryProblem(said: string, today: boolean): SummaryReason | undefined {
  if (said === "") {
    return "empty";
  }
  if ([...said].length > 220) {
    return "long";
  }
  if (!said.isWellFormed() || BREAKS.test(said) || NOT_TEXT.test(said)) {
    return "shape";
  }
  if (MARKUP.test(said)) {
    return "markup";
  }
  if (URL_LIKE.test(said) || ADDRESS_LIKE.test(said.replace(AM_PM, "am"))) {
    return "link";
  }
  // A semicolon ends a sentence here as a full stop does, so it never carries a third into two.
  const sentences = (said.match(/[.!?;\u3002]+(?:\s|$)/gu) ?? []).length;
  return (today ? /^Today I\b/u : /^I\b/u).test(said) && sentences <= 2 ? undefined : "start";
}

function digitRuns(text: string): string[] {
  const digits = text.replace(AM_PM, "").replace(DIGITISH, (token) => token.replace(/[oO]/gu, "0").replace(/[lI]/gu, "1"));
  return (digits.match(DIGIT_RUN) ?? []).map((run) => run.replace(NOT_DIGIT, ""));
}

// Every run of digits, however its digits are joined, must be one the entries hold (or part of one; for a debrief, one of them whole: `10` is not `10,000`), so a model can't bring a number of its own.
// `tokens`: the entries also hold each number written as one token (`8,849`, `07:10`, `24.99`) apart from the numbers beside it, because a table's cells, a list's items and a
// link's digits run together as one run (`501: 07:10 · 89` is one) and would make every number in them unknown; what is said is read the same way, number by number (`8,849 m, K2` is 8,849 and 2), so a number that is not in the entries still refuses. The trade-off: numbers the entries hold apart may be set side by side in what is said (`555` and `1234` as `555 1234`), which brings no number the entries do not hold.
function unknownNumber(said: string, allowed: readonly string[], whole = false, tokens = false): "number" | undefined {
  const held = allowed.flatMap((value) => (tokens ? [...digitRuns(value), ...numberTokens(value)] : digitRuns(value)));
  const known = (run: string): boolean => (whole ? held.includes(run) : held.some((one) => one.includes(run)));
  return (tokens ? numberTokens(said) : digitRuns(said)).some((run) => !known(run)) ? "number" : undefined;
}

// The numbers a text writes, each as one token: digits joined by a point, a comma, a colon or an apostrophe only, as a person writes one number.
function numberTokens(text: string): string[] {
  const digits = text.replace(AM_PM, "").replace(DIGITISH, (token) => token.replace(/[oO]/gu, "0").replace(/[lI]/gu, "1"));
  return (digits.match(/\p{N}+(?:[.,:'\u2019]\p{N}+)*/gu) ?? []).map((token) => token.replace(NOT_DIGIT, ""));
}

// A capitalized word that is neither a plain one nor in the words the summary was made from is a name the model made up.
function unknownName(said: string, allowed: readonly string[]): "name" | undefined {
  const known = new Set(allowed.flatMap((value) => value.match(CAPITALIZED) ?? []));
  const unknownCapitalized = (said.match(CAPITALIZED) ?? []).some((word) => !PLAIN_WORDS.has(word) && !known.has(word));
  const unknownCaseless = (said.match(CASELESS) ?? []).some((run) => !allowed.some((value) => value.includes(run)));
  return unknownCapitalized || unknownCaseless ? "name" : undefined;
}
