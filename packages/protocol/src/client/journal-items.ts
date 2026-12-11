// The Journal's items and its period summaries (client protocol, rules 1046 to 1050, from `JOURNAL_ITEMS_MINOR`): what was asked and what came of it,
// one item for each unit of work, and a summary for each finished day, week, month and year. This file is what the frames and the server share: the
// item and the summary as the wire holds them, the keys of a period, and the limits.
//
// An item holds the person's own words and what the work found, so it is the person's content: it travels only in frames to the person's own
// connections and sealed in their store, never in a log line, an error report, diagnostics, a push notification or analytics.
import * as z from "zod";
import { isJournalDay } from "./journal.ts";
import { isHubApp, workSourceSchema } from "./work-source.ts";

/** The minor that added the Journal's items and period summaries (rules 1046 to 1050): `journal_items_get`, `journal_items`, `journal_period_get`, `journal_period` and `journal_changed`. */
export const JOURNAL_ITEMS_MINOR = 235;

/** How an item stands. */
export const itemStates = ["done", "in_progress", "waiting", "failed"] as const;
export type ItemState = (typeof itemStates)[number];

/** The spans a summary is made for. */
export const periodKinds = ["day", "week", "month", "year"] as const;
export type PeriodKind = (typeof periodKinds)[number];

/** The longest an item's ask, its result and its label are, in code points. A writer cuts to these; a frame never carries more. */
export const MAX_ITEM_ASK = 160;
export const MAX_ITEM_DONE = 260;
export const MAX_ITEM_LABEL = 40;
/** The most items a day holds (the writer stops adding past it), and the most one `journal_items` carries: 40 items of the longest words, with the longest summary and live lines, fit a frame. */
export const MAX_DAY_ITEMS = 120;
export const MAX_ITEMS_PAGE = 40;
/** The most a repeat count says. */
export const MAX_ITEM_COUNT = 1_000_000;
/** The longest a summary's headline, each bullet and each open thing are, and how many of the last two. */
export const MAX_PERIOD_HEADLINE = 120;
export const MAX_PERIOD_BULLET = 240;
export const MAX_PERIOD_BULLETS = 8;
export const MAX_PERIOD_OPEN = 6;
/** The most key phrases a summary's headline marks, and the longest one, in code points. */
export const MAX_EMPHASIS = 2;
const MAX_EMPHASIS_LENGTH = 48;

/** A stretch of a headline, strong when the writer marked it as a key phrase. */
export interface EmphasisPart {
  readonly text: string;
  readonly strong?: true;
}

const MARKED = /\*\*([^*\n]{1,48}?)\*\*/gu;

/**
 * A headline read for its key phrases: the writer marks one or two short phrases as `**like this**`. At most {@link MAX_EMPHASIS} are kept, one that is empty, too
 * long or not closed is plain text, and no marker is ever left in the words, so a screen never draws a raw `**`.
 */
export function emphasisParts(text: string): EmphasisPart[] {
  const parts: EmphasisPart[] = [];
  // Only `**` is a marker: a lone asterisk is part of the words. The space a mark was written with stays outside it.
  const plain = (stretch: string): void => {
    const bare = stretch.replaceAll("**", "");
    if (bare !== "") {
      parts.push({ text: bare });
    }
  };
  let at = 0;
  let carry = "";
  let marked = 0;
  for (const found of text.matchAll(MARKED)) {
    const raw = found[1] ?? "";
    const phrase = raw.trim();
    if (phrase === "" || marked >= MAX_EMPHASIS || [...phrase].length > MAX_EMPHASIS_LENGTH) {
      continue;
    }
    plain(`${carry}${text.slice(at, found.index)}${raw.slice(0, raw.length - raw.trimStart().length)}`);
    parts.push({ text: phrase, strong: true });
    carry = raw.slice(raw.trimEnd().length);
    marked += 1;
    at = found.index + found[0].length;
  }
  plain(`${carry}${text.slice(at)}`);
  return parts;
}

/** A headline's words with the markers taken out. */
export function emphasisPlain(text: string): string {
  return emphasisParts(text)
    .map((part) => part.text)
    .join("")
    .replace(/ {2,}/gu, " ")
    .trim();
}

