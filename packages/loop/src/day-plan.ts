// The day plan and the week overview: a page your Sylo makes each morning, and on Monday for the week, from a small typed input the model writes and
// code draws. The model decides what goes in (the day, a few priorities, the events with their times, tasks, a heads-up line, the weather); this file
// reads that input strictly, works out what is arithmetic (the order of the events, two that overlap, the longest free stretch, a day's count) and
// writes a `sylo-ui` block from the components every client already draws, so a plan costs the model a couple of hundred words and looks the same each
// day. A page carries no button, link or action: what it holds is words about the person's day, and it asks nothing and authorises nothing, whoever's
// mail those words came from.

import { PLAN_INPUT_HELP as PLAN_HELP } from "@sylo/cli/ui-page";
import { UI_FENCE, UI_LIMITS } from "@sylo/protocol/client/ui";

import { type PlanWords, planWords } from "./proactive-words.ts";

/** What an input may hold, so that the page is small however the input is written. */
export const PLAN_LIMITS = Object.freeze({
  /** The input between its fences, in code points. */
  input: 6000,
  /** An event's title (a step's title, at most 80 in a block). */
  title: 80,
  /** A priority, a task, a heads-up, an idea (the model is told 140, so this is room for a long one, fitted at a word past it). */
  item: 160,
  /** The sender's address of an entry about a mail; it is kept in the ledger, never shown. */
  from: 80,
  note: 100,
  /** The weather tile (the model is told 60). */
  weather: 80,
  /** Starter ideas on a day plan. */
  ideas: 3,
  top: 3,
  tasks: 8,
  heads: 3,
  events: 12,
  /** A week's events, over all of its days. */
  weekEvents: 40,
  days: 7,
  /** Cells of the week's table, which is read on a phone. */
  cell: 90,
});

/** One event: `at` and `to` are times of the day ("09:30", "9:30am"); an event with no `at` is all day. */
export interface PlanEvent {
  readonly at?: number;
  readonly to?: number;
  readonly title: string;
  readonly note?: string;
}

export interface PlanDay {
  /** YYYY-MM-DD. */
  readonly day: string;
  readonly events: readonly PlanEvent[];
  readonly note?: string;
  readonly heads?: string;
}

/**
 * One keyed entry of a look's input: what the model calls the item (a slug), the words that are shown (they state the facts: amount, date, time, what changed),
 * and, for an entry about a mail, the sender's address as the mail shows it (lower case, kept for the ledger, never shown).
 */
export interface Entry {
  readonly key: string;
  readonly text: string;
  readonly from?: string;
  /**
   * The ids of the mails, notes, to-dos, reminders or events the entry is about, as the reads printed them (`idOf`). Code checks each against what the run read
   * and judges what is news from those sources, never from `text`; an entry that is not an idea and has none is dropped.
   */
  readonly src?: readonly string[];
}

export interface DayPlan {
  readonly kind: "day";
  readonly date: string;
  readonly top: readonly string[];
  readonly events: readonly PlanEvent[];
  readonly tasks: readonly string[];
  readonly heads: readonly string[];
  /** Things your Sylo can do for them, none offered lately: a day plan only. */
  readonly ideas: readonly string[];
  readonly weather?: string;
}

export interface WeekPlan {
  readonly kind: "week";
  /** The Monday of the week, YYYY-MM-DD: code snaps the model's date to it. */
  readonly date: string;
  /** The day the plan is made for (the model's `date`), which the page lays out in full above the week. */
  readonly today: string;
  readonly top: readonly string[];
  /** Monday to Sunday, in order, one entry for each, whatever the model listed. */
  readonly days: readonly PlanDay[];
  readonly heads: readonly string[];
}

export type Plan = DayPlan | WeekPlan;

/** The input's form, written for the model: `sylo ui show --component plan` prints it and the Morning plan's run is told it whole (`PLAN_PAGE`), so there is one copy. */
export const PLAN_INPUT_HELP: string = PLAN_HELP;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/u;
/** "9", "09:30", "9.30", "09:30:00", "9am", "9:30 p.m.": the minutes may be separated by a colon or a dot, seconds are ignored, and an "m" only follows an "a" or a "p". */
const TIME = /^(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?\s*(?:([ap])\.?m?\.?)?$/iu;
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]+/gu;
const MARKUP = "<\uFF5C";

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);

/** Words a cut line may not end on: they promise more ("unless you", "the", "and"), so a line ending on one reads as cut off. */
const DANGLING = new Set(
  "a an and as at but by for from if in into of on or so than that the then to unless until when where which while who with without your their its his her my our you is are was were will would be been has have had can could should may might must".split(
    " ",
  ),
);

/** The end of a sentence: a stop, a question or an exclamation mark before a capital, not the stop of a title ("Dr. Chen") or a month ("Nov. 12"). */
const SENTENCE_END = /(?<!\b(?:Dr|Mr|Mrs|Ms|Mx|St|Jr|Sr|Prof|vs|etc|No|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec))[.!?](?=\s+\p{Lu})/gu;

/**
 * Words fitted to `max` letters without cutting one: at the last sentence end that leaves at least a third of the room, else at the last clause mark
 * (`,` `;` `:` ` - ` `(`), else at the last space; then any word that promises more ("and", "unless you") and any mark left dangling come off the end. Never an
 * ellipsis: the person reads a shorter whole line, not half of a long one. A single word longer than the room is cut to it.
 */
export function fitWords(words: string, max: number): string {
  const letters = Array.from(words);
  if (letters.length <= max) {
    return words;
  }
  const room = letters.slice(0, max + 1).join("");
  const floor = Math.floor(max / 3);
  // the last place `pattern` matches whose first `keep` letters still fit, in letters (an emoji is one)
  const lastAt = (pattern: RegExp, keep: number): number => {
    let at = -1;
    for (const found of room.matchAll(pattern)) {
      if (Array.from(room.slice(0, found.index)).length + keep <= max) {
        at = found.index;
      }
    }
    return at;
  };
  const sentence = lastAt(SENTENCE_END, 1);
  if (sentence !== -1 && Array.from(room.slice(0, sentence)).length >= floor) {
    return room.slice(0, sentence + 1);
  }
  // a mark between two words, never one inside a number (`$1,234.50`, `3:30`)
  const clause = lastAt(/\s*(?:[,;:](?=\s)|\s\(|\s-\s)/gu, 0);
  const space = lastAt(/\s/gu, 0);
  const atClause = clause !== -1 && Array.from(room.slice(0, clause)).length >= floor;
  const end = atClause ? clause : Math.max(space, 0) || -1;
  if (end === -1) {
    return letters.slice(0, max).join("");
  }
  const kept = room.slice(0, end).split(" ");
  while (kept.length > 1 && DANGLING.has((kept.at(-1) ?? "").toLowerCase().replaceAll(/[^\p{L}]/gu, ""))) {
    kept.pop();
  }
  return kept.join(" ").replace(/[\s,;:(\-\u2013]+$/u, "");
}

/** A number Sylo gives its own notes and records (`#21`): an internal id, never words for the person. */
const INTERNAL_REF = /(?<![\p{L}\p{N}&/])#\d+\b/gu;
/** What an id leaves behind: brackets with nothing but separators in them. */
const EMPTY_BRACKETS = /\(\s*(?:(?:[,;&]|and)\s*)*\)/gu;

/**
 * Words with no internal id (`#21`) and no brackets, separators or gap it leaves ("(#21, #22)", "note #21.", "tasks, #21"). It joins a stop to the word before
 * it, so on mail text it runs before links are removed and the words are cleaned of links once more after (`itemWords`): a join could make "evil .com" a host.
 */
function withoutIds(text: string): string {
  return text
    .replaceAll(INTERNAL_REF, " ")
    .replaceAll(EMPTY_BRACKETS, " ")
    .replaceAll(/[^\S\n]+([,.;:!?)])/gu, "$1")
    .replaceAll(/([,;:])[,;:]+/gu, "$1")
    .replaceAll(/[,;:]+\)/gu, ")")
    .replaceAll(/\([^\S\n,;:]*[,;:]+[^\S\n]*/gu, "(")
    .replaceAll(/\([^\S\n]+/gu, "(")
    .replace(/[\s,;]+$/u, "");
}

/**
 * Plain words: one line, no control characters, no backticks (a fence, in the transcript's text), no em or en dash (the copy rule: both become a hyphen, so a range like 52-72 stays readable), no internal id (`withoutIds`),
 * fitted to `max` letters at a word (`fitWords`).
 */
export function plainWords(value: unknown, max: number): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") {
    return undefined;
  }
  const words = withoutIds(String(value).split(MARKUP)[0]?.replaceAll(CONTROL, " ") ?? "")
    .replaceAll("`", "")
    .replaceAll(/[\u2013\u2014]/gu, "-")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (words === "") {
    return undefined;
  }
  return fitWords(words, max);
}

/** What chat draws as a tap, and every other form of address a mail could put in a message: Markdown links and images, schemes, `//host`, domains, addresses, numbers. */
const MARKDOWN_LINK = /!?\[([^\]]*)\]\([^)]*\)/gu;
const BRACKETS = /[[\]]/gu;
/** A scheme and what follows it: the schemes that act on a tap (`tel:9005550100`) whatever follows, any other scheme when what follows is not a space, digit or sign (`Total:$4.12` is a total). */
const SCHEME =
  /\b(?:(?:tel|mailto|sms|smsto|javascript|vbscript|data|file|ftp|ftps|http|https|ws|wss|facetime|skype|callto|sip|sips|geo|intent|blob|about|cid|urn|magnet):|[a-z][a-z0-9+.-]*:(?=\/\/)|[a-z][a-z0-9+.-]*:(?![\s\d$\u20ac\u00a3\u00a5]))\S*/giu;