/** A headline kept in its marked form with only the markers that read (at most {@link MAX_EMPHASIS}), for storing. */
export function emphasisTidy(text: string): string {
  return emphasisParts(text)
    .map((part) => (part.strong === true ? `**${part.text}**` : part.text))
    .join("")
    .replace(/ {2,}/gu, " ")
    .trim();
}

/** The most days a `journal_period` counts (a year), the most parts one lists (a year's months), the most live lines Today shows, and the most periods or days a `journal_changed` names. */
export const MAX_PERIOD_DAYS = 366;

/** The most hub apps a day counts by name (the busiest; the `app` group still counts them all). */
export const MAX_DAY_APPS = 4;
export const MAX_PERIOD_PARTS = 12;
export const MAX_LIVE_LINES = 12;
export const MAX_CHANGED = 8;
/** The longest a live line is, in code points. */
export const MAX_LIVE_LINE = 120;

/** An item's id: `i` and its sequence number, never reused (rule 1046). */
export const ITEM_ID = /^i[1-9][0-9]{0,14}$/;
/** An item's number as its id says it. */
export function itemSeq(id: string): number {
  return Number(id.slice(1));
}
/** The id of the item numbered `seq`. */
export function itemId(seq: number): string {
  return `i${seq}`;
}

const BREAKS = /[\p{Cc}\u2028\u2029]/u;

/** Whether `text` is one line of 1 to `max` code points: well formed, no control character, no space at either end. */
export function isLine(text: string, max: number): boolean {
  return text.length > 0 && text.isWellFormed() && !BREAKS.test(text) && text.trim() === text && [...text].length <= max;
}

/** Turns any text into one line of at most `max` code points: control characters and white space runs become one space, cut at `max`. Undefined when nothing is left. */
export function clampLine(text: string, max: number): string | undefined {
  const flat = text
    .toWellFormed()
    .replace(/[\p{Cc}\u2028\u2029]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const cut = [...flat].slice(0, max).join("").trim();
  return cut === "" ? undefined : cut;
}

const line = (max: number) => z.string().refine((text) => isLine(text, max), `one line of at most ${max} characters`);
const isDay = isJournalDay;
const day = z.string().refine(isDay, "a calendar day");
const count = z.int().min(1).max(MAX_ITEM_COUNT);

/** Whether `key` names a `kind` of period (rule 1047): a day `YYYY-MM-DD`, a week by its Monday, a month `YYYY-MM`, a year `YYYY`. */
export function isPeriodKey(kind: PeriodKind, key: string): boolean {
  switch (kind) {
    case "day":
      return isDay(key);
    case "week":
      return isDay(key) && new Date(`${key}T00:00:00Z`).getUTCDay() === 1;
    case "month":
      return /^\d{4}-(0[1-9]|1[0-2])$/.test(key);
    case "year":
      return /^\d{4}$/.test(key);
  }
}

/** One item of the Journal (rule 1046): one unit of work, what was asked and what came of it. */
export const journalItemSchema = z
  .strictObject({
    id: z.string().regex(ITEM_ID),
    day,
    /** When the item was first made. */
    at: z.int().min(0),
    /** When it last changed: a later burst of the same unit updates the item, never adds a second. */
    updatedAt: z.int().min(0),
    /** The project or topic the work was about, when the work said one (a Remote session's folder); never where it came from, which `source` says. */
    label: line(MAX_ITEM_LABEL).exactOptional(),
    ask: line(MAX_ITEM_ASK),
    /** What came of it; absent when nothing is done yet. */
    done: line(MAX_ITEM_DONE).exactOptional(),
    state: z.enum(itemStates),
    /** How many times this same routine or action happened in the day: 1 when it was once. */
    n: count,
    /** Where the work came from (rule 1032), so a row opens the thread, task, session or app it is about. Absent reads as the conversation. */
    source: workSourceSchema.exactOptional(),
  })
  .refine((item) => item.updatedAt >= item.at, { message: "updated no earlier than made" });
export type JournalItemWire = z.infer<typeof journalItemSchema>;

/** The summary of one period (rule 1047): a headline, bullets grouped by theme, and what is still open. The server makes it from the period's items, or its parts' summaries. */
export const periodSummarySchema = z
  .strictObject({
    kind: z.enum(periodKinds),
    key: z.string(),
    headline: line(MAX_PERIOD_HEADLINE),
    bullets: z.array(line(MAX_PERIOD_BULLET)).max(MAX_PERIOD_BULLETS),
    stillOpen: z.array(line(MAX_PERIOD_BULLET)).max(MAX_PERIOD_OPEN),
    /** When it was made. */
    at: z.int().min(0),
    /** `true` when an item came for a day it covers after it was made: it is made again when next looked at or checked. */
    stale: z.literal(true).exactOptional(),
  })
  .refine((summary) => isPeriodKey(summary.kind, summary.key), { message: "a key of that kind of period" });
export type PeriodSummaryWire = z.infer<typeof periodSummarySchema>;

/** The groups an item's source falls in, for counting without opening it: a hub app of any id is `app`. */
export const itemGroups = ["chat", "tasks", "routine", "remote", "import", "call", "app"] as const;
export type ItemGroup = (typeof itemGroups)[number];

const hubAppCounts = z
  .record(z.string().refine(isHubApp, "a hub app's id after a-"), z.int().min(1))
  .refine((apps) => Object.keys(apps).length <= MAX_DAY_APPS, "at most MAX_DAY_APPS apps");
const groupCounts = z.partialRecord(z.enum(itemGroups), z.int().min(1));
const appsWithinGroup = (each: {
  readonly groups?: Partial<Record<ItemGroup, number>> | undefined;
  readonly apps?: Record<string, number> | undefined;
}): boolean => Object.values(each.apps ?? {}).reduce((sum, held) => sum + held, 0) <= (each.groups?.app ?? 0);

/**
 * How many items a day holds, in all, by group and, for the `app` group, by hub app (`apps`, the busiest few, absent when no hub app's work is in the
 * day or the period is a year: a year's months say it in their parts). Its counts add up to at most the `app` group's.
 */
export const dayCountSchema = z
  .strictObject({
    day,
    count: z.int().min(1).max(MAX_DAY_ITEMS),
    groups: groupCounts,
    apps: hubAppCounts.exactOptional(),
  })
  .refine(appsWithinGroup, { message: "the apps are within the app group" });
export type DayCount = z.infer<typeof dayCountSchema>;

/**
 * One line on Today (rule 1046): a unit of work still going, in the words its own title already has. No model made it. From capability `journal_today` on, a
 * line may carry `over`: a conversation held today whose turn is over, which is not going, and `since` is its last message (change `journal_today`).
 */
export const liveLineSchema = z.strictObject({
  group: z.enum(itemGroups),
  line: line(MAX_LIVE_LINE),
  since: z.int().min(0),
  source: workSourceSchema.exactOptional(),
  over: z.literal(true).exactOptional(),
});
export type LiveLine = z.infer<typeof liveLineSchema>;

/** A part of a period, as the period lists it: a day of a week, a week of a month, a month of a year (rule 1048). */
export const periodPartSchema = z
  .strictObject({
    kind: z.enum(periodKinds),
    key: z.string(),
    /** The part's headline when it has a summary. */
    headline: line(MAX_PERIOD_HEADLINE).exactOptional(),
    /** How many items fall in the part. */
    count: z.int().min(0),
    /** The part's items by group, and its `app` group by hub app (the busiest few): its days' counts added, so a layer can be stacked as a day can. */
    groups: groupCounts.exactOptional(),
    apps: hubAppCounts.exactOptional(),
  })
  .refine(appsWithinGroup, { message: "the apps are within the app group" })
  .refine((part) => isPeriodKey(part.kind, part.key), { message: "a key of that kind of period" });
export type PeriodPart = z.infer<typeof periodPartSchema>;

/** How a period's summary stands (rule 1048): `ready`, `none` (nothing in it to summarize), `making` (asked for now: a `journal_changed` follows), `capped` (today's room for on-demand summaries is used). */
export const periodStates = ["ready", "none", "making", "capped"] as const;
export type PeriodState = (typeof periodStates)[number];

/** A device asks for a day's items (rule 1046), oldest first, 50 at a time, after the item numbered `after`. */
export const journalItemsGetFrameSchema = z.strictObject({
  type: z.literal("journal_items_get"),
  opId: z.string().max(64),
  day,
  after: z.int().min(1).exactOptional(),
});

/** A day's items (rule 1046): the answer to a `journal_items_get`, with the day's summary when it has one and, for today's first page, what is still going. */
export const journalItemsFrameSchema = z
  .strictObject({
    type: z.literal("journal_items"),
    opId: z.string().max(64),
    day,
    items: z.array(journalItemSchema).max(MAX_ITEMS_PAGE),
    more: z.boolean(),
    summary: periodSummarySchema.exactOptional(),
    live: z.array(liveLineSchema).max(MAX_LIVE_LINES).exactOptional(),
  })
  .refine((frame) => frame.items.every((item) => item.day === frame.day), { message: "items of that day" })
  .refine((frame) => frame.summary === undefined || (frame.summary.kind === "day" && frame.summary.key === frame.day), { message: "the day's own summary" });

/** A device asks for a week, month or year (rule 1048): its summary, its parts and how many items each day of it holds. */
export const journalPeriodGetFrameSchema = z
  .strictObject({
    type: z.literal("journal_period_get"),
    opId: z.string().max(64),
    kind: z.enum(["week", "month", "year"]),
    key: z.string(),
  })
  .refine((frame) => isPeriodKey(frame.kind, frame.key), { message: "a key of that kind of period" });

/** A period (rule 1048): the answer to a `journal_period_get`. */
export const journalPeriodFrameSchema = z
  .strictObject({
    type: z.literal("journal_period"),
    opId: z.string().max(64),
    kind: z.enum(["week", "month", "year"]),
    key: z.string(),
    state: z.enum(periodStates),
    summary: periodSummarySchema.exactOptional(),
    /** The days of the period that hold items, with their counts, oldest first. */
    days: z.array(dayCountSchema).max(MAX_PERIOD_DAYS),
    /** The next span down: a week's days, a month's weeks, a year's months, oldest first, each with its headline when it has a summary. */
    parts: z.array(periodPartSchema).max(MAX_PERIOD_PARTS + 19),
  })
  .refine((frame) => isPeriodKey(frame.kind, frame.key), { message: "a key of that kind of period" })
  .refine((frame) => (frame.state === "ready") === (frame.summary !== undefined), { message: "a summary exactly when ready" })
  .refine((frame) => frame.summary === undefined || (frame.summary.kind === frame.kind && frame.summary.key === frame.key), {
    message: "the period's own summary",
  });

/** Items or summaries changed (rule 1049): the days and periods a device that has them open reads again. Content-free: dates and kinds, no word. */
export const journalChangedFrameSchema = z.strictObject({
  type: z.literal("journal_changed"),
  days: z.array(day).max(MAX_CHANGED),
  periods: z
    .array(
      z
        .strictObject({ kind: z.enum(["week", "month", "year"]), key: z.string() })
        .refine((period) => isPeriodKey(period.kind, period.key), { message: "a key of that kind of period" }),
    )
    .max(MAX_CHANGED),
});

/** The group an item's source falls in. */
export function groupOf(app: string | undefined): ItemGroup {
  switch (app) {
    case undefined:
      return "chat";
    case "chat":
    case "tasks":
    case "routine":
    case "remote":
    case "import":
    case "call":
      return app;
    default:
      return "app";
  }
}

export type JournalItemsGetFrame = z.infer<typeof journalItemsGetFrameSchema>;
export type JournalItemsFrame = z.infer<typeof journalItemsFrameSchema>;
export type JournalPeriodGetFrame = z.infer<typeof journalPeriodGetFrameSchema>;
export type JournalPeriodFrame = z.infer<typeof journalPeriodFrameSchema>;
export type JournalChangedFrame = z.infer<typeof journalChangedFrameSchema>;