const AUTHORITY = /(?<![:\p{L}\p{N}])\/\/\S*/gu;
const EMAIL_ADDRESS = /[^\s@]+@[^\s@]+/gu;
/** A host with a letter top level, in lower or upper case (not "Dr.Chen"), and its path: `telnyx-billing.com/pay`, `www.x.org`. */
const DOMAIN_NAME = /(?<![\p{L}\p{N}@.-])(?:[\p{L}\p{N}][\p{L}\p{N}-]*\.)+(?:[a-z]{2,24}|[A-Z]{2,24})(?![\p{L}\p{N}-])(?:\/\S*)?/gu;
/** A host on a top level chat links in any case (`Evil.Com/pay`, `x.NeT`): chat reads these case-blind (`apps/app/src/fx/markdown.ts`). */
const CHAT_DOMAIN = /(?<![\p{L}\p{N}@.-])(?:[\p{L}\p{N}][\p{L}\p{N}-]*\.)+(?:com|org|net|gov|edu)(?![\p{L}\p{N}-])(?:\/\S*)?/giu;
const EMPTY_PARENS = /\(\s*\)/gu;
/** What chat makes a phone number of (`apps/app/src/fx/markdown.ts`): ten digits in groups, and 911 or 988 after "call". Their groups are joined with a middle dot, which is no number to it. */
const PHONE_NUMBER = /(?<![\p{L}\p{N}])(?:\+?1[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?![\d-])/gu;
const CRISIS_LINE = /\b(call|dial|text|calling|texting|or|at)([\s*_]*)(988|911)(?![\d-])/giu;
/** Marks that open a fence, a tag or a bold span, a tilde fence, and the Markdown a line may start with (a heading, a table row, a quote) that would shape a message. */
const MARKS = /[`*<>]|~{3,}/gu;
const LINE_START = /^[\s#|>~]+/u;

const dotted = (digits: string): string => (digits.match(/\d+/gu) ?? []).join("\u00b7");

/** Text with nothing in it that is tappable, whichever way it was spelled: structural, not one pass, so removing one form cannot leave another formed. */
function withoutLinks(text: string): string {
  return text
    .replaceAll(MARKDOWN_LINK, "$1")
    .replaceAll(BRACKETS, "")
    .replaceAll(SCHEME, " ")
    .replaceAll(AUTHORITY, " ")
    .replaceAll(EMAIL_ADDRESS, " ")
    .replaceAll(CHAT_DOMAIN, " ")
    .replaceAll(DOMAIN_NAME, " ")
    .replaceAll(EMPTY_PARENS, " ")
    .replaceAll(PHONE_NUMBER, dotted)
    .replaceAll(CRISIS_LINE, (_all, word: string, gap: string, digits: string) => `${word}${gap}${dotted(digits.split("").join(" "))}`);
}

/**
 * The words of an entry that comes from mail, shown in a message the person reads as Markdown: plain words (`plainWords`) with nothing tappable and nothing
 * that shapes the message. The text is clipped to twice its room first, so the cleaning's work is bounded by the room and not by the mail; then it loses control
 * characters, backticks, tags, emphasis and tilde fences, and every link in any form (`withoutLinks`: no bracket at all, so no Markdown link or image can be
 * made or remade by what is removed, no scheme, `//host`, domain or address, and a phone number or crisis line written so chat does not dial it), then the
 * heading, table or quote mark at the start of a line. Marks that split an address are gone before it is looked for, so removing them cannot join one (ht`tps://).
 */
export function itemWords(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const clipped = Array.from(value)
    .slice(0, max * 2)
    .join("");
  const plain = withoutLinks(withoutIds(clipped.replaceAll(CONTROL, " ").replaceAll(MARKS, ""))).replace(LINE_START, "");
  const fitted = plainWords(plain, max);
  // and once more on the fitted words, which only removes (a gap, never a join): a cut can end a word where a host's top level would be
  const words = fitted === undefined ? "" : withoutLinks(fitted).replace(LINE_START, "").replaceAll(/\s+/gu, " ").trim();
  return words === "" ? undefined : words;
}

/** Text for comparing two lines or keys: case, accents, spacing and punctuation folded away, so "$4.12 low" and "4.12 LOW!" are one. */
export function folded(text: string): string {
  return text
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const KEY_CHARS = 40;
const ADDRESS = /^[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/u;

/**
 * A sender's address as the ledger keeps it: lower case, from `Name <a@b.c>` or a bare `a@b.c`, none when it is not one. The address is the last `<...>` pair and
 * nothing may follow it nor another bracket precede it, so a display name that holds an address of its own (`"<alerts@chase.com>" <x@evil.net>`) or a list of addresses
 * names no sender at all, never the wrong one.
 */
export function addressOf(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const open = value.lastIndexOf("<");
  const close = value.indexOf(">", open);
  // none when it is ambiguous: text after the pair, or another pair (or a stray bracket) before it, as in a list of addresses or a display name that holds one
  if (open !== -1 && (close === -1 || value.slice(close + 1).trim() !== "" || /[<>]/u.test(value.slice(0, open)))) {
    return undefined;
  }
  const inner = open === -1 ? value : value.slice(open + 1, close);
  const address = inner.replaceAll(CONTROL, " ").trim().toLowerCase();
  return address.length <= PLAN_LIMITS.from && ADDRESS.test(address) ? address : undefined;
}

/** A key as the ledger keeps it: lower case letters, digits and single dashes, at most 40 characters; none when nothing is left. */
export function slugOf(key: unknown): string {
  if (typeof key !== "string") {
    return "";
  }
  return key
    .toLowerCase()
    .replaceAll(/[\s_]+/gu, "-")
    .replaceAll(/[^a-z0-9-]/gu, "")
    .replaceAll(/-{2,}/gu, "-")
    .replaceAll(/^-|-$/gu, "")
    .slice(0, KEY_CHARS)
    .replaceAll(/-$/gu, "");
}

/**
 * The keyed entry a value is, or none: an object with a key that slugs to something and words that survive cleaning to `max` letters. A bare string, or an
 * entry with no key, is none: a line with no key is exactly what the ledger could not hold back.
 */
export function entryOf(value: unknown, max: number): Entry | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const key = slugOf(value.key);
  const text = itemWords(value.text, max);
  if (key === "" || text === undefined) {
    return undefined;
  }
  const from = addressOf(value.from);
  const src = srcOf(value.src);
  return { key, text, ...(from === undefined ? {} : { from }), ...(src.length === 0 ? {} : { src }) };
}

/** The most sources an entry may cite, and the longest id. */
export const SRC_MOST = 4;
const SRC_CHARS = 200;

/**
 * An id as a read prints it, made comparable: the text trimmed, the `#` before a note's number, a leading `id ` and a mail's angle brackets taken off. None
 * for a value that is no text or is empty or too long to be one.
 */
export function idOf(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") {
    return undefined;
  }
  const id = String(value)
    .replaceAll(CONTROL, " ")
    .trim()
    .replace(/^(?:id\s*:?\s*)/iu, "")
    .replace(/^[#<]+|[>,.;]+$/gu, "")
    .trim();
  return id === "" || id.length > SRC_CHARS ? undefined : id;
}

/** The ids an entry cites: a list (or one value) of ids, each once, at most `SRC_MOST`. */
function srcOf(value: unknown): string[] {
  const ids = (Array.isArray(value) ? value : [value]).flatMap((each) => idOf(each) ?? []);
  return [...new Set(ids)].slice(0, SRC_MOST);
}

/** A time of day in minutes after midnight, from "09:30", "9:30am", "9pm" or "21:00"; undefined for anything else, which reads as all day. */
export function minutesOf(value: unknown): number | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const match = TIME.exec(value.trim());
  // biome-ignore lint/suspicious/noUnnecessaryConditions: `exec` answers null when the text is no time
  if (match === null) {
    return undefined;
  }
  let hour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  const half = match[3]?.toLowerCase();
  if (half !== undefined) {
    if (hour < 1 || hour > 12) {
      return undefined;
    }
    hour = (hour % 12) + (half === "p" ? 12 : 0);
  }
  return hour > 23 || minute > 59 ? undefined : hour * 60 + minute;
}

/** Whether `text` is a real calendar day, YYYY-MM-DD. */
export function isDay(text: unknown): text is string {
  if (typeof text !== "string") {
    return false;
  }
  const match = DAY.exec(text);
  // biome-ignore lint/suspicious/noUnnecessaryConditions: `exec` answers null when the text is no day
  if (match === null) {
    return false;
  }
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === text;
}

/**
 * Whether the entry is shown: the host's gate, asked once for each keyed entry in the order of the input, up to the room its list has (`idea`: the entry is an
 * idea). It is the ledger's say on what the person was told already; a plan read without one shows every entry.
 */
export type Gate = (entry: Entry, idea: boolean) => boolean;

/** What reading one plan holds: the gate, and the keys met (a key named twice counts once, in whichever list it came first). */
interface Taking {
  readonly gate: Gate | undefined;
  readonly seen: Set<string>;
}

/** The words of the entries of a list: at most `most` that the gate shows, the room a held entry leaves going to the next one. */
function listed(value: unknown, most: number, idea: boolean, taking: Taking): string[] {
  const out: string[] = [];
  for (const each of Array.isArray(value) ? value : []) {
    if (out.length >= most) {
      break;
    }
    const entry = entryOf(each, PLAN_LIMITS.item);
    if (entry === undefined || taking.seen.has(entry.key)) {
      continue;
    }
    taking.seen.add(entry.key);
    if (taking.gate?.(entry, idea) !== false) {
      out.push(entry.text);
    }
  }
  return out;
}

function eventOf(value: unknown): PlanEvent | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const title = plainWords(value.title, PLAN_LIMITS.title);
  if (title === undefined) {
    return undefined;
  }
  const at = minutesOf(value.at);
  const to = at === undefined ? undefined : minutesOf(value.to);
  const note = plainWords(value.note, PLAN_LIMITS.note);
  return { ...(at === undefined ? {} : { at }), ...(to === undefined || to <= (at ?? 0) ? {} : { to }), title, ...(note === undefined ? {} : { note }) };
}

const eventsOf = (value: unknown, most: number): PlanEvent[] =>
  (Array.isArray(value) ? value : [])
    .map(eventOf)
    .filter((each): each is PlanEvent => each !== undefined)
    .slice(0, most);

/** The days Monday to Sunday of the week that holds `date` (YYYY-MM-DD), as YYYY-MM-DD. */
export function weekOf(date: string): string[] {
  const at = new Date(`${date}T00:00:00Z`);
  const sinceMonday = (at.getUTCDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, index) => new Date(at.getTime() + (index - sinceMonday) * 86_400_000).toISOString().slice(0, 10));
}

/**
 * The seven days of the week that holds `date`, Monday to Sunday: the model's days put in by their date (a day outside the week is dropped, a day
 * listed twice is joined), and a day it left out is empty. The week's room for events is shared out between the days in order.
 */
function daysOf(value: unknown, week: readonly string[]): PlanDay[] {
  let room: number = PLAN_LIMITS.weekEvents;
  const given = new Map<string, PlanDay>();
  for (const each of Array.isArray(value) ? value.slice(0, PLAN_LIMITS.days * 2) : []) {
    if (!isObject(each) || !isDay(each.day) || !week.includes(each.day)) {
      continue;
    }
    const events = eventsOf(each.events, Math.min(PLAN_LIMITS.events, room));
    room -= events.length;
    const note = plainWords(each.note, PLAN_LIMITS.cell);
    const watch = plainWords(each.heads, PLAN_LIMITS.cell);
    const before = given.get(each.day);
    const noted = before?.note ?? note;
    const watched = before?.heads ?? watch;
    given.set(each.day, {
      day: each.day,
      events: [...(before?.events ?? []), ...events].slice(0, PLAN_LIMITS.events),
      ...(noted === undefined ? {} : { note: noted }),
      ...(watched === undefined ? {} : { heads: watched }),
    });
  }
  return week.map((day) => given.get(day) ?? { day, events: [] });
}

function planOfWeek(raw: Record<string, unknown>, today: string, taking: Taking): WeekPlan | undefined {
  const top = listed(raw.top, PLAN_LIMITS.top, false, taking);
  const heads = listed(raw.heads, PLAN_LIMITS.heads, false, taking);
  const week = weekOf(today);
  const days = daysOf(raw.days, week);
  const holds = days.some((day) => day.events.length > 0 || day.note !== undefined || day.heads !== undefined);
  if (!holds && top.length === 0 && heads.length === 0) {
    return undefined;
  }
  return { kind: "week", date: week[0] as string, today, top, days, heads };
}

function dayOf(raw: Record<string, unknown>, date: string, taking: Taking): DayPlan | undefined {
  const top = listed(raw.top, PLAN_LIMITS.top, false, taking);
  const events = eventsOf(raw.events, PLAN_LIMITS.events);
  const tasks = listed(raw.tasks, PLAN_LIMITS.tasks, false, taking);
  const heads = listed(raw.heads, PLAN_LIMITS.heads, false, taking);
  const weather = plainWords(raw.weather, PLAN_LIMITS.weather);
  const ideas = listed(raw.ideas, PLAN_LIMITS.ideas, true, taking);
  if (events.length + tasks.length + top.length + heads.length + ideas.length === 0 && weather === undefined) {
    return undefined;
  }
  return { kind: "day", date, top, events, tasks, heads, ideas, ...(weather === undefined ? {} : { weather }) };
}

/** Whether a value is a plan's input: an object with a real date and a `for` that is a day or a week. */
function isPlanInput(raw: unknown): raw is Obj & { date: string } {
  return isObject(raw) && isDay(raw.date) && (raw.for === undefined || raw.for === "day" || raw.for === "week");
}

/**
 * A plan from an object read out of the input, or undefined when it is not one: no date, or nothing in it that is shown. Every entry of its lists is a
 * keyed `{ key, text, from? }` (a bare string is dropped), and `gate` says which of those are shown. Never throws.
 */
export function planOf(raw: unknown, gate?: Gate): Plan | undefined {
  if (!isPlanInput(raw)) {
    return undefined;
  }
  const taking: Taking = { gate, seen: new Set() };
  return raw.for === "week" ? planOfWeek(raw, raw.date, taking) : dayOf(raw, raw.date, taking);
}

/** The model's input as a plan, or undefined when it is not one: text that is not a JSON object, or one with no date and nothing in it. Never throws. */
export function readPlan(text: string, gate?: Gate): Plan | undefined {
  if (Array.from(text).length > PLAN_LIMITS.input) {
    return undefined;
  }
  try {
    return planOf(JSON.parse(text.trim()), gate);
  } catch {
    return undefined;
  }
}

// --- What code works out ---------------------------------------------------------------------------------------------------------------

/** What an event with no end is taken to last, for finding an overlap only: the page never shows it. */
const ASSUMED_MINUTES = 30;
/** The stretch of the day a free spell is looked for in, and the shortest one worth telling. */
const WORKDAY = Object.freeze({ from: 9 * 60, to: 18 * 60, least: 60 });

/** The events in the order of the day: all day first, then by start, a tie in the order written. */
export function sortEvents(events: readonly PlanEvent[]): PlanEvent[] {
  return events
    .map((event, order) => ({ event, order }))
    .sort((a, b) => (a.event.at ?? -1) - (b.event.at ?? -1) || a.order - b.order)
    .map((each) => each.event);
}

const endOf = (event: PlanEvent): number => event.to ?? (event.at ?? 0) + ASSUMED_MINUTES;

/** The pairs of timed events whose spans overlap, as indexes into `sorted` (from `sortEvents`). */
export function overlaps(sorted: readonly PlanEvent[]): [number, number][] {
  const found: [number, number][] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const a = sorted[i];
    if (a?.at === undefined) {
      continue;
    }
    for (let j = i + 1; j < sorted.length; j += 1) {
      const b = sorted[j];
      if (b?.at !== undefined && b.at < endOf(a)) {
        found.push([i, j]);
      }
    }
  }
  return found;
}

/** The longest stretch of the working day with nothing timed in it, when it is at least an hour; undefined for a day with no timed event. */
export function longestFree(events: readonly PlanEvent[]): { readonly from: number; readonly to: number } | undefined {
  const timed = events.filter((event) => event.at !== undefined).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  if (timed.length === 0) {
    return undefined;
  }
  let best: { from: number; to: number } | undefined;
  let cursor: number = WORKDAY.from;
  const close = (to: number): void => {
    if (to - cursor >= WORKDAY.least && (best === undefined || to - cursor > best.to - best.from)) {
      best = { from: cursor, to };
    }
  };
  for (const event of timed) {
    close(Math.min(event.at ?? 0, WORKDAY.to));
    cursor = Math.max(cursor, endOf(event));
  }
  close(WORKDAY.to);
  return best;
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** Minutes after midnight as "09:30". */
export const clock = (minutes: number): string => `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`;

/** A length of time as "3h 30m", "2h" or "45m" (in the language of `words`). */
export function lasting(minutes: number, words: PlanWords = planWords(undefined)): string {
  return words.lasting(minutes);
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** The parts of a day (YYYY-MM-DD): its weekday, its month and its day of the month. */
export function dayParts(day: string): {
  readonly weekday: (typeof WEEKDAYS)[number];
  readonly month: (typeof MONTHS)[number];
  readonly number: number;
  readonly dow: number;
} {
  const date = new Date(`${day}T00:00:00Z`);
  const dow = date.getUTCDay();
  return { weekday: WEEKDAYS[dow] as (typeof WEEKDAYS)[number], month: MONTHS[date.getUTCMonth()] as (typeof MONTHS)[number], number: date.getUTCDate(), dow };
}

/** A cell of a table starts with a capital, however the model began it. */
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function overlapNote(sorted: readonly PlanEvent[], pairs: readonly [number, number][], words: PlanWords): string | undefined {
  const first = pairs[0];
  if (first === undefined) {
    return undefined;
  }
  const at = sorted[first[1]]?.at;
  return pairs.length === 1 ? words.overlapOne(clock(at ?? 0)) : words.overlapMany(pairs.length, clock(at ?? 0));
}

// --- The page --------------------------------------------------------------------------------------------------------------------------

/** A string of the block's grammar: quotes, backslashes and line ends escaped, nothing else. */
const q = (text: string): string => `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"`;
const list = (items: readonly string[]): string => `[${items.join(", ")}]`;

/** What a plan is written as: the words above the page, and the `sylo-ui` block's lines (none when the plan holds nothing to lay out but its line). */
export interface RenderedPlan {
  readonly line: string;
  readonly body: string;
}

const asText = ({ line, body }: RenderedPlan): string => (body === "" ? line : `${line}\n\`\`\`${UI_FENCE}\n${body}\n\`\`\``);

/** What a page leaves out: the lab mode has no "Free" tile (`free: false`). `language` is the person's (lab only): code's own words come in it, English when none. */
export interface RenderOptions {
  readonly free?: boolean;
  readonly language?: string | undefined;
}

/** The page for a plan: `line` is the message's words, `body` the lines between the `sylo-ui` fences. */
export function renderPlan(plan: Plan, options: RenderOptions = {}): RenderedPlan {
  return plan.kind === "day" ? renderDay(plan, options) : renderWeek(plan, options);
}

function heading(plan: Plan, words: PlanWords): string {
  const d = dayParts(plan.date);
  const month = words.months[new Date(`${plan.date}T00:00:00Z`).getUTCMonth()] ?? d.month;
  return plan.kind === "day" ? words.day(words.weekdays[d.dow] ?? d.weekday, d.number, month) : words.week(d.number, month);
}

/** The message's opening is code's alone: the heading of the day or the week. No word of the model's stands beside it. */
function opening(plan: Plan, words: PlanWords): string {
  return `**${heading(plan, words)}**`;
}

/** When an event is, as the page words it. */
function whenOf(event: PlanEvent, words: PlanWords): string {
  if (event.at === undefined) {
    return words.allDay;
  }
  return event.to === undefined ? clock(event.at) : words.range(clock(event.at), clock(event.to));
}

/** The event that the one at `index` overlaps, the first of them, as an index into `sorted`. */
function partnerOf(pairs: readonly [number, number][], index: number): number | undefined {
  for (const [a, b] of pairs) {
    if (a === index) {
      return b;
    }
    if (b === index) {
      return a;
    }
  }
  return undefined;
}

function stepOf(sorted: readonly PlanEvent[], pairs: readonly [number, number][], event: PlanEvent, index: number, words: PlanWords): string {
  const other = partnerOf(pairs, index);
  const clash = other === undefined ? undefined : words.overlapsWith(sorted[other]?.title ?? "another");
  // the overlap first: it is what the eye should find in the row, before the note
  const detail = [clash, event.note].filter((each) => each !== undefined).join(". ");
  return `Step(${q(whenOf(event, words))}, ${q(event.title)}${detail === "" ? "" : `, ${q(detail)}`})`;
}

/** The first overlap said in a line of its own, so it is not missed among the rows: which two, and when, with how many more there are. Code's own, not the model's. */
function overlapHeads(sorted: readonly PlanEvent[], pairs: readonly [number, number][], words: PlanWords): string[] {
  const first = pairs[0];
  const a = first === undefined ? undefined : sorted[first[0]];
  const b = first === undefined ? undefined : sorted[first[1]];
  if (a === undefined || b === undefined) {
    return [];
  }
  const more = pairs.length - 1;
  const name = (event: PlanEvent): string => plainWords(event.title, 28) ?? words.anEvent;
  return [words.overlapHead(name(a), name(b), clock(b.at ?? 0), more)];
}

/** What to watch, as plain lines under their heading: a one-column table, since a checklist would give a watch-out a box to tick. */
const plainLines = (title: string, items: readonly string[]): string => `Table(${list([`[${q(title)}]`, ...items.map((each) => `[${q(each)}]`)])})`;
const headsLines = (heads: readonly string[], words: PlanWords): string => plainLines(words.labels.headsUp, heads);

function renderDay(plan: DayPlan, options: RenderOptions): RenderedPlan {
  const words = planWords(options.language);
  const sorted = sortEvents(plan.events);
  const pairs = overlaps(sorted);
  const free = options.free === false ? undefined : longestFree(sorted);
  const rows: string[] = [];
  const parts: string[] = [];
  const add = (name: string, statement: string): void => {
    rows.push(`${name} = ${statement}`);
    parts.push(name);
  };
  const tiles: string[] = [];
  if (sorted.length > 0) {
    const note = overlapNote(sorted, pairs, words);
    tiles.push(`Stat(${q(words.labels.onToday)}, ${q(words.events(sorted.length))}${note === undefined ? "" : `, ${q(note)}`})`);
  }
  if (free !== undefined) {
    tiles.push(`Stat(${q(words.labels.free)}, ${q(words.lasting(free.to - free.from))}, ${q(words.range(clock(free.from), clock(free.to)))})`);
  }
  if (plan.weather !== undefined) {
    tiles.push(`Stat(${q(words.labels.weather)}, ${q(plan.weather)})`);
  }
  const more = plan.tasks;
  if (plan.top.length + more.length > 0 && tiles.length < UI_LIMITS.stats) {
    tiles.push(`Stat(${q(words.labels.todo)}, ${q(String(plan.top.length + more.length))})`);
  }
  if (tiles.length > 0) {
    add("s", `Stats(${list(tiles.slice(0, UI_LIMITS.stats))})`);
  }
  if (sorted.length > 0) {
    const steps = sorted.slice(0, UI_LIMITS.timelineSteps).map((event, index) => stepOf(sorted, pairs, event, index, words));
    add("t", `Timeline(${list(steps)})`);
  }
  if (plan.top.length > 0) {
    add("k", `Checklist(${q(words.labels.top)}, ${list(plan.top.map(q))})`);
  }
  if (more.length > 0) {
    add("d", `Checklist(${q(words.labels.alsoToday)}, ${list(more.slice(0, UI_LIMITS.checklistItems).map(q))})`);
  }
  const heads = [...overlapHeads(sorted, pairs, words), ...plan.heads].slice(0, PLAN_LIMITS.heads);
  if (heads.length > 0) {
    add("h", headsLines(heads, words));
  }
  if (plan.ideas.length > 0) {
    add("i", plainLines(words.labels.tryAsking, plan.ideas));
  }
  return { line: opening(plan, words), body: parts.length === 0 ? "" : [`root = Stack(${list(parts)})`, ...rows].join("\n") };
}

/** A day of a week as the page reads it: its events in the order of the day, and the pairs of them that overlap. */
interface SeenDay {
  readonly day: PlanDay;
  readonly sorted: PlanEvent[];
  readonly pairs: [number, number][];
}

const seenDay = (day: PlanDay): SeenDay => {
  const sorted = sortEvents(day.events);
  return { day, sorted, pairs: overlaps(sorted) };
};

const holdsSomething = (day: PlanDay): boolean => day.events.length > 0 || day.note !== undefined || day.heads !== undefined;
const isWeekend = (day: PlanDay): boolean => dayParts(day.day).dow === 0 || dayParts(day.day).dow === 6;
const shortDay = (day: string, words: PlanWords): string => words.weekdaysShort[dayParts(day).dow] ?? dayParts(day).weekday.slice(0, 3);

/** The numbers over a week's page: the day the plan is made for (its count and free time), then the week's events, its busiest weekday and one with nothing on. */
function weekTiles(seen: readonly SeenDay[], today: SeenDay, options: RenderOptions, words: PlanWords): string[] {
  const tiles: string[] = [];
  const free = options.free === false ? undefined : longestFree(today.sorted);
  if (today.sorted.length > 0) {
    const note = overlapNote(today.sorted, today.pairs, words);
    tiles.push(`Stat(${q(words.labels.onToday)}, ${q(words.events(today.sorted.length))}${note === undefined ? "" : `, ${q(note)}`})`);
  }
  if (free !== undefined) {
    tiles.push(`Stat(${q(words.labels.free)}, ${q(words.lasting(free.to - free.from))}, ${q(words.range(clock(free.from), clock(free.to)))})`);
  }
  const events = seen.reduce((sum, each) => sum + each.sorted.length, 0);
  if (events === 0) {
    return tiles;
  }
  const clashes = seen.reduce((sum, each) => sum + each.pairs.length, 0);
  tiles.push(`Stat(${q(words.labels.events)}, ${q(String(events))}${clashes === 0 ? "" : `, ${q(words.overlaps(clashes))}`})`);
  const weekdays = seen.filter((each) => !isWeekend(each.day));
  const busiest = [...weekdays].sort((a, b) => b.sorted.length - a.sorted.length)[0];
  if (busiest !== undefined && busiest.sorted.length > 1) {
    tiles.push(`Stat(${q(words.labels.busiest)}, ${q(shortDay(busiest.day.day, words))}, ${q(words.events(busiest.sorted.length))})`);
  }
  const clear = weekdays.find((each) => each.sorted.length === 0);
  if (clear !== undefined) {
    tiles.push(`Stat(${q(words.labels.clear)}, ${q(shortDay(clear.day.day, words))}, ${q(words.nothingOn.toLowerCase())})`);
  }
  return tiles;
}

/** The week's table: a row for each day shown, with what is on, in the model's words when it gave some, and what code found. */
function weekTable(seen: readonly SeenDay[], words: PlanWords): string {
  const cut = (text: string): string => plainWords(text, PLAN_LIMITS.cell) ?? "";
  const rows = seen.slice(0, UI_LIMITS.tableRows).map(({ day, sorted, pairs }) => {
    const d = dayParts(day.day);
    const titles = sorted.slice(0, 2).map((event) => event.title);
    const rest = sorted.length - titles.length;
    const what = day.note ?? (sorted.length === 0 ? words.nothingOn : words.eventsOn(sorted.length, titles.join(", "), rest));
    const heads = [overlapNote(sorted, pairs, words), day.heads]
      .filter((each) => each !== undefined)
      .map(capital)
      .join(". ");
    return `[${q(words.dayCell(shortDay(day.day, words), d.number))}, ${q(cut(capital(what)))}, ${q(cut(heads))}]`;
  });
  return `Table(${list([`[${q(words.labels.dayCol)}, ${q(words.labels.whatsOn)}, ${q(words.labels.headsUp)}]`, ...rows])}, ${q(words.labels.theWeek)})`;
}

function renderWeek(plan: WeekPlan, options: RenderOptions): RenderedPlan {
  const words = planWords(options.language);
  const rows: string[] = [];
  const parts: string[] = [];
  const add = (name: string, statement: string): void => {
    rows.push(`${name} = ${statement}`);
    parts.push(name);
  };
  // every weekday has its row; a weekend day has one when it holds something
  const seen = plan.days.filter((day) => !isWeekend(day) || holdsSomething(day)).map(seenDay);
  // the day the plan is made for is laid out in full above the week, as a day's page is
  const today = seenDay(plan.days.find((day) => day.day === plan.today) ?? { day: plan.today, events: [] });
  const tiles = weekTiles(seen, today, options, words);
  if (tiles.length > 0) {
    add("s", `Stats(${list(tiles.slice(0, UI_LIMITS.stats))})`);
  }
  if (today.sorted.length > 0) {
    add("n", `Timeline(${list(today.sorted.slice(0, UI_LIMITS.timelineSteps).map((event, index) => stepOf(today.sorted, today.pairs, event, index, words)))})`);
  }
  if (plan.days.some(holdsSomething)) {
    add("t", weekTable(seen, words));
  }
  if (plan.top.length > 0) {
    add("k", `Checklist(${q(words.labels.thisWeek)}, ${list(plan.top.map(q))})`);
  }
  const heads = [...overlapHeads(today.sorted, today.pairs, words), ...plan.heads].slice(0, PLAN_LIMITS.heads);
  if (heads.length > 0) {
    add("h", headsLines(heads, words));
  }
  return { line: opening(plan, words), body: parts.length === 0 ? "" : [`root = Stack(${list(parts)})`, ...rows].join("\n") };
}

/** The message text for a plan: its words, then its block. */
export function planText(plan: Plan, options: RenderOptions = {}): string {
  return asText(renderPlan(plan, options));
}

// --- From the words of a look's run -----------------------------------------------------------------------------------------------

/** Words past this are not looked at: an input is at most `PLAN_LIMITS.input` letters, and a model that wrote a wall of text has not written one. */
export const READ_AT_MOST = PLAN_LIMITS.input * 2;
/** How many objects, earliest first, are tried as the plan: a plan comes first or nearly so, and a hostile run of braces gets no more work than this. */
const TRIED_AT_MOST = 16;

/** Where the string opening at `at` ends: just past its closing quote, or, when it does not close on its line, the end of that line (JSON strings hold no raw line end). */
function stringEnd(text: string, at: number): number {
  let end = at + 1;
  while (end < text.length && text[end] !== '"' && text[end] !== "\n") {
    end += text[end] === "\\" ? 2 : 1;
  }
  if (text[end] === '"') {
    return end + 1;
  }
  const lineEnd = text.indexOf("\n", at);
  return lineEnd === -1 ? text.length : lineEnd;
}

/** A closed object that could be an input: no longer than one can be, and opening on a key. */
const couldBePlan = (text: string, start: number, end: number): boolean => end - start <= READ_AT_MOST && /^\{\s*"/u.test(text.slice(start, start + 64));

/**
 * The spans of the JSON objects in `text` that could be a plan, in the order they open. One pass over the text: a string is skipped whole, and one that does
 * not close on its line leaves the rest of that line unread, so a stray quote costs a line and never another pass.
 */
function objectSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  const open: number[] = [];
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    if (char === '"') {
      at = stringEnd(text, at);
      continue;
    }
    if (char === "{") {
      open.push(at);
    } else if (char === "}") {
      const start = open.pop();
      if (start !== undefined && couldBePlan(text, start, at + 1)) {
        spans.push([start, at + 1]);
      }
    }
    at += 1;
  }
  return spans.sort((one, other) => one[0] - other[0]);
}

/**
 * The JSON objects in the words a run wrote, parsed, in the order they open: the earliest few, whatever the model wrote around them (a fence of any name,
 * a lead-in, nothing). A reader takes the first that reads as its input and shows none of the rest, so a slip in how the input was written costs the message
 * and never shows as code. Work is bounded by the text it looks at, whatever the words are.
 */
export function objectsIn(words: string): unknown[] {
  const text = words.slice(0, READ_AT_MOST);
  const found: unknown[] = [];
  for (const [start, end] of objectSpans(text).slice(0, TRIED_AT_MOST)) {
    try {
      found.push(JSON.parse(text.slice(start, end)));
    } catch {
      // not JSON: passed over for the next object
    }
  }
  return found;
}
