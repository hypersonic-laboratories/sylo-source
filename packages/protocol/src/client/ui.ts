// UI blocks in your Sylo's replies (docs/specs/client-protocol/v1.md, rules 265 to 276): a reply may lay out a comparison, choices, a place,
// a plan or numbers as a block of `sylo-ui`, a strict subset of OpenUI Lang 1.0, fenced inside the message's text. This module is the one
// reading of that format that the loop, the edge and every client share: it finds the blocks in a text, reads a block into typed nodes
// against the catalogue of ten components and four actions, repairs a block the model wrote badly into one that reads cleanly, and writes
// any block as plain text for a reader that can't draw it.
//
// The block is data, never code. The grammar has strings, numbers, `true`, `false`, `null`, arrays, component calls with positional
// arguments, references to other statements and the four actions; nothing in it is evaluated, and there is no expression, variable,
// operator, member access, object or comment for anyone to disable. Whatever fails a check falls back to text: a statement that doesn't
// parse is dropped, a component that doesn't pass becomes its plain text, and a block with no valid root becomes the plain text of all of
// it. Every limit is counted in Unicode code points, and every walk over a block is bounded, so a hostile block costs no more than a big one.

import type { Cap, Speech } from "./caps.ts";
import { CONNECT_ANY_MINOR, FARES_MINOR, HIDDEN, MAX_PAGE_SLUG, MAX_TEXT, noteSubjectKinds, ONBOARDING_MINOR, QUOTE_MINOR, UI_BLOCKS_MINOR } from "./frames.ts";

/** The fence's info string: a block opens with a line of three backticks and exactly this, and closes with a line of backticks. */
export const UI_FENCE = "sylo-ui";
const UI_FENCE_OPEN = `\`\`\`${UI_FENCE}`;
const UI_FENCE_CLOSE = "```";

/**
 * The other info strings a model writes a block under (it drops the `-ui`). A fence under one of them is a block only when its lines are
 * statements of the format (`readsAsBlock`), so code a person asks for in a fence of that name stays code; every block is committed under `UI_FENCE`.
 */
export const UI_FENCE_ALIASES: readonly string[] = Object.freeze(["sylo", "sylo_ui", "syloui", "ui", ""]);

/** The limits of a block (rule 267). A block over its size or statement count is read as text; a component over its limits becomes text. */
export const UI_LIMITS = Object.freeze({
  /** The block between its fences, in code points. */
  blockCodePoints: 6000,
  /** Its non-blank lines, each one statement. */
  statements: 40,
  /** How deeply components nest: the root `Stack` is 1, its children 2, their items 3. */
  depth: 4,
  /** Any text argument without a limit of its own. */
  text: 200,
  /** A title, a label, a name, and each short field of a flight or a stat. */
  title: 80,
  /** A URL, in `Link` and `@OpenUrl`. */
  url: 1000,
  /** The words `@Draft` puts in the composer. */
  draft: 1000,
  tableColumns: 6,
  /** Rows of a table below its header. */
  tableRows: 12,
  options: 6,
  buttons: 4,
  checklistItems: 12,
  timelineSteps: 12,
  stats: 4,
  chartPoints: 12,
  /** Flights in a `Fares`, stays in a `Stays`; a block over it is refused and the repair cuts to it, so that a fare listed by reference many times can't grow the block's text past a frame (rules 937 and 938). */
  picks: 12,
  /** Of those, how many a client draws as cards (rule 937); the rest are counted ("and 3 more"), never dropped. */
  picksShown: 6,
  /** The words of a `Quote` (rule 983): a whole email, message or note, line breaks kept. */
  quoteBody: 4000,
  /** A `Quote`'s fields, such as To and Subject. */
  quoteFields: 4,
  /** Spots in a `Map`, lettered A to F (rule 1098). */
  mapSpots: 6,
  /** A spot's address, in code points. */
  mapAddress: 200,
  /** A spot's note. */
  mapNote: 200,
  /** A spot's one line of facts, such as "Wine bar · $$ · till 11". */
  mapMeta: 80,
  /** The words on a spot's own button; the device's copy stands where there are none. */
  mapAsk: 40,
  /** A spot's phone number: characters, as written (rule 1099). */
  mapPhone: { min: 6, max: 20 },
  /** What a `Brief` holds: the items of a day, the hours of its strip, the days of a week, the dates of a month. */
  briefItems: 6,
  briefHours: 24,
  briefDays: 7,
  briefDates: 12,
  /** The one fact under an item's title, and a month's one line. */
  briefDetail: 100,
  /** The items of a `HeadsUp`, and the words of an act's button. */
  headsUpItems: 3,
  headsUpAct: 60,
});

/** The sky vocabulary of the weather card, which a brief draws its sky from. */
export const BRIEF_CONDITIONS = ["clear", "partly", "cloudy", "fog", "drizzle", "rain", "showers", "storm", "snow", "wind"] as const;
export type BriefCondition = (typeof BRIEF_CONDITIONS)[number];
/** What an item of the brief is, which sets its colour and glyph. */
export const BRIEF_KINDS = ["package", "calendar", "booking", "waiting", "travel", "bill", "other"] as const;
export type BriefKind = (typeof BRIEF_KINDS)[number];
/** Where Sylo learned an item: a mail, the calendar, or something it tracks; never the person's own notes. */
export const BRIEF_SOURCES = ["email", "calendar", "tracking"] as const;
export type BriefSource = (typeof BRIEF_SOURCES)[number];
export const BRIEF_MOTIFS = ["slow", "busy", "travel", "deadline", "social"] as const;
export type BriefMotif = (typeof BRIEF_MOTIFS)[number];
export const BRIEF_PERIODS = ["day", "week", "month"] as const;
export type BriefPeriod = (typeof BRIEF_PERIODS)[number];

/** What a `Quote` is a piece of (rule 983): the card names it and draws its fields above the words. Any other kind is refused, or read as a `doc`. */
export const uiQuoteKinds = ["email", "message", "note", "post", "doc"] as const;
export type UiQuoteKind = (typeof uiQuoteKinds)[number];

/** One field of a `Quote`: a label and its value, each on one line, such as To and the person it goes to. */
export interface UiQuoteField {
  readonly label: string;
  readonly value: string;
}

/** What a tap does (rule 269). A button or option written without an action sends its own label: `reply` with exactly those words. */
export type UiAction =
  | { readonly kind: "reply"; readonly text: string }
  | { readonly kind: "draft"; readonly text: string }
  | { readonly kind: "open"; readonly target: "page" | "thing"; readonly id: string }
  | { readonly kind: "open_url"; readonly url: string; readonly host: string };

export interface UiOption {
  readonly title: string;
  readonly detail?: string;
  readonly action: UiAction;
}

export interface UiStep {
  readonly when: string;
  readonly title: string;
  readonly detail?: string;
}

export interface UiStat {
  readonly label: string;
  readonly value: string;
  readonly change?: string;
}

export interface UiBriefItem {
  readonly kind: BriefKind;
  readonly title: string;
  readonly detail?: string;
  readonly source: BriefSource;
  /** When it matters, as shown ("7:00 pm", "Mon 16 Nov"). */
  readonly time?: string;
}

export interface UiBriefHour {
  readonly time: string;
  readonly condition: BriefCondition;
  readonly temp: number;
  readonly precip: number;
}

export interface UiBriefWeather {
  readonly condition: BriefCondition;
  readonly temp: number;
  readonly high: number;
  readonly low: number;
  /** 0 to 100. */
  readonly precip: number;
  readonly unit: "F" | "C";
  /** The sky is a night one: a moon and stars where the day has a sun. */
  readonly night: boolean;
  /** Every hour from now to midnight, so the strip scrolls across the day. */
  readonly hours: readonly UiBriefHour[];
}

export interface UiBriefDay {
  /** YYYY-MM-DD. */
  readonly date: string;
  readonly condition: BriefCondition;
  readonly high: number;
  readonly low: number;
  readonly precip: number;
  readonly items: readonly UiBriefItem[];
}

export interface UiBriefDate {
  readonly date: string;
  readonly kind: BriefKind;
  readonly title: string;
  readonly source: BriefSource;
}

export interface UiBriefTheme {
  readonly title: string;
  readonly motif: BriefMotif;
}

/** The day's, the week's or the month's brief, which code writes from what it read and a forecast; never the model's numbers. */
export type UiBrief =
  | {
      readonly period: "day";
      /** YYYY-MM-DD */
      readonly date: string;
      readonly place: string;
      readonly theme?: UiBriefTheme;
      readonly weather: UiBriefWeather;
      readonly items: readonly UiBriefItem[];
    }
  | {
      readonly period: "week";
      /** The first of the seven days, YYYY-MM-DD. */
      readonly date: string;
      readonly place: string;
      readonly theme?: UiBriefTheme;
      readonly days: readonly UiBriefDay[];
    }
  | {
      readonly period: "month";
      /** Today, YYYY-MM-DD, ringed on the calendar; the month is its. */
      readonly date: string;
      readonly place: string;
      readonly theme?: UiBriefTheme;
      readonly condition: BriefCondition;
      readonly summary: string;
      readonly dates: readonly UiBriefDate[];
    };

/** One button of a heads-up item: its label, and the words a tap sends as the person's own message (or the draft it opens). */
export interface UiHeadsUpAct {
  readonly label: string;
  readonly action: UiAction;
}

/** One thing that needs the person now: a Brief item's kind and source, its deadline in words, its suggested act and the way to let it go. */
export interface UiHeadsUpItem {
  readonly kind: BriefKind;
  readonly title: string;
  readonly detail?: string;
  readonly source: BriefSource;
  readonly time?: string;
  readonly act: UiHeadsUpAct;
  readonly later: UiHeadsUpAct;
}

/**
 * One flight the person can pick (rule 937): what a fare comparison needs at a glance. A tap sends `fareLabel`'s words as the person's message,
 * which picks it and nothing more: it books and pays nothing (rule 273).
 */
export interface UiFare {
  readonly airline: string;
  readonly from: string;
  readonly to: string;
  readonly departs: string;
  readonly arrives: string;
  readonly duration: string;
  readonly stops: string;
  readonly price: string;
  /** What the fare includes or lacks, such as a bag. */
  readonly note?: string;
  /** Where the price was found, such as Kayak or the airline's own site. */
  readonly source?: string;
  readonly action: UiAction;
}

/** One place to stay the person can pick (rule 938). A tap sends `stayLabel`'s words as the person's message. */
export interface UiStay {
  readonly name: string;
  readonly area: string;
  readonly price: string;
  readonly rating?: string;
  /** What matters about it: free cancellation, breakfast, the total. */
  readonly note?: string;
  readonly source?: string;
  readonly action: UiAction;
}

/** What a spot's button does: the words it puts in the composer, unsent (rule 1099). Never a reply, so a tap sends nothing. */
export type UiSpotAction = Extract<UiAction, { readonly kind: "draft" }>;

/** A place's pin: latitude and longitude. Written by code only, never by a model (rule 1098). */
export type UiPin = readonly [number, number];

/**
 * One place in a `Map` (rule 1099): lettered by its place in the list, A to F. `url`, `phone` and `book` are facts the model read; the device asks before
 * it opens or dials any of them. `at` is where code placed it, and a spot with none is listed with no pin.
 */
export interface UiSpot {
  readonly name: string;
  readonly address: string;
  readonly note?: string;
  readonly meta?: string;
  readonly url?: string;
  readonly phone?: string;
  readonly book?: string;
  readonly ask?: string;
  readonly action?: UiSpotAction;
  readonly at?: UiPin;
}

/** What the spots of a `Map` are near (rule 1100): the person's own place, or one they named. */
export interface UiAnchor {
  readonly name: string;
  readonly address: string;
  readonly at?: UiPin;
}

export interface UiButton {
  readonly label: string;
  readonly action: UiAction;
}

export interface UiStackNode {
  readonly type: "Stack";
  readonly children: readonly UiNode[];
}

/**
 * A component as read, with its arguments checked and named. `Text` is a component that didn't pass, drawn as its plain text; `Pending` is
 * one a block still being written refers to before its statement has arrived, drawn as a placeholder.
 */
export type UiNode =
  | UiStackNode
  | { readonly type: "Table"; readonly header: readonly string[]; readonly rows: readonly (readonly string[])[]; readonly caption?: string }
  | { readonly type: "Options"; readonly options: readonly UiOption[] }
  | { readonly type: "Place"; readonly name: string; readonly address: string; readonly note?: string }
  | {
      readonly type: "Flight";
      readonly airline: string;
      readonly number: string;
      readonly from: string;
      readonly to: string;
      readonly departs: string;
      readonly arrives: string;
      readonly price?: string;
    }
  | { readonly type: "Map"; readonly spots: readonly UiSpot[]; readonly title?: string; readonly anchor?: UiAnchor }
  | { readonly type: "Fares"; readonly fares: readonly UiFare[]; readonly title?: string }
  | { readonly type: "Stays"; readonly stays: readonly UiStay[]; readonly title?: string }
  | { readonly type: "Checklist"; readonly title: string; readonly items: readonly string[] }
  | { readonly type: "Timeline"; readonly steps: readonly UiStep[] }
  | { readonly type: "Stats"; readonly stats: readonly UiStat[] }
  | { readonly type: "Chart"; readonly kind: "bar" | "line"; readonly labels: readonly string[]; readonly values: readonly number[]; readonly title?: string }
  | { readonly type: "Link"; readonly url: string; readonly host: string; readonly title: string; readonly summary?: string }
  | { readonly type: "Buttons"; readonly buttons: readonly UiButton[] }
  // A written piece shown whole, never split into messages (rules 983 and 984). Its action, when it has one, opens or edits; it never sends.
  | {
      readonly type: "Quote";
      readonly kind: UiQuoteKind;
      readonly body: string;
      readonly fields: readonly UiQuoteField[];
      readonly action?: Exclude<UiAction, { readonly kind: "reply" }>;
    }
  // Two cards the device draws in its own words, whose taps are the app's own and never the block's (rules 291 to 293).
  | { readonly type: "Connect"; readonly provider: string }
  | { readonly type: "Import" }
  // The third guided-start card: where the person is based (capability `opening_place`), drawn by the device in its own words like the other two. Named PlaceAsk because `Place` is a spot.
  | { readonly type: "PlaceAsk" }
  // A card that opens the phone's own prompt for location or notifications on the person's tap (capability `permission_ask`), drawn by the device in its own words.
  | { readonly type: "PermissionAsk"; readonly what: UiPermission }
  // The day's, week's or month's brief, one card (capability `ui_brief`); it holds no action, so a tap on it sends and opens nothing.
  | { readonly type: "Brief"; readonly brief: UiBrief }
  // The heads-up: at most three things that need the person now, each with its act and a way to let it go (capability `ui_heads_up`); code writes it, never the model.
  | { readonly type: "HeadsUp"; readonly items: readonly UiHeadsUpItem[] }
  | { readonly type: "Text"; readonly text: string }
  | { readonly type: "Pending" };

/**
 * A block as a client draws it. `ui`: its root and what grew from it. `text`: nothing in it can be drawn, so it reads as this plain text.
 * `waiting`: a block still being written whose root hasn't arrived.
 */
export type UiReading = { readonly kind: "ui"; readonly root: UiStackNode } | { readonly kind: "text"; readonly text: string } | { readonly kind: "waiting" };

/** What the loop commits for a block (rule 271): a block that reads cleanly, or the plain text of one that can't be drawn at all. */
export type UiNormalized =
  | {
      readonly kind: "block";
      readonly body: string /** Components were dropped from the end of the root to fit, so the message says so. */;
      readonly trimmed?: true;
    }
  | { readonly kind: "text"; readonly text: string };

/** One fenced block in a message's text: from the start of its opening fence to the end of its closing one, or of the text while open. */
export interface UiBlockSpan {
  readonly start: number;
  readonly end: number;
  /** The lines between the fences. */
  readonly body: string;
  /** No closing fence yet: the block is still being written. */
  readonly open: boolean;
}

/** A block `scanUiBlocks` found, with how it was fenced. */
export interface UiFoundBlock extends UiBlockSpan {
  /** Written under an alias of `UI_FENCE` (`UI_FENCE_ALIASES`); every block is committed under `UI_FENCE`. */
  readonly aliased?: true;
}

/** One entry of the catalogue (rule 268): a component's signature, the minor it arrived in, and where it may stand. */
export interface UiComponentEntry {
  readonly name: string;
  readonly signature: string;
  readonly minor: number;
  /** The component it stands in, for an item; absent for a component that stands in a `Stack`. */
  readonly within?: string;
  /** The capability a connection must speak to be sent the component (`caps.ts`); without it the block is its plain text (rule 275). Absent: the minor alone gates it. */
  readonly cap?: Cap;
  readonly purpose: string;
}

/** The catalogue, in the order the format's page lists it. A later component adds an entry with its own minor (rule 275). */
export const uiComponents: readonly UiComponentEntry[] = Object.freeze([
  // biome-ignore lint/security/noSecrets: a signature, which only looks random.
  { name: "Stack", signature: "Stack(children)", minor: UI_BLOCKS_MINOR, purpose: "The root: its children one under another" },
  { name: "Table", signature: "Table(rows, caption?)", minor: UI_BLOCKS_MINOR, purpose: "A comparison; the first row is the header" },
  { name: "Options", signature: "Options([Option(title, detail?, action?)])", minor: UI_BLOCKS_MINOR, purpose: "Choices side by side" },
  { name: "Option", signature: "Option(title, detail?, action?)", minor: UI_BLOCKS_MINOR, within: "Options", purpose: "One choice" },
  { name: "Place", signature: "Place(name, address, note?)", minor: UI_BLOCKS_MINOR, purpose: "One place, opened in Maps on a tap" },
  {
    name: "Flight",
    signature: "Flight(airline, number, from, to, departs, arrives, price?)",
    minor: UI_BLOCKS_MINOR,
    purpose: "One flight, read-only",
  },
  {
    name: "Map",
    // biome-ignore lint/security/noSecrets: a signature, which only looks random.
    signature: "Map([Spot(…)], title?, anchor?)",
    minor: UI_BLOCKS_MINOR,
    cap: "ui_map",
    purpose: "2 to 6 real places near somewhere, pinned on a map (sylo ui show --component map)",
  },
  {
    name: "Spot",
    signature: "Spot(name, address, note?, meta?, url?, phone?, book?, ask?, action?)",
    minor: UI_BLOCKS_MINOR,
    cap: "ui_map",
    within: "Map",
    purpose: "One place: the street address as the page gave it; never coordinates",
  },
  {
    name: "Anchor",
    signature: "Anchor(name, address)",
    minor: UI_BLOCKS_MINOR,
    cap: "ui_map",
    within: "Map",
    purpose: "What the spots are near, when the person named it",
  },
  {
    name: "Fares",
    // biome-ignore lint/security/noSecrets: a signature, which only looks random.
    signature: "Fares([Fare(…)], title?)",
    minor: FARES_MINOR,
    purpose: "Flights to pick from (sylo ui show --component fares)",
  },
  {
    name: "Fare",
    signature: "Fare(airline, from, to, departs, arrives, duration, stops, price, note?, source?)",
    minor: FARES_MINOR,
    within: "Fares",
    purpose: "One flight: stops as Nonstop or 1 stop, note what the fare includes, source where the price is from",
  },
  {
    name: "Stays",
    // biome-ignore lint/security/noSecrets: a signature, which only looks random.
    signature: "Stays([Stay(…)], title?)",
    minor: FARES_MINOR,
    purpose: "Places to stay to pick from (sylo ui show --component stays)",
  },
  {
    name: "Stay",
    signature: "Stay(name, area, price, rating?, note?, source?)",
    minor: FARES_MINOR,
    within: "Stays",
    purpose: "One place to stay: price a night or in all, note the cancellation or what is included",
  },
  { name: "Checklist", signature: "Checklist(title, items)", minor: UI_BLOCKS_MINOR, purpose: "Steps, packing, to-dos" },
  { name: "Timeline", signature: "Timeline([Step(when, title, detail?)])", minor: UI_BLOCKS_MINOR, purpose: "A day's plan, an itinerary" },
  { name: "Step", signature: "Step(when, title, detail?)", minor: UI_BLOCKS_MINOR, within: "Timeline", purpose: "One point in a timeline" },
  { name: "Stats", signature: "Stats([Stat(label, value, change?)])", minor: UI_BLOCKS_MINOR, purpose: "Numbers that matter" },
  { name: "Stat", signature: "Stat(label, value, change?)", minor: UI_BLOCKS_MINOR, within: "Stats", purpose: "One number" },
  // biome-ignore lint/security/noSecrets: a signature, which only looks random.
  { name: "Chart", signature: 'Chart("bar"|"line", labels, values, title?)', minor: UI_BLOCKS_MINOR, purpose: "A trend or a split" },
  { name: "Link", signature: "Link(url, title, summary?)", minor: UI_BLOCKS_MINOR, purpose: "A page worth opening" },
  { name: "Buttons", signature: "Buttons([Button(label, action?)])", minor: UI_BLOCKS_MINOR, purpose: "Quick replies" },
  {
    name: "Quote",
    // biome-ignore lint/security/noSecrets: a signature, which only looks random.
    signature: 'Quote("email"|"message"|"note"|"post"|"doc", body, [[label, value]]?, action?)',
    minor: QUOTE_MINOR,
    purpose: "Words written for someone or to keep, whole on one card, its fields such as To and Subject above them",
  },
  { name: "Button", signature: "Button(label, action?)", minor: UI_BLOCKS_MINOR, within: "Buttons", purpose: "One quick reply" },
  {
    name: "Connect",
    // biome-ignore lint/security/noSecrets: a signature, which only looks random.
    signature: 'Connect("email"|"<app id>")',
    minor: ONBOARDING_MINOR,
    purpose: "The card that connects the person's email, or an app they have not connected (such as slack), drawn in the device's words",
  },
  {
    name: "Import",
    signature: "Import()",
    minor: ONBOARDING_MINOR,
    purpose: "The card that brings in what the person's other assistants remember, drawn in the device's words",
  },
  {
    name: "PlaceAsk",
    signature: "PlaceAsk()",
    minor: ONBOARDING_MINOR,
    cap: "opening_place",
    purpose: "The card that asks where the person is based, drawn in the device's words (lab only)",
  },
  {
    name: "PermissionAsk",
    // biome-ignore lint/security/noSecrets: a signature, which only looks random.
    signature: 'PermissionAsk("location"|"notifications")',
    minor: ONBOARDING_MINOR,
    cap: "permission_ask",
    purpose: "The card that opens the phone's own prompt for location or notifications when the person taps it, drawn in the device's words",
  },
  {
    name: "Brief",
    // biome-ignore lint/security/noSecrets: a signature, which only looks random.
    signature: 'Brief("day"|"week"|"month", date, place, [title, motif]?, weather?, rows)',
    minor: UI_BLOCKS_MINOR,
    cap: "ui_brief",
    purpose: "The day's, week's or month's brief on one card with its sky, written by code from a forecast and what Sylo read, never by the model",
  },
  {
    name: "HeadsUp",
    signature: "HeadsUp(rows)",
    minor: UI_BLOCKS_MINOR,
    cap: "ui_heads_up",
    purpose:
      "Up to three things that need the person now, each on a card with its suggested act and Not now, written by code from what Sylo read, never by the model",
  },
]);

/** The actions (rule 269), the only `@` calls a block may hold. */
export const uiActions: readonly { readonly name: string; readonly signature: string; readonly purpose: string }[] = Object.freeze([
  { name: "Reply", signature: "@Reply(label)", purpose: "Sends the label as the person's message, as no action does" },
  { name: "Draft", signature: '@Draft("text")', purpose: "Puts the text in the composer, unsent" },
  { name: "Open", signature: '@Open("page:<type>/<slug>"|"thing:<id>")', purpose: "Opens a page or a thing on the device" },
  { name: "OpenUrl", signature: '@OpenUrl("https://…")', purpose: "Opens a web page, after asking" },
]);

// Bounds of the reading itself, beyond the limits of the format: brackets and calls nested in one line, a name's length, what a root may
// grow to through its references, and how deep the grown tree may go. A block within them is far past every limit of the format, so they
// only ever stop a hostile one. What a root grows to is counted in the code points its expressions take written out (`weightOf`), so it
// may grow to no more than a block may be written in: every expression takes at least its weight of the block, so a root that reaches
// each statement once is never cut by the budget, however many cells its tables hold, and only a statement reached again and again (a
// block that would grow without end, or a table whose every cell is one long string) runs past it.
const MAX_LINE_NESTING = 12;
const MAX_NAME = 64;
const MAX_RESOLVED = UI_LIMITS.blockCodePoints;
const MAX_TREE_DEPTH = 16;
/** The plain text a component that didn't pass falls back to, at most. */
const MAX_FALLBACK = 1000;

type Gap = { readonly kind: "gap"; readonly reason: "missing" | "cycle" | "deep" | "budget" };

/** An expression as parsed, and after references are followed, where a reference that leads nowhere is a gap. */
type Expr =
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "number"; readonly value: number; readonly text: string }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "null" }
  | { readonly kind: "array"; readonly items: readonly Expr[] }
  | { readonly kind: "call"; readonly name: string; readonly args: readonly Expr[] }
  | { readonly kind: "action"; readonly name: string; readonly args: readonly Expr[] }
  | { readonly kind: "ref"; readonly name: string }
  | Gap;

const REFUSED: unique symbol = Symbol("refused");
type Refused = typeof REFUSED;

const codePoints = (text: string): number => [...text].length;

// --- The grammar: one statement a line -------------------------------------------------------------------------------------------------

interface Line {
  readonly text: string;
  at: number;
}

const IDENTIFIER = /[A-Za-z_][A-Za-z0-9_]*/y;
// An integer part of at most 15 digits and a fraction of at most 6, so every number reads back as written: no exponent, no leading zero.
const NUMBER = /-?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,6})?(?![0-9A-Za-z_.])/y;
const ESCAPES: ReadonlyMap<string, string> = new Map([
  ['"', '"'],
  ["\\", "\\"],
  ["n", "\n"],
]);
const KEYWORDS: ReadonlyMap<string, Expr> = new Map<string, Expr>([
  ["true", { kind: "boolean", value: true }],
  ["false", { kind: "boolean", value: false }],
  ["null", { kind: "null" }],
]);

function skipSpaces(line: Line): void {
  while (line.text[line.at] === " " || line.text[line.at] === "\t") {
    line.at += 1;
  }
}

function peek(line: Line): string | undefined {
  skipSpaces(line);
  return line.text[line.at];
}

function take(line: Line, char: string): boolean {
  if (peek(line) !== char) {
    return false;
  }
  line.at += 1;
  return true;
}

function matched(line: Line, pattern: RegExp): string | undefined {
  skipSpaces(line);
  pattern.lastIndex = line.at;
  const match = line.text.match(pattern);
  if (match === null) {
    return undefined;
  }
  line.at += match[0].length;
  return match[0];
}

/** A control character, U+0000 to U+001F and U+007F to U+009F as the protocol counts them, which a string may hold only as the escape `\n`. */
function isControl(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

function parseString(line: Line): Expr | Refused {
  line.at += 1;
  let value = "";
  for (let char = line.text[line.at]; char !== undefined; char = line.text[line.at]) {
    line.at += 1;
    if (char === '"') {
      return { kind: "string", value };
    }
    if (char === "\\") {
      const escaped = ESCAPES.get(line.text[line.at] ?? "");
      if (escaped === undefined) {
        return REFUSED;
      }
      value += escaped;
      line.at += 1;
    } else if (isControl(char)) {
      return REFUSED;
    } else {
      value += char;
    }
  }
  return REFUSED;
}

/** The items of an array or the arguments of a call, up to `close`; a trailing comma is taken. */
function parseList(line: Line, close: string, depth: number): Expr[] | Refused {
  const items: Expr[] = [];
  while (!take(line, close)) {
    const item = parseExpr(line, depth + 1);
    if (item === REFUSED) {
      return REFUSED;
    }
    items.push(item);
    if (!take(line, ",") && peek(line) !== close) {
      return REFUSED;
    }
  }
  return items;
}

function parseAction(line: Line, depth: number): Expr | Refused {
  line.at += 1;
  const name = matched(line, IDENTIFIER);
  const args = name !== undefined && take(line, "(") ? parseList(line, ")", depth) : REFUSED;
  return name === undefined || args === REFUSED ? REFUSED : { kind: "action", name, args };
}

function parseName(line: Line, depth: number): Expr | Refused {
  const name = matched(line, IDENTIFIER);
  if (name === undefined) {
    return REFUSED;
  }
  const keyword = KEYWORDS.get(name);
  if (keyword !== undefined) {
    return keyword;
  }
  if (!take(line, "(")) {
    return name.length <= MAX_NAME ? { kind: "ref", name } : REFUSED;
  }
  const args = parseList(line, ")", depth);
  return args === REFUSED ? REFUSED : { kind: "call", name, args };
}

function parseExpr(line: Line, depth: number): Expr | Refused {
  if (depth > MAX_LINE_NESTING) {
    return REFUSED;
  }
  const next = peek(line);
  if (next === '"') {
    return parseString(line);
  }
  if (next === "[") {
    line.at += 1;
    const items = parseList(line, "]", depth);
    return items === REFUSED ? REFUSED : { kind: "array", items };
  }
  if (next === "@") {
    return parseAction(line, depth);
  }
  if (next === "-" || (next !== undefined && next >= "0" && next <= "9")) {
    const text = matched(line, NUMBER);
    return text === undefined ? REFUSED : { kind: "number", value: Number(text), text };
  }
  return parseName(line, depth);
}

/** One line as a statement, `name = expression` and nothing after it, or undefined when it isn't one. */
function parseStatement(text: string): { readonly name: string; readonly value: Expr } | undefined {
  const line: Line = { text, at: 0 };
  const name = matched(line, IDENTIFIER);
  if (name === undefined || name.length > MAX_NAME || KEYWORDS.has(name) || !take(line, "=")) {
    return undefined;
  }
  const value = parseExpr(line, 0);
  skipSpaces(line);
  return value !== REFUSED && line.at === text.length ? { name, value } : undefined;
}

interface Scan {
  /** Each statement by name, the later of two with one name winning, in the order of the lines that wrote them. */
  readonly statements: ReadonlyMap<string, Expr>;
  /** Non-blank lines. */
  readonly lines: number;
  /** Non-blank lines that aren't statements, or whose statement a later one of the same name replaced. */
  readonly refused: number;
}

/** A block's statements. A block still being written leaves out its last line, which may be half-written (rule 272). */
function scan(body: string, open: boolean): Scan {
  const lines = body.split("\n");
  if (open) {
    lines.pop();
  }
  const statements = new Map<string, Expr>();
  let count = 0;
  let refused = 0;
  for (const raw of lines) {
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (text.trim() === "") {
      continue;
    }
    count += 1;
    const statement = parseStatement(text);
    if (statement === undefined) {
      refused += 1;
      continue;
    }
    refused += statements.delete(statement.name) ? 1 : 0;
    statements.set(statement.name, statement.value);
  }
  return { statements, lines: count, refused };
}

// --- Following references -------------------------------------------------------------------------------------------------------------

interface Resolving {
  readonly statements: ReadonlyMap<string, Expr>;
  /** The statements being followed, so a reference back to one is a cycle. */
  readonly within: Set<string>;
  /** Every statement reached. */
  readonly reached: Set<string>;
  budget: number;
  shares?: boolean;
}

/** The code points an expression takes in a block, at the least: a reference is one, and what it leads to is charged where it is followed. */
function weightOf(expr: Expr): number {
  switch (expr.kind) {
    case "string":
      return codePoints(expr.value) + 2;
    case "number":
      return expr.text.length;
    case "array":
      return 2;
    case "call":
    case "action":
      return expr.name.length + 2;
    default:
      return 1;
  }
}

function resolveExpr(expr: Expr, context: Resolving, depth: number): Expr {
  if (context.budget <= 0) {
    return { kind: "gap", reason: "budget" };
  }
  if (depth > MAX_TREE_DEPTH) {
    return { kind: "gap", reason: "deep" };
  }
  context.budget -= weightOf(expr);
  switch (expr.kind) {
    case "ref":
      return resolveRef(expr.name, context, depth);
    case "array":
      return { kind: "array", items: expr.items.map((item) => resolveExpr(item, context, depth + 1)) };
    case "call":
    case "action":
      return { kind: expr.kind, name: expr.name, args: resolveArgs(expr.args, context, depth + 1) };
    default:
      return expr;
  }
}

/** Whether an argument is a list as written or leads to one through references. */
function isListed(expr: Expr, statements: ReadonlyMap<string, Expr>): boolean {
  let current = expr;
  for (let step = 0; current.kind === "ref" && step <= MAX_TREE_DEPTH; step += 1) {
    const next = statements.get(current.name);
    if (next === undefined) {
      return false;
    }
    current = next;
  }
  return current.kind === "array";
}

/**
 * A call's arguments, followed. The room is spent on the single values first and on the lists after. In the first pass of `resolved` a list
 * takes the whole room; only in the second pass, run when the first ran out, is a list held to its share of what is left. A list that runs
 * the room out (one long string listed again and again) is then cut where it stands, and neither the argument after it (a caption, a title)
 * nor the list after it is lost to it: the component's own count limit cuts the list, as on any block.
 */
function resolveArgs(args: readonly Expr[], context: Resolving, depth: number): Expr[] {
  const followed = new Array<Expr>(args.length);
  const lists: number[] = [];
  args.forEach((arg, index) => {
    if (isListed(arg, context.statements)) {
      lists.push(index);
    } else {
      followed[index] = resolveExpr(arg, context, depth);
    }
  });
  if (context.shares !== true) {
    for (const index of lists) {
      followed[index] = resolveExpr(args[index] as Expr, context, depth);
    }
    return followed;
  }
  lists.forEach((index, position) => {
    const left = context.budget;
    const share = Math.floor(left / (lists.length - position));
    context.budget = share;
    followed[index] = resolveExpr(args[index] as Expr, context, depth);
    context.budget = left - (share - context.budget);
  });
  return followed;
}

function resolveRef(name: string, context: Resolving, depth: number): Expr {
  const value = context.statements.get(name);
  if (value === undefined) {
    return { kind: "gap", reason: "missing" };
  }
  if (context.within.has(name)) {
    return { kind: "gap", reason: "cycle" };
  }
  context.within.add(name);
  context.reached.add(name);
  const expr = resolveExpr(value, context, depth);
  context.within.delete(name);
  return expr;
}

/** A statement's expression with every reference followed, and the statements it reached. */
function resolved(statements: ReadonlyMap<string, Expr>, name: string): { readonly expr: Expr; readonly reached: ReadonlySet<string> } {
  const context: Resolving = { statements, within: new Set(), reached: new Set(), budget: MAX_RESOLVED };
  const plain = resolveRef(name, context, 0);
  if (!hasGap(plain, "budget")) {
    return { expr: plain, reached: context.reached };
  }
  const shared: Resolving = { statements, within: new Set(), reached: new Set(), budget: MAX_RESOLVED, shares: true };
  return { expr: resolveRef(name, shared, 0), reached: shared.reached };
}

function hasGap(expr: Expr, reason: Gap["reason"]): boolean {
  switch (expr.kind) {
    case "gap":
      return expr.reason === reason;
    case "array":
      return expr.items.some((item) => hasGap(item, reason));
    case "call":
    case "action":
      return expr.args.some((arg) => hasGap(arg, reason));
    default:
      return false;
  }
}

// --- Checking against the catalogue ---------------------------------------------------------------------------------------------------

/**
 * One reading of a block. `strict` is a client's (rule 270): anything that fails makes its component text. `repair` is the loop's (rule
 * 271): it cuts what runs past a limit and drops what fails, and says whether it changed anything in `dirty`.
 */
interface Pass {
  readonly mode: "strict" | "repair";
  readonly open: boolean;
  dirty: boolean;
}

/** In `repair`, notes the change and goes on; in `strict`, says to refuse. */
function repairs(pass: Pass): boolean {
  if (pass.mode === "strict") {
    return false;
  }
  pass.dirty = true;
  return true;
}

function cut(text: string, max: number): string {
  const points = [...text];
  return points.length <= max ? text : `${points.slice(0, max - 1).join("")}…`;
}

/** Text of at most `max` code points, from a string or, where `numbers` allows, a number as written. */
function textOf(expr: Expr | undefined, max: number, pass: Pass, numbers = false): string | Refused {
  let value: string;
  if (expr?.kind === "string") {
    value = expr.value;
  } else if (numbers && expr?.kind === "number") {
    value = expr.text;
  } else {
    return REFUSED;
  }
  if (codePoints(value) <= max) {
    return value;
  }
  return repairs(pass) ? cut(value, max) : REFUSED;
}

/** Text that holds more than spaces: a title, a label, a name. */
function wordsOf(expr: Expr | undefined, max: number, pass: Pass, numbers = false): string | Refused {
  const text = textOf(expr, max, pass, numbers);
  return text === REFUSED || text.trim() === "" ? REFUSED : text;
}

/** An optional argument: absent, or `null` to skip it, is undefined. */
function optional<T>(expr: Expr | undefined, read: (present: Expr) => T | Refused): T | undefined | Refused {
  return expr === undefined || expr.kind === "null" ? undefined : read(expr);
}

/** The arguments in their places, `total` of them, the first `required` present. Extra arguments are unknown ones: refused, or dropped. */
function argsOf(args: readonly Expr[], required: number, total: number, pass: Pass): readonly (Expr | undefined)[] | Refused {
  if (args.length < required || (args.length > total && !repairs(pass))) {
    return REFUSED;
  }
  return Array.from({ length: total }, (_, index) => args[index]);
}

/** A list of 1 to `max` items, each read by `read`. One that fails is refused, or dropped; past `max` is refused, or cut. */
function listOf<T>(items: readonly Expr[] | undefined, max: number, pass: Pass, read: (item: Expr) => T | Refused): T[] | Refused {
  if (items === undefined) {
    return REFUSED;
  }
  const values: T[] = [];
  for (const item of items) {
    const value = read(item);
    if (value !== REFUSED) {
      values.push(value);
    } else if (!repairs(pass)) {
      return REFUSED;
    }
  }
  if (values.length > max && !repairs(pass)) {
    return REFUSED;
  }
  return values.length === 0 ? REFUSED : values.slice(0, max);
}

const itemsOf = (expr: Expr | undefined): readonly Expr[] | undefined => (expr?.kind === "array" ? expr.items : undefined);

/** The arguments of an item component, `name`, at `depth`. */
function itemArgs(expr: Expr, name: string, depth: number): readonly Expr[] | undefined {
  return expr.kind === "call" && expr.name === name && depth <= UI_LIMITS.depth ? expr.args : undefined;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const THING_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** `page:<type>/<slug>` or `thing:<id>`, as `@Open` names what it opens on the device. */
function openAction(route: string): UiAction | Refused {
  if (route.startsWith("thing:")) {
    const id = route.slice("thing:".length);
    return THING_ID.test(id) ? { kind: "open", target: "thing", id } : REFUSED;
  }
  if (!route.startsWith("page:")) {
    return REFUSED;
  }
  const id = route.slice("page:".length);
  const [type = "", slug = "", ...rest] = id.split("/");
  const known = (noteSubjectKinds as readonly string[]).includes(type);
  return known && rest.length === 0 && slug.length <= MAX_PAGE_SLUG && SLUG.test(slug) ? { kind: "open", target: "page", id } : REFUSED;
}

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TOP_LABEL = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/**
 * The host of a URL a block may open (rule 269), lower-cased, or undefined when it may not: `https:` only, printable ASCII with no
 * backslash, no credentials and no port, and a host that is a domain name, never an IP address in any of its spellings (a domain's last
 * label is letters, so `127.0.0.1`, `0x7f.1` and `2130706433` all fail) and never a single label like `localhost`.
 */
export function uiUrlHost(url: string): string | undefined {
  if (url.length > UI_LIMITS.url || !/^[\x21-\x7e]+$/.test(url) || url.includes("\\") || !url.startsWith("https://")) {
    return undefined;
  }
  const rest = url.slice("https://".length);
  const end = rest.search(/[/?#]/);
  const host = (end < 0 ? rest : rest.slice(0, end)).toLowerCase();
  const labels = host.split(".");
  const top = labels.at(-1) ?? "";
  const valid = host.length <= 253 && labels.length >= 2 && labels.every((label) => DOMAIN_LABEL.test(label)) && TOP_LABEL.test(top);
  return valid ? host : undefined;
}

/** The action of an item whose visible words are `label`: `@Reply` only with exactly those words, so nothing hidden is ever sent. */
function actionOf(expr: Expr, label: string): UiAction | Refused {
  const text = expr.kind === "action" && expr.args.length === 1 && expr.args[0]?.kind === "string" ? expr.args[0].value : undefined;
  if (expr.kind !== "action" || text === undefined) {
    return REFUSED;
  }
  switch (expr.name) {
    case "Reply":
      return text === label ? { kind: "reply", text } : REFUSED;
    case "Draft":
      return text.trim() !== "" && codePoints(text) <= UI_LIMITS.draft ? { kind: "draft", text } : REFUSED;
    case "Open":
      return openAction(text);
    case "OpenUrl": {
      const host = uiUrlHost(text);
      return host === undefined ? REFUSED : { kind: "open_url", url: text, host };
    }
    default:
      return REFUSED;
  }
}

/** An item's action, its own label's reply when it has none. A bad one is refused, or, in `repair`, dropped for the label's reply. */
function tapOf(expr: Expr | undefined, label: string, pass: Pass): UiAction | Refused {
  const reply: UiAction = { kind: "reply", text: label };
  const action = optional(expr, (present) => actionOf(present, label));
  if (action !== REFUSED) {
    return action ?? reply;
  }
  return repairs(pass) ? reply : REFUSED;
}

function readOption(expr: Expr, depth: number, pass: Pass): UiOption | Refused {
  const args = argsOf(itemArgs(expr, "Option", depth) ?? [], 1, 3, pass);
  if (args === REFUSED) {
    return REFUSED;
  }
  // the title is what a tap sends: one line the person can see (rule 937)
  const title = lineOf(args[0], UI_LIMITS.title, pass);
  const detail = optional(args[1], (present) => textOf(present, UI_LIMITS.text, pass));
  if (title === REFUSED || detail === REFUSED) {
    return REFUSED;
  }
  const action = tapOf(args[2], title, pass);
  return action === REFUSED ? REFUSED : { title, ...(detail === undefined ? {} : { detail }), action };
}

/** The words a tap on a fare sends (rule 937): the airline, the time, the route and the price, so the next turn knows which was picked. */
export function fareLabel(fare: Pick<UiFare, "airline" | "from" | "to" | "departs" | "price">): string {
  return `The ${fare.airline} flight at ${fare.departs}, ${fare.from} to ${fare.to}, ${fare.price}`;
}

/** The words a tap on a stay sends (rule 938). */
export function stayLabel(stay: Pick<UiStay, "name" | "price">): string {
  return `The hotel room at ${stay.name}, ${stay.price}`;
}

/**
 * What a field a pick's words are built from never holds (rule 937): a line break, another control character, a line or paragraph separator,
 * or an invisible format character (the repo's `HIDDEN`: tag characters, bidirectional overrides, zero-width spaces, the byte order mark),
 * none of which the person sees on the card or in their own message, and all of which the next turn would read as theirs.
 */
const NOT_ONE_LINE = new RegExp(`\\p{Cc}|\\p{Zl}|\\p{Zp}|${HIDDEN.source}`, "gu");
const LINE_BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
/** The zero-width joiner and non-joiner join characters in a word (Persian, the Indic scripts, emoji), so one stands between two; two in a row, or one at an end, join nothing. */
const JOINER_RUNS = /[\u200C\u200D]{2,}/gu;
const JOINERS_AT_ENDS = /^[\u200C\u200D]+|[\u200C\u200D]+$/gu;

/** The field as one line: each run of line breaks and control characters becomes a space, invisible format characters go, and so do joiners that join nothing. */
function oneLine(words: string): string {
  return words.replace(LINE_BREAKS, " ").replace(NOT_ONE_LINE, "").replace(JOINER_RUNS, "").replace(JOINERS_AT_ENDS, "");
}

/**
 * Words on one line: a line break, control character or invisible format character in them is refused, and in repair each run of line breaks
 * becomes a space and the invisible characters are dropped.
 */
function lineOf(expr: Expr | undefined, max: number, pass: Pass, numbers = false): string | Refused {
  const words = wordsOf(expr, max, pass, numbers);
  if (words === REFUSED) {
    return words;
  }
  const folded = oneLine(words);
  if (folded === words) {
    return words;
  }
  if (!repairs(pass)) {
    return REFUSED;
  }
  return folded.trim() === "" ? REFUSED : folded.trim();
}

/**
 * How much of each field of a pick a card shows (rule 937), in code points: the words a tap sends are built from these fields, and a field
 * longer than its place on the card would be sent in full but shown cut. A code is an airport's or a city's short name.
 */
const FIELD_MAX = Object.freeze({ code: 12, time: 12, duration: 20, stops: 40, price: 48, airline: 40 });

/** A short field of a pick: a time, a code, a price, a duration, a word or two, on one line, of at most `max` code points. */
function shortOf(expr: Expr | undefined, pass: Pass, max: number = UI_LIMITS.title): string | Refused {
  return lineOf(expr, max, pass, true);
}

function readFare(expr: Expr, depth: number, pass: Pass): UiFare | Refused {
  const args = argsOf(itemArgs(expr, "Fare", depth) ?? [], 8, 10, pass);
  if (args === REFUSED) {
    return REFUSED;
  }
  const fields: string[] = [];
  const maxes = [FIELD_MAX.airline, FIELD_MAX.code, FIELD_MAX.code, FIELD_MAX.time, FIELD_MAX.time, FIELD_MAX.duration, FIELD_MAX.stops, FIELD_MAX.price];
  for (const [index, field] of args.slice(0, 8).entries()) {
    const words = shortOf(field, pass, maxes[index]);
    if (words === REFUSED) {
      return REFUSED;
    }
    fields.push(words);
  }
  const note = optional(args[8], (present) => textOf(present, UI_LIMITS.title, pass));
  const source = optional(args[9], (present) => shortOf(present, pass));
  if (note === REFUSED || source === REFUSED) {
    return REFUSED;
  }
  const [airline = "", from = "", to = "", departs = "", arrives = "", duration = "", stops = "", price = ""] = fields;
  const fare = { airline, from, to, departs, arrives, duration, stops, price };
  return {
    ...fare,
    ...(note === undefined || note.trim() === "" ? {} : { note }),
    ...(source === undefined ? {} : { source }),
    action: { kind: "reply", text: fareLabel(fare) },
  };
}

function readStay(expr: Expr, depth: number, pass: Pass): UiStay | Refused {
  const args = argsOf(itemArgs(expr, "Stay", depth) ?? [], 3, 6, pass);
  if (args === REFUSED) {
    return REFUSED;
  }
  const name = lineOf(args[0], UI_LIMITS.title, pass);
  const area = lineOf(args[1], UI_LIMITS.title, pass);
  const price = shortOf(args[2], pass, FIELD_MAX.price);
  const rating = optional(args[3], (present) => shortOf(present, pass));
  const note = optional(args[4], (present) => textOf(present, UI_LIMITS.title, pass));
  const source = optional(args[5], (present) => shortOf(present, pass));
  if (name === REFUSED || area === REFUSED || price === REFUSED || rating === REFUSED || note === REFUSED || source === REFUSED) {
    return REFUSED;
  }
  return {
    name,
    area,
    price,
    ...(rating === undefined ? {} : { rating }),
    ...(note === undefined || note.trim() === "" ? {} : { note }),
    ...(source === undefined ? {} : { source }),
    action: { kind: "reply", text: stayLabel({ name, price }) },
  };
}

function readStep(expr: Expr, depth: number, pass: Pass): UiStep | Refused {
  const args = argsOf(itemArgs(expr, "Step", depth) ?? [], 2, 3, pass);
  if (args === REFUSED) {
    return REFUSED;
  }
  const when = wordsOf(args[0], UI_LIMITS.title, pass, true);
  const title = wordsOf(args[1], UI_LIMITS.title, pass);
  const detail = optional(args[2], (present) => textOf(present, UI_LIMITS.text, pass));
  if (when === REFUSED || title === REFUSED || detail === REFUSED) {
    return REFUSED;
  }
  return { when, title, ...(detail === undefined ? {} : { detail }) };
}

function readStat(expr: Expr, depth: number, pass: Pass): UiStat | Refused {
  const args = argsOf(itemArgs(expr, "Stat", depth) ?? [], 2, 3, pass);
  if (args === REFUSED) {
    return REFUSED;
  }
  const label = wordsOf(args[0], UI_LIMITS.title, pass);
  const value = wordsOf(args[1], UI_LIMITS.title, pass, true);
  const change = optional(args[2], (present) => wordsOf(present, UI_LIMITS.title, pass, true));
  if (label === REFUSED || value === REFUSED || change === REFUSED) {
    return REFUSED;
  }
  return { label, value, ...(change === undefined ? {} : { change }) };
}

function readButton(expr: Expr, depth: number, pass: Pass): UiButton | Refused {
  const args = argsOf(itemArgs(expr, "Button", depth) ?? [], 1, 2, pass);
  if (args === REFUSED) {
    return REFUSED;
  }
  const label = lineOf(args[0], UI_LIMITS.title, pass);
  if (label === REFUSED) {
    return REFUSED;
  }
  const action = tapOf(args[1], label, pass);
  return action === REFUSED ? REFUSED : { label, action };
}

/** A row of a table: cells of text or numbers as written, at most `max` of them. */
function cellsOf(expr: Expr | undefined, max: number, pass: Pass): string[] | Refused {
  const items = itemsOf(expr);
  if (items === undefined || items.length === 0 || (items.length > max && !repairs(pass))) {
    return REFUSED;
  }
  const cells: string[] = [];
  for (const item of items.slice(0, max)) {
    const cell = textOf(item, UI_LIMITS.text, pass, true);
    if (cell === REFUSED) {
      return REFUSED;
    }
    cells.push(cell);
  }
  return cells;
}

type Check = (args: readonly Expr[], depth: number, pass: Pass) => UiNode | Refused;

const checkTable: Check = (given, _depth, pass) => {
  // The title first and the rows after (`Table("Birthdays", [...])`) is the order a model reaches for; a repair puts the rows first, as the grammar has it.
  const [first, second] = given;
  const args = given.length === 2 && first?.kind === "string" && second?.kind === "array" && repairs(pass) ? [second, first] : given;
  const shaped = argsOf(args, 1, 2, pass);
  if (shaped === REFUSED) {
    return REFUSED;
  }
  const caption = optional(shaped[1], (present) => wordsOf(present, UI_LIMITS.title, pass));
  const [headExpr, ...bodyExprs] = itemsOf(shaped[0]) ?? [];
  const header = cellsOf(headExpr, UI_LIMITS.tableColumns, pass);
  if (caption === REFUSED || header === REFUSED) {
    return REFUSED;
  }
  const rows = listOf(bodyExprs, UI_LIMITS.tableRows, pass, (row) => {
    const cells = cellsOf(row, header.length, pass);
    return cells === REFUSED ? REFUSED : header.map((_, index) => cells[index] ?? "");
  });
  return rows === REFUSED ? REFUSED : { type: "Table", header, rows, ...(caption === undefined ? {} : { caption }) };
};

const checkOptions: Check = (args, depth, pass) => {
  const shaped = argsOf(args, 1, 1, pass);
  const options = shaped === REFUSED ? REFUSED : listOf(itemsOf(shaped[0]), UI_LIMITS.options, pass, (item) => readOption(item, depth + 1, pass));
  return options === REFUSED ? REFUSED : { type: "Options", options };
};

const checkPlace: Check = (args, _depth, pass) => {
  const shaped = argsOf(args, 2, 3, pass);
  if (shaped === REFUSED) {
    return REFUSED;
  }
  const name = wordsOf(shaped[0], UI_LIMITS.title, pass);
  const address = wordsOf(shaped[1], UI_LIMITS.text, pass);
  const note = optional(shaped[2], (present) => textOf(present, UI_LIMITS.text, pass));
  if (name === REFUSED || address === REFUSED || note === REFUSED) {
    return REFUSED;
  }
  return { type: "Place", name, address, ...(note === undefined ? {} : { note }) };
};

/** A phone number as a person writes one: digits, `+`, `-`, brackets and spaces (rule 1099). The device builds `tel:` itself, after asking. */
const PHONE = /^[0-9+\-() ]+$/u;

/** A field a spot may leave out: one that fails is refused, or, in `repair`, dropped on its own so the rest of the spot stays. */
function spotField<T>(expr: Expr | undefined, pass: Pass, read: (present: Expr) => T | Refused): T | undefined | Refused {
  const value = optional(expr, read);
  return value === REFUSED && repairs(pass) ? undefined : value;
}

function pinOf(expr: Expr): UiPin | Refused {
  if (expr.kind !== "array" || expr.items.length !== 2) {
    return REFUSED;
  }
  const [lat, lng] = expr.items;
  const inRange = lat?.kind === "number" && lng?.kind === "number" && Math.abs(lat.value) <= 90 && Math.abs(lng.value) <= 180;
  return inRange ? [lat.value, lng.value] : REFUSED;
}

function actionOfSpot(expr: Expr): UiSpotAction | Refused {
  const action = actionOf(expr, "");
  return action !== REFUSED && action.kind === "draft" ? action : REFUSED;
}

/** The fields of a spot it may leave out, each read as `spotField` does: the facts a model read (a page, a number, a booking page), the words of its own button and the pin code placed. */
function readSpotExtras(args: readonly (Expr | undefined)[], pass: Pass): Pick<UiSpot, "url" | "phone" | "book" | "ask" | "action" | "at"> | Refused {
  const link = (present: Expr) => (present.kind === "string" && uiUrlHost(present.value) !== undefined ? present.value : REFUSED);
  const url = spotField(args[4], pass, link);
  const phone = spotField(args[5], pass, (present) => {
    const words = present.kind === "string" ? present.value : "";
    const long = words.length >= UI_LIMITS.mapPhone.min && words.length <= UI_LIMITS.mapPhone.max;
    return long && PHONE.test(words) && /[0-9]{5}/u.test(words.replace(/[^0-9]/gu, "")) ? words : REFUSED;
  });
  const book = spotField(args[6], pass, link);
  const ask = spotField(args[7], pass, (present) => lineOf(present, UI_LIMITS.mapAsk, pass));
  const action = spotField(args[8], pass, actionOfSpot);
  const at = spotField(args[9], pass, pinOf);
  if (url === REFUSED || phone === REFUSED || book === REFUSED || ask === REFUSED || action === REFUSED || at === REFUSED) {
    return REFUSED;
  }
  return {
    ...(url === undefined ? {} : { url }),
    ...(phone === undefined ? {} : { phone }),
    ...(book === undefined ? {} : { book }),
    ...(ask === undefined ? {} : { ask }),
    ...(action === undefined ? {} : { action }),
    ...(at === undefined ? {} : { at }),
  };
}

/** What a spot's call is: `Spot(...)`, or, in the repair alone, the `Place(...)` a model writes in a list of places (rule 271). */
function spotCall(expr: Expr, depth: number, pass: Pass): readonly Expr[] | undefined {
  const spot = itemArgs(expr, "Spot", depth);
  return spot ?? (expr.kind === "call" && expr.name === "Place" && repairs(pass) ? itemArgs(expr, "Place", depth) : undefined);
}

function readSpot(expr: Expr, depth: number, pass: Pass): UiSpot | Refused {
  const args = argsOf(spotCall(expr, depth, pass) ?? [], 2, 10, pass);
  if (args === REFUSED) {
    return REFUSED;
  }
  const name = lineOf(args[0], UI_LIMITS.title, pass);
  const address = lineOf(args[1], UI_LIMITS.mapAddress, pass);
  const note = optional(args[2], (present) => textOf(present, UI_LIMITS.mapNote, pass));
  const meta = optional(args[3], (present) => lineOf(present, UI_LIMITS.mapMeta, pass));
  const extras = readSpotExtras(args, pass);
  if (name === REFUSED || address === REFUSED || note === REFUSED || meta === REFUSED || extras === REFUSED) {
    return REFUSED;
  }
  return {
    name,
    address,
    ...(note === undefined || note.trim() === "" ? {} : { note }),
    ...(meta === undefined ? {} : { meta }),
    ...extras,
  };
}

function readAnchor(expr: Expr, depth: number, pass: Pass): UiAnchor | Refused {
  const args = argsOf(itemArgs(expr, "Anchor", depth) ?? [], 2, 3, pass);
  if (args === REFUSED) {
    return REFUSED;
  }
  const name = lineOf(args[0], UI_LIMITS.title, pass);
  const address = lineOf(args[1], UI_LIMITS.mapAddress, pass);
  const at = spotField(args[2], pass, pinOf);
  if (name === REFUSED || address === REFUSED || at === REFUSED) {
    return REFUSED;
  }
  return { name, address, ...(at === undefined ? {} : { at }) };
}

const STREET_WORDS: Readonly<Record<string, string>> = { street: "st", avenue: "ave", road: "rd", boulevard: "blvd", drive: "dr", lane: "ln", place: "pl" };

/** A name or a street line compared loosely: case, accents and punctuation aside, and a street's common word written one way ("Street" is "St"). */
function placeKey(text: string): string {
  const words = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u);
  return words
    .filter((word) => word !== "")
    .map((word) => STREET_WORDS[word] ?? word)
    .join(" ");
}

/** Whether a spot is the anchor itself: the same name, or the same numbered street line (what comes before the address's first comma). */
function isAnchor(spot: UiSpot, anchor: UiAnchor): boolean {
  const street = (address: string) => placeKey(address.split(",")[0] ?? "");
  const name = placeKey(anchor.name);
  const line = street(anchor.address);
  return (name !== "" && placeKey(spot.name) === name) || (/\d/u.test(line) && street(spot.address) === line);
}

const checkMap: Check = (args, depth, pass) => {
  const shaped = argsOf(args, 1, 3, pass);
  if (shaped === REFUSED) {
    return REFUSED;
  }
  const title = optional(shaped[1], (present) => wordsOf(present, UI_LIMITS.title, pass));
  const anchor = spotField(shaped[2], pass, (present) => readAnchor(present, depth + 1, pass));
  const listed = listOf(itemsOf(shaped[0]), UI_LIMITS.mapSpots, pass, (item) => readSpot(item, depth + 1, pass));
  if (listed === REFUSED || title === REFUSED || anchor === REFUSED) {
    return REFUSED;
  }
  // The anchor is where the spots are near, never one of them (rule 1100): the repair drops a spot that is the anchor, or, when every spot is, the anchor.
  const others = anchor === undefined ? listed : listed.filter((spot) => !isAnchor(spot, anchor));
  const dropped = others.length < listed.length && repairs(pass);
  const spots = dropped && others.length > 0 ? others : listed;
  const near = dropped && others.length === 0 ? undefined : anchor;
  return { type: "Map", spots, ...(title === undefined ? {} : { title }), ...(near === undefined ? {} : { anchor: near }) };
};

const checkFlight: Check = (args, _depth, pass) => {
  const shaped = argsOf(args, 6, 7, pass);
  if (shaped === REFUSED) {
    return REFUSED;
  }
  const fields: string[] = [];
  for (const field of shaped.slice(0, 6)) {
    const words = wordsOf(field, UI_LIMITS.title, pass, true);
    if (words === REFUSED) {
      return REFUSED;
    }
    fields.push(words);
  }
  const price = optional(shaped[6], (present) => wordsOf(present, UI_LIMITS.title, pass, true));
  const [airline = "", number = "", from = "", to = "", departs = "", arrives = ""] = fields;
  return price === REFUSED ? REFUSED : { type: "Flight", airline, number, from, to, departs, arrives, ...(price === undefined ? {} : { price }) };
};

/** The first amount in a price: its digits (thousands commas allowed) and the pence after them, if any. A price in another style (a decimal comma, no digits) has none. */
const AMOUNT_IN_PRICE = /(?<![\d,.])(?:\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?(?!\d)|\d+(?:\.\d{1,2})?(?![\d,.]*\d))/u;

/**
 * The prices of one list written in one format (rule 937 and 938): when some have pence and some are whole ("£435.54" beside "£419"), each whole
 * one is written with its pence ("£419.00"), the same value, so a list never mixes the two and no price is rounded or changed. Undefined when the
 * list is already in one format, has a price this can't read as an amount (a decimal comma, no digits), or has fewer than two prices.
 */
function onePriceFormat(prices: readonly string[]): string[] | undefined {
  if (prices.length < 2) {
    return undefined;
  }
  const found = prices.map((price) => AMOUNT_IN_PRICE.exec(price));
  const withPence = found.filter((match) => match?.[0].includes(".") === true).length;
  if (found.some((match) => match === null) || withPence === 0 || withPence === found.length) {
    return undefined;
  }
  return prices.map((price, at) => {
    const match = found[at];
    return match === null || match === undefined || match[0].includes(".")
      ? price
      : `${price.slice(0, match.index + match[0].length)}.00${price.slice(match.index + match[0].length)}`;
  });
}

function withFarePrice(fare: UiFare, price: string): UiFare {
  return price === fare.price ? fare : { ...fare, price, action: { kind: "reply", text: fareLabel({ ...fare, price }) } };
}

function withStayPrice(stay: UiStay, price: string): UiStay {
  return price === stay.price ? stay : { ...stay, price, action: { kind: "reply", text: stayLabel({ ...stay, price }) } };
}

const checkFares: Check = (args, depth, pass) => {
  const shaped = argsOf(args, 1, 2, pass);
  if (shaped === REFUSED) {
    return REFUSED;
  }
  const title = optional(shaped[1], (present) => wordsOf(present, UI_LIMITS.title, pass));
  const read = listOf(itemsOf(shaped[0]), UI_LIMITS.picks, pass, (item) => readFare(item, depth + 1, pass));
  if (read === REFUSED || title === REFUSED) {
    return REFUSED;
  }
  const prices = onePriceFormat(read.map((fare) => fare.price));
  const fares = prices === undefined || pass.mode === "strict" ? read : read.map((fare, at) => withFarePrice(fare, prices[at] ?? fare.price));
  pass.dirty ||= fares !== read;
  return { type: "Fares", fares, ...(title === undefined ? {} : { title }) };
};

const checkStays: Check = (args, depth, pass) => {
  const shaped = argsOf(args, 1, 2, pass);
  if (shaped === REFUSED) {
    return REFUSED;
  }
  const title = optional(shaped[1], (present) => wordsOf(present, UI_LIMITS.title, pass));
  const read = listOf(itemsOf(shaped[0]), UI_LIMITS.picks, pass, (item) => readStay(item, depth + 1, pass));
  if (read === REFUSED || title === REFUSED) {
    return REFUSED;
  }
  const prices = onePriceFormat(read.map((stay) => stay.price));
  const stays = prices === undefined || pass.mode === "strict" ? read : read.map((stay, at) => withStayPrice(stay, prices[at] ?? stay.price));
  pass.dirty ||= stays !== read;
  return { type: "Stays", stays, ...(title === undefined ? {} : { title }) };
};

const checkChecklist: Check = (args, _depth, pass) => {
  const shaped = argsOf(args, 2, 2, pass);
  if (shaped === REFUSED) {
    return REFUSED;
  }
  const title = wordsOf(shaped[0], UI_LIMITS.title, pass);
  const items = listOf(itemsOf(shaped[1]), UI_LIMITS.checklistItems, pass, (item) => wordsOf(item, UI_LIMITS.text, pass));
  return title === REFUSED || items === REFUSED ? REFUSED : { type: "Checklist", title, items };
};

const checkTimeline: Check = (args, depth, pass) => {
  const shaped = argsOf(args, 1, 1, pass);
  const steps = shaped === REFUSED ? REFUSED : listOf(itemsOf(shaped[0]), UI_LIMITS.timelineSteps, pass, (item) => readStep(item, depth + 1, pass));
  return steps === REFUSED ? REFUSED : { type: "Timeline", steps };
};

const checkStats: Check = (args, depth, pass) => {
  const shaped = argsOf(args, 1, 1, pass);
  const stats = shaped === REFUSED ? REFUSED : listOf(itemsOf(shaped[0]), UI_LIMITS.stats, pass, (item) => readStat(item, depth + 1, pass));
  return stats === REFUSED ? REFUSED : { type: "Stats", stats };
};

const chartKinds: ReadonlyMap<string, "bar" | "line"> = new Map([
  ["bar", "bar"],
  ["line", "line"],
]);

const checkChart: Check = (args, _depth, pass) => {
  const shaped = argsOf(args, 3, 4, pass);
  if (shaped === REFUSED) {
    return REFUSED;
  }
  const kind = shaped[0]?.kind === "string" ? chartKinds.get(shaped[0].value) : undefined;
  const labels = listOf(itemsOf(shaped[1]), UI_LIMITS.chartPoints, pass, (item) => wordsOf(item, UI_LIMITS.title, pass, true));
  const values = listOf(itemsOf(shaped[2]), UI_LIMITS.chartPoints, pass, (item) => (item.kind === "number" ? item.value : REFUSED));
  const title = optional(shaped[3], (present) => wordsOf(present, UI_LIMITS.title, pass));
  if (kind === undefined || labels === REFUSED || values === REFUSED || title === REFUSED) {
    return REFUSED;
  }
  const points = Math.min(labels.length, values.length);
  if (labels.length !== values.length && !repairs(pass)) {
    return REFUSED;
  }
  return { type: "Chart", kind, labels: labels.slice(0, points), values: values.slice(0, points), ...(title === undefined ? {} : { title }) };
};

const checkLink: Check = (args, _depth, pass) => {
  const shaped = argsOf(args, 2, 3, pass);
  if (shaped === REFUSED) {
    return REFUSED;
  }
  const url = shaped[0]?.kind === "string" ? shaped[0].value : "";
  const host = uiUrlHost(url);
  const title = wordsOf(shaped[1], UI_LIMITS.title, pass);
  const summary = optional(shaped[2], (present) => textOf(present, UI_LIMITS.text, pass));
  if (host === undefined || title === REFUSED || summary === REFUSED) {
    return REFUSED;
  }
  return { type: "Link", url, host, title, ...(summary === undefined ? {} : { summary }) };
};

const checkButtons: Check = (args, depth, pass) => {
  const shaped = argsOf(args, 1, 1, pass);
  const buttons = shaped === REFUSED ? REFUSED : listOf(itemsOf(shaped[0]), UI_LIMITS.buttons, pass, (item) => readButton(item, depth + 1, pass));
  return buttons === REFUSED ? REFUSED : { type: "Buttons", buttons };
};

const HIDDEN_ALL = new RegExp(HIDDEN.source, "gu");
const SEPARATORS = /[\p{Zl}\p{Zp}]/gu;

/**
 * A written piece's words (rule 983), line breaks kept: an invisible format character (`HIDDEN`: bidirectional overrides, zero-width spaces, tag
 * characters) would make the card show other words than Copy gives, so it is refused, and in repair a line or paragraph separator becomes a line
 * break and the rest are dropped. The joiners stay: they join emoji and the letters of some scripts.
 */
function pieceOf(expr: Expr | undefined, max: number, pass: Pass): string | Refused {
  const words = wordsOf(expr, max, pass);
  if (words === REFUSED) {
    return words;
  }
  const clean = words.replace(SEPARATORS, "\n").replace(HIDDEN_ALL, "");
  if (clean === words) {
    return words;
  }
  if (!repairs(pass)) {
    return REFUSED;
  }
  return clean.trim() === "" ? REFUSED : clean;
}

const quoteKinds: ReadonlySet<string> = new Set(uiQuoteKinds);

/** A field of a quote: `[label, value]`, each one line. */
function readQuoteField(expr: Expr, pass: Pass): UiQuoteField | Refused {
  const pair = itemsOf(expr);
  if (pair === undefined || pair.length !== 2) {
    return REFUSED;
  }
  const label = lineOf(pair[0], UI_LIMITS.title, pass);
  const value = lineOf(pair[1], UI_LIMITS.text, pass, true);
  return label === REFUSED || value === REFUSED ? REFUSED : { label, value };
}

const checkQuote: Check = (args, _depth, pass) => {
  const shaped = argsOf(args, 2, 4, pass);
  if (shaped === REFUSED) {
    return REFUSED;
  }
  const written = shaped[0]?.kind === "string" ? shaped[0].value : "";
  const known = quoteKinds.has(written) ? (written as UiQuoteKind) : undefined;
  // a kind the catalogue doesn't name is a document in repair, so the words still show whole
  const kind = known ?? (repairs(pass) ? "doc" : undefined);
  const body = pieceOf(shaped[1], UI_LIMITS.quoteBody, pass);
  const fields = optional(shaped[2], (present) => {
    const items = itemsOf(present);
    return items !== undefined && items.length === 0 ? [] : listOf(items, UI_LIMITS.quoteFields, pass, (item) => readQuoteField(item, pass));
  });
  const tapped = optional(shaped[3], (present) => actionOf(present, ""));
  // a quote sends nothing: a reply as its action is refused, or dropped in repair, as one that doesn't read is
  const sends = tapped === REFUSED || tapped?.kind === "reply";
  const dropped = sends && repairs(pass) ? undefined : REFUSED;
  const action = sends ? dropped : tapped;
  if (kind === undefined || body === REFUSED || fields === REFUSED || action === REFUSED) {
    return REFUSED;
  }
  return { type: "Quote", kind, body, fields: fields ?? [], ...(action === undefined ? {} : { action }) };
};

/** What a Connect card names (rule 291): the person's email, or the id of an app they connect, a lower case slug such as `slack` or `google-calendar`. */
const CONNECT_APP = /^[a-z][a-z0-9-]{1,31}$/u;

const checkConnect: Check = (args, _depth, pass) => {
  const shaped = argsOf(args, 1, 1, pass);
  const named = shaped === REFUSED || shaped[0]?.kind !== "string" ? undefined : shaped[0].value;
  return named === undefined || !CONNECT_APP.test(named) ? REFUSED : { type: "Connect", provider: named };
};

/** How an app is spelled in words where the id alone reads badly; any other id is its words capitalized ("google-calendar" is "Google Calendar"). */
const CONNECT_NAMES: ReadonlyMap<string, string> = new Map([
  ["github", "GitHub"],
  ["onedrive", "OneDrive"],
  ["email", "your email"],
  ["gmail", "Gmail"],
]);

/** A level a connected account can be raised to from the chat: drafts, or acting for the person (sending, adding or changing). */
export type AllowLevel = "draft" | "act";

/** The name of a card that raises a connected app's level (rule 291): `allow-`, the app's id and the level, such as `allow-gmail-act`. */
const ALLOW_CARD = /^allow-([a-z][a-z0-9-]*)-(draft|act)$/u;

/** The Connect card's name for raising `app` to `level`, or undefined where it would not be a card's name (rule 291). */
export function allowCardName(app: string, level: AllowLevel): string | undefined {
  const name = `allow-${app}-${level}`;
  return CONNECT_APP.test(name) && allowCardOf(name)?.app === app ? name : undefined;
}

/** The app and level a Connect card's name raises, or undefined when it names an app to connect. */
export function allowCardOf(name: string): { readonly app: string; readonly level: AllowLevel } | undefined {
  const found = name.match(ALLOW_CARD);
  const app = found?.[1];
  const level = found?.[2];
  return app === undefined || (level !== "draft" && level !== "act") ? undefined : { app, level };
}

/** What a reader who can't draw a card that raises an app's level is told (rule 275): what to turn on, and where. */
function allowText(app: string, level: AllowLevel): string {
  const name = connectName(app);
  const what = level === "draft" ? "write drafts" : "send and make changes";
  return `Let your Sylo ${what} in ${name}: Settings → Connectors → ${name} → Permissions.`;
}

/** The words a card of `provider` goes by: what a reader who can't draw it is told to connect (rule 275). */
export function connectName(provider: string): string {
  return (
    CONNECT_NAMES.get(provider) ??
    provider
      .split("-")
      .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
      .join(" ")
  );
}

/** A Connect card's plain text (rule 275): the app to connect, or what to turn on for one connected. */
function connectText(provider: string): string {
  const allow = allowCardOf(provider);
  return allow === undefined ? `Connect ${connectName(provider)} in Settings → Connectors.` : allowText(allow.app, allow.level);
}

// --- Brief ------------------------------------------------------------------------------------------------------------------------------

/** A real calendar day, YYYY-MM-DD, as a brief names its dates. */
function briefDay(expr: Expr | undefined): string | Refused {
  if (expr?.kind !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(expr.value)) {
    return REFUSED;
  }
  const at = new Date(`${expr.value}T00:00:00Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== expr.value ? REFUSED : expr.value;
}

/** A whole number from `min` to `max`: one past them is refused, or in repair clamped. */
function briefNumber(expr: Expr | undefined, min: number, max: number, pass: Pass): number | Refused {
  if (expr?.kind !== "number" || !Number.isFinite(expr.value)) {
    return REFUSED;
  }
  const value = Math.round(expr.value);
  if (value >= min && value <= max) {
    return value;
  }
  return repairs(pass) ? Math.min(max, Math.max(min, value)) : REFUSED;
}

function briefWord<T extends string>(expr: Expr | undefined, allowed: readonly T[]): T | Refused {
  const found = expr?.kind === "string" ? allowed.find((word) => word === expr.value) : undefined;
  return found ?? REFUSED;
}

const TEMPS = [-100, 150] as const;

function readBriefItem(expr: Expr, pass: Pass): UiBriefItem | Refused {
  const args = expr.kind === "array" ? argsOf(expr.items, 4, 5, pass) : REFUSED;
  if (args === REFUSED) {
    return REFUSED;
  }
  const kind = briefWord(args[0], BRIEF_KINDS);
  const title = lineOf(args[1], UI_LIMITS.title, pass);
  const detail = optional(args[2], (present) => lineOf(present, UI_LIMITS.briefDetail, pass));
  const source = briefWord(args[3], BRIEF_SOURCES);
  const time = optional(args[4], (present) => shortOf(present, pass));
  if (kind === REFUSED || title === REFUSED || detail === REFUSED || source === REFUSED || time === REFUSED) {
    return REFUSED;
  }
  return { kind, title, ...(detail === undefined ? {} : { detail }), source, ...(time === undefined ? {} : { time }) };
}

/** The items of a day: none is allowed (a quiet day), where a list elsewhere needs one. */
function briefItems(expr: Expr | undefined, pass: Pass): UiBriefItem[] | Refused {
  const items = itemsOf(expr);
  if (items === undefined) {
    return REFUSED;
  }
  if (items.length === 0) {
    return [];
  }
  return listOf(items, UI_LIMITS.briefItems, pass, (item) => readBriefItem(item, pass));
}

function readBriefHour(expr: Expr, pass: Pass): UiBriefHour | Refused {
  const args = expr.kind === "array" ? argsOf(expr.items, 4, 4, pass) : REFUSED;
  if (args === REFUSED) {
    return REFUSED;
  }
  const time = shortOf(args[0], pass);
  const condition = briefWord(args[1], BRIEF_CONDITIONS);
  const temp = briefNumber(args[2], ...TEMPS, pass);
  const precip = briefNumber(args[3], 0, 100, pass);
  return time === REFUSED || condition === REFUSED || temp === REFUSED || precip === REFUSED ? REFUSED : { time, condition, temp, precip };
}

function readBriefWeather(expr: Expr | undefined, pass: Pass): UiBriefWeather | Refused {
  const args = expr?.kind === "array" ? argsOf(expr.items, 8, 8, pass) : REFUSED;
  if (args === REFUSED) {
    return REFUSED;
  }
  const condition = briefWord(args[0], BRIEF_CONDITIONS);
  const [temp, high, low] = [briefNumber(args[1], ...TEMPS, pass), briefNumber(args[2], ...TEMPS, pass), briefNumber(args[3], ...TEMPS, pass)];
  const precip = briefNumber(args[4], 0, 100, pass);
  const unit = briefWord(args[5], ["F", "C"] as const);
  const night = args[6]?.kind === "boolean" ? args[6].value : REFUSED;
  const hours = listOf(itemsOf(args[7]), UI_LIMITS.briefHours, pass, (hour) => readBriefHour(hour, pass));
  if ([condition, temp, high, low, precip, unit, night, hours].includes(REFUSED)) {
    return REFUSED;
  }
  return { condition, temp, high, low, precip, unit, night, hours } as UiBriefWeather;
}

function readBriefDay(expr: Expr, pass: Pass): UiBriefDay | Refused {
  const args = expr.kind === "array" ? argsOf(expr.items, 6, 6, pass) : REFUSED;
  if (args === REFUSED) {
    return REFUSED;
  }
  const date = briefDay(args[0]);
  const condition = briefWord(args[1], BRIEF_CONDITIONS);
  const [high, low] = [briefNumber(args[2], ...TEMPS, pass), briefNumber(args[3], ...TEMPS, pass)];
  const precip = briefNumber(args[4], 0, 100, pass);
  const items = briefItems(args[5], pass);
  if ([date, condition, high, low, precip, items].includes(REFUSED)) {
    return REFUSED;
  }
  return { date, condition, high, low, precip, items } as UiBriefDay;
}

function readBriefDate(expr: Expr, pass: Pass): UiBriefDate | Refused {
  const args = expr.kind === "array" ? argsOf(expr.items, 4, 4, pass) : REFUSED;
  if (args === REFUSED) {
    return REFUSED;
  }
  const date = briefDay(args[0]);
  const kind = briefWord(args[1], BRIEF_KINDS);
  const title = lineOf(args[2], UI_LIMITS.title, pass);
  const source = briefWord(args[3], BRIEF_SOURCES);
  return date === REFUSED || kind === REFUSED || title === REFUSED || source === REFUSED ? REFUSED : { date, kind, title, source };
}

/** The theme of a brief: a title and a motif from the card's list. */
function readBriefTheme(present: Expr, pass: Pass): UiBriefTheme | Refused {
  const pair = present.kind === "array" ? argsOf(present.items, 2, 2, pass) : REFUSED;
  const title = pair === REFUSED ? REFUSED : lineOf(pair[0], UI_LIMITS.title, pass);
  const motif = pair === REFUSED ? REFUSED : briefWord(pair[1], BRIEF_MOTIFS);
  return title === REFUSED || motif === REFUSED ? REFUSED : { title, motif };
}

type BriefHead = { readonly date: string; readonly place: string; readonly theme?: UiBriefTheme };

function checkDayBrief(args: readonly (Expr | undefined)[], head: BriefHead, pass: Pass): UiNode | Refused {
  const weather = readBriefWeather(args[4], pass);
  const items = briefItems(args[5], pass);
  return weather === REFUSED || items === REFUSED ? REFUSED : { type: "Brief", brief: { period: "day", ...head, weather, items } };
}

function checkWeekBrief(args: readonly (Expr | undefined)[], head: BriefHead, pass: Pass): UiNode | Refused {
  const days = listOf(itemsOf(args[5]), UI_LIMITS.briefDays, pass, (day) => readBriefDay(day, pass));
  return days === REFUSED ? REFUSED : { type: "Brief", brief: { period: "week", ...head, days } };
}

function checkMonthBrief(args: readonly (Expr | undefined)[], head: BriefHead, pass: Pass): UiNode | Refused {
  const sky = args[4]?.kind === "array" ? argsOf(args[4].items, 2, 2, pass) : REFUSED;
  const condition = sky === REFUSED ? REFUSED : briefWord(sky[0], BRIEF_CONDITIONS);
  const summary = sky === REFUSED ? REFUSED : lineOf(sky[1], UI_LIMITS.briefDetail, pass);
  const dates = itemsOf(args[5])?.length === 0 ? [] : listOf(itemsOf(args[5]), UI_LIMITS.briefDates, pass, (each) => readBriefDate(each, pass));
  return condition === REFUSED || summary === REFUSED || dates === REFUSED
    ? REFUSED
    : { type: "Brief", brief: { period: "month", ...head, condition, summary, dates } };
}

const checkBrief: Check = (given, _depth, pass) => {
  const args = argsOf(given, 6, 6, pass);
  if (args === REFUSED) {
    return REFUSED;
  }
  const period = briefWord(args[0], BRIEF_PERIODS);
  const date = briefDay(args[1]);
  const place = lineOf(args[2], UI_LIMITS.title, pass);
  const themed = optional(args[3], (present) => readBriefTheme(present, pass));
  if (period === REFUSED || date === REFUSED || place === REFUSED || themed === REFUSED) {
    return REFUSED;
  }
  const head: BriefHead = { date, place, ...(themed === undefined ? {} : { theme: themed }) };
  if (period === "day") {
    return checkDayBrief(args, head, pass);
  }
  return period === "week" ? checkWeekBrief(args, head, pass) : checkMonthBrief(args, head, pass);
};

const briefWords = (items: readonly (string | undefined)[]): string => writeArgs(items);
const writeNumber = (value: number): string => String(value);

function writeBriefItem(item: UiBriefItem): string {
  return writeList([
    writeString(item.kind),
    writeString(item.title),
    optionalString(item.detail) ?? "null",
    writeString(item.source),
    optionalString(item.time) ?? "null",
  ]);
}

/** A brief as the expression of its component, the form `checkBrief` reads. */
function writeBrief(brief: UiBrief): string {
  const theme = brief.theme === undefined ? undefined : writeList([writeString(brief.theme.title), writeString(brief.theme.motif)]);
  const head = [writeString(brief.period), writeString(brief.date), writeString(brief.place), theme];
  if (brief.period === "day") {
    const w = brief.weather;
    const hours = writeList(w.hours.map((h) => writeList([writeString(h.time), writeString(h.condition), writeNumber(h.temp), writeNumber(h.precip)])));
    const weather = writeList([writeString(w.condition), ...[w.temp, w.high, w.low, w.precip].map(writeNumber), writeString(w.unit), String(w.night), hours]);
    return `Brief(${briefWords([...head, weather, writeList(brief.items.map(writeBriefItem))])})`;
  }
  if (brief.period === "week") {
    const days = brief.days.map((d) =>
      writeList([writeString(d.date), writeString(d.condition), ...[d.high, d.low, d.precip].map(writeNumber), writeList(d.items.map(writeBriefItem))]),
    );
    return `Brief(${briefWords([...head, "null", writeList(days)])})`;
  }
  const dates = brief.dates.map((d) => writeList([writeString(d.date), writeString(d.kind), writeString(d.title), writeString(d.source)]));
  return `Brief(${briefWords([...head, writeList([writeString(brief.condition), writeString(brief.summary)]), writeList(dates)])})`;
}

/** The block of a brief: the one statement a client draws from, which the loop writes and never the model. */
export function briefBlock(brief: UiBrief): string {
  return `root = Stack([c1])\nc1 = ${writeBrief(brief)}`;
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** A day as words, in English: "Saturday 14 Nov". */
function dayWords(date: string, long = true): string {
  const at = new Date(`${date}T00:00:00Z`);
  const weekday = WEEKDAY_NAMES[at.getUTCDay()] ?? "";
  return `${long ? weekday : weekday.slice(0, 3)} ${at.getUTCDate()} ${(MONTH_NAMES[at.getUTCMonth()] ?? "").slice(0, 3)}`;
}

// --- HeadsUp ----------------------------------------------------------------------------------------------------------------------------

/** An act of a heads-up item: `[label, words a tap sends]`, or `[label, "draft", words]` for words put in the composer. */
function readHeadsUpAct(expr: Expr | undefined, pass: Pass): UiHeadsUpAct | Refused {
  const args = expr?.kind === "array" ? argsOf(expr.items, 2, 3, pass) : REFUSED;
  if (args === REFUSED) {
    return REFUSED;
  }
  const label = lineOf(args[0], UI_LIMITS.headsUpAct, pass);
  const words = lineOf(args[1], UI_LIMITS.title, pass);
  if (label === REFUSED || words === REFUSED) {
    return REFUSED;
  }
  return { label, action: { kind: "reply", text: words } };
}

function readHeadsUpItem(expr: Expr, pass: Pass): UiHeadsUpItem | Refused {
  const args = expr.kind === "array" ? argsOf(expr.items, 7, 7, pass) : REFUSED;
  if (args === REFUSED) {
    return REFUSED;
  }
  const kind = briefWord(args[0], BRIEF_KINDS);
  const title = lineOf(args[1], UI_LIMITS.title, pass);
  const detail = optional(args[2], (present) => lineOf(present, UI_LIMITS.briefDetail, pass));
  const source = briefWord(args[3], BRIEF_SOURCES);
  const time = optional(args[4], (present) => shortOf(present, pass));
  const act = readHeadsUpAct(args[5], pass);
  const later = readHeadsUpAct(args[6], pass);
  if ([kind, title, detail, source, time, act, later].includes(REFUSED)) {
    return REFUSED;
  }
  return { kind, title, ...(detail === undefined ? {} : { detail }), source, ...(time === undefined ? {} : { time }), act, later } as UiHeadsUpItem;
}

const checkHeadsUp: Check = (given, _depth, pass) => {
  const args = argsOf(given, 1, 1, pass);
  const items = args === REFUSED ? undefined : itemsOf(args[0]);
  if (items === undefined || items.length === 0) {
    return REFUSED;
  }
  const read = listOf(items, UI_LIMITS.headsUpItems, pass, (item) => readHeadsUpItem(item, pass));
  return read === REFUSED ? REFUSED : { type: "HeadsUp", items: read };
};

function writeHeadsUpAct(act: UiHeadsUpAct): string {
  return writeList([writeString(act.label), writeString(act.action.kind === "reply" ? act.action.text : act.label)]);
}

function writeHeadsUp(items: readonly UiHeadsUpItem[]): string {
  const rows = items.map((item) =>
    writeList([
      writeString(item.kind),
      writeString(item.title),
      optionalString(item.detail) ?? "null",
      writeString(item.source),
      optionalString(item.time) ?? "null",
      writeHeadsUpAct(item.act),
      writeHeadsUpAct(item.later),
    ]),
  );
  return `HeadsUp(${writeList(rows)})`;
}

/** The block of a heads-up: the one statement a client draws from, which the loop writes and never the model. */
export function headsUpBlock(items: readonly UiHeadsUpItem[]): string {
  return `root = Stack([c1])\nc1 = ${writeHeadsUp(items)}`;
}

/** What a reader who cannot draw a heads-up is told: one line a thing, its detail and its deadline. */
const headsUpLines = (items: readonly UiHeadsUpItem[]): string[] =>
  items.map((item) => `- ${withDetail(item.title, item.detail)}${item.time === undefined ? "" : ` (${item.time})`}`);

const briefItemText = (item: UiBriefItem): string => `• ${withDetail(item.title, item.detail)}${item.time === undefined ? "" : ` (${item.time})`}`;

/** What a reader who cannot draw a brief is told: the day, the weather in a line, and each item. Everything in it is a figure or a line the card shows. */
function briefLines(brief: UiBrief): string[] {
  const where = brief.place === "" ? "" : ` in ${brief.place}`;
  const theme = brief.theme === undefined ? [] : [brief.theme.title];
  if (brief.period === "day") {
    const w = brief.weather;
    const sky = `${w.temp}°${w.unit}, ${w.condition}; high ${w.high}°, low ${w.low}°, ${w.precip}% chance of precipitation`;
    return [`${dayWords(brief.date)}${where}`, ...theme, sky, ...brief.items.map(briefItemText)];
  }
  if (brief.period === "week") {
    const days = brief.days.flatMap((day) => [
      `${dayWords(day.date, false)}: ${day.condition}, ${day.high}°/${day.low}°, ${day.precip}% chance of precipitation`,
      ...day.items.map(briefItemText),
    ]);
    return [`The week of ${dayWords(brief.date)}${where}`, ...theme, ...days];
  }
  const at = new Date(`${brief.date}T00:00:00Z`);
  return [
    `${MONTH_NAMES[at.getUTCMonth()] ?? ""} ${at.getUTCFullYear()}${where}`,
    ...theme,
    brief.summary,
    ...brief.dates.map((each) => `• ${dayWords(each.date, false)}: ${each.title}`),
  ];
}

const checkImport: Check = (args, _depth, pass) => (argsOf(args, 0, 0, pass) === REFUSED ? REFUSED : { type: "Import" });

const checkPlaceAsk: Check = (args, _depth, pass) => (argsOf(args, 0, 0, pass) === REFUSED ? REFUSED : { type: "PlaceAsk" });

/** What a PermissionAsk card asks the phone for. */
export const UI_PERMISSIONS = ["location", "notifications"] as const;
export type UiPermission = (typeof UI_PERMISSIONS)[number];

/** What a connection that cannot draw the PermissionAsk card reads in its place. */
const permissionAskText = (what: UiPermission): string => `You can turn on ${what} in Settings.`;

const checkPermissionAsk: Check = (args, _depth, pass) => {
  const shaped = argsOf(args, 1, 1, pass);
  const arg = shaped === REFUSED ? undefined : shaped[0];
  const named = arg?.kind !== "string" ? undefined : UI_PERMISSIONS.find((each) => each === arg.value);
  return named === undefined ? REFUSED : { type: "PermissionAsk", what: named };
};

const checkStack: Check = (args, depth, pass) => {
  const shaped = argsOf(args, 1, 1, pass);
  const items = shaped === REFUSED ? undefined : itemsOf(shaped[0]);
  if (items === undefined) {
    return REFUSED;
  }
  const children: UiNode[] = [];
  for (const item of items) {
    const child = readComponent(item, depth + 1, pass);
    if (child !== undefined) {
      children.push(child);
    }
  }
  return children.length === 0 && !pass.open ? REFUSED : { type: "Stack", children };
};

/** The components that stand in a `Stack`, by name. Items (`Option`, `Step`, `Stat`, `Button`) stand only in their own component. */
const checks: ReadonlyMap<string, Check> = new Map([
  ["Stack", checkStack],
  ["Table", checkTable],
  ["Options", checkOptions],
  ["Place", checkPlace],
  ["Flight", checkFlight],
  ["Map", checkMap],
  ["Fares", checkFares],
  ["Stays", checkStays],
  ["Checklist", checkChecklist],
  ["Timeline", checkTimeline],
  ["Stats", checkStats],
  ["Chart", checkChart],
  ["Link", checkLink],
  ["Buttons", checkButtons],
  ["Quote", checkQuote],
  ["Connect", checkConnect],
  ["Import", checkImport],
  ["PlaceAsk", checkPlaceAsk],
  ["PermissionAsk", checkPermissionAsk],
  ["Brief", checkBrief],
  ["HeadsUp", checkHeadsUp],
]);

/** A child of a `Stack` at `depth`, or undefined when it shows nothing: dropped in `repair`, or failed with no words to fall back to. */
function readComponent(expr: Expr, depth: number, pass: Pass): UiNode | undefined {
  if (pass.open && hasGap(expr, "missing")) {
    return { type: "Pending" };
  }
  const node = expr.kind === "call" && depth <= UI_LIMITS.depth ? (checks.get(expr.name)?.(expr.args, depth, pass) ?? REFUSED) : REFUSED;
  if (node !== REFUSED) {
    return node;
  }
  pass.dirty = true;
  if (pass.mode === "repair") {
    return undefined;
  }
  const text = fallbackText(expr);
  return text === "" ? undefined : { type: "Text", text };
}

// A string that names a scheme: a URL a component that didn't pass held, which its plain text never shows, so no reader links it.
const SCHEMED = /^\s*[A-Za-z][A-Za-z0-9+.-]*:(?!\s)/;

/**
 * The words a reader sees in an expression, in order: its strings and numbers, never an action's, which a tap would carry, and never a
 * string that names a scheme.
 */
function visibleWords(expr: Expr, into: string[] = []): string[] {
  switch (expr.kind) {
    case "string":
      if (expr.value.trim() !== "" && !SCHEMED.test(expr.value)) {
        into.push(expr.value);
      }
      break;
    case "number":
      into.push(expr.text);
      break;
    case "array":
      for (const item of expr.items) {
        visibleWords(item, into);
      }
      break;
    case "call":
      for (const arg of expr.args) {
        visibleWords(arg, into);
      }
      break;
    default:
      break;
  }
  return into;
}

/** The plain text of a component that didn't pass: what a repair keeps of it, or else its visible words. */
function fallbackText(expr: Expr): string {
  const check = expr.kind === "call" ? checks.get(expr.name) : undefined;
  const repaired = check === undefined || expr.kind !== "call" ? REFUSED : check(expr.args, 1, { mode: "repair", open: false, dirty: false });
  return cut(repaired === REFUSED ? visibleWords(expr).join(" · ") : nodeText(repaired), MAX_FALLBACK);
}

// --- Reading, repairing and writing a block -------------------------------------------------------------------------------------------

/** The longest run of whole lines within the block's limits, and whether anything past them was cut. */
function withinLimits(body: string): { readonly kept: string; readonly cut: boolean } {
  const lines: string[] = [];
  let points = 0;
  let statements = 0;
  let inString = false;
  for (const line of body.split("\n")) {
    points += codePoints(line) + (lines.length > 0 ? 1 : 0);
    // a line that goes on a string the line before left open is words of that statement (rule 271), not a statement of its own
    statements += line.trim() === "" || inString ? 0 : 1;
    if (points > UI_LIMITS.blockCodePoints || statements > UI_LIMITS.statements) {
      return { kept: lines.join("\n"), cut: true };
    }
    lines.push(line);
    inString = endsInString(line, inString);
  }
  return { kept: body, cut: false };
}

/** Whether a string is still open at the end of `line`, given whether one was open at its start: a `\\` escapes the character after it. */
function endsInString(line: string, open: boolean): boolean {
  let quoted = open;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at];
    if (quoted && char === "\\") {
      at += 1;
    } else if (char === '"') {
      quoted = !quoted;
    }
  }
  return quoted;
}

/** The plain text of a block with no root to draw: each statement no other refers to, in the order written. */
function looseText(statements: ReadonlyMap<string, Expr>): string {
  const referred = new Set<string>();
  const collect = (expr: Expr): void => {
    if (expr.kind === "ref") {
      referred.add(expr.name);
    } else if (expr.kind === "array") {
      expr.items.forEach(collect);
    } else if (expr.kind === "call" || expr.kind === "action") {
      expr.args.forEach(collect);
    }
  };
  statements.forEach(collect);
  const texts = [...statements.keys()].filter((name) => !referred.has(name)).map((name) => fallbackText(resolved(statements, name).expr));
  return texts.filter((text) => text !== "").join("\n\n");
}

type Repaired =
  | { readonly kind: "ui"; readonly root: UiStackNode; readonly clean: boolean; readonly trimmed: boolean }
  | { readonly kind: "text"; readonly text: string };

/** `text` cut to at most `max` UTF-16 code units, whole code points only, its last `…` when it was cut. */
export function cutUnits(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  let kept = "";
  for (const point of text) {
    if (kept.length + point.length > max - 1) {
      break;
    }
    kept += point;
  }
  return max < 1 ? "" : `${kept}…`;
}

/**
 * The arguments of the `Stack` a root stands for: a `Stack`'s own, or, for a root a model wrote as one component or as the list of them, those
 * wrapped in one (the repair writes it back as a `Stack`; a client reads only what the loop committed, so it never sees such a root).
 */
function stackArgsOf(root: Expr): readonly Expr[] | undefined {
  if (root.kind === "call" && root.name === "Stack") {
    return root.args;
  }
  if (root.kind === "call" && checks.has(root.name)) {
    return [{ kind: "array", items: [root] }];
  }
  return root.kind === "array" ? [root] : undefined;
}

/**
 * The loop's reading (rule 271): within the limits, with what fails dropped and what runs past a limit cut. Its plain text is at most `room`
 * UTF-16 code units: past it, the root's last children are dropped, and a block whose first child is past it alone becomes that child's
 * plain text, cut.
 */
function repairBlock(body: string, room: number = Number.POSITIVE_INFINITY, salvaging = false): Repaired {
  const limited = withinLimits(body);
  // A statement the model wrote over several lines (a list of fares, one to a line) is one statement: the repair reads it as such and writes it back on one line.
  const joined = joinContinued(limited.kept);
  const scanned = scan(joined.text, false);
  const root = scanned.statements.has("root") ? resolved(scanned.statements, "root") : undefined;
  const unreachable = root === undefined || [...scanned.statements.keys()].some((name) => name !== "root" && !root.reached.has(name));
  const pass: Pass = { mode: "repair", open: false, dirty: limited.cut || joined.joined || scanned.refused > 0 || unreachable };
  const stackArgs = root === undefined ? undefined : stackArgsOf(root.expr);
  if (stackArgs !== undefined && !(root?.expr.kind === "call" && root.expr.name === "Stack")) {
    pass.dirty = true;
  }
  const stack = stackArgs === undefined ? REFUSED : checkStack(stackArgs, 1, pass);
  if (stack === REFUSED || stack.type !== "Stack") {
    return unreadable(scanned, joined.text, room, salvaging);
  }
  return fitRoot(stack, pass.dirty, room);
}

/**
 * What a block with nothing to draw becomes: the flights or stays in it that read on their own as a list (never a block that vanishes), else its
 * loose statements as plain text, else, when it was written but would not parse, the words in its strings.
 */
function unreadable(scanned: Scan, text: string, room: number, salvaging: boolean): Repaired {
  const saved = salvaging ? undefined : (salvagedPicks(text, room) ?? salvagedTable(text, room));
  if (saved !== undefined) {
    return saved;
  }
  const loose = looseText(scanned.statements);
  return { kind: "text", text: cutUnits(loose === "" && scanned.refused > 0 ? quotedWords(text) : loose, room) };
}

/** A root that reads, kept whole where its children's plain text is within `room`, else cut to the children that are. */
function fitRoot(stack: UiStackNode, dirty: boolean, room: number): Repaired {
  const children = stack.children.slice(0, plainChildren(stack.children, room));
  if (children.length === stack.children.length) {
    return { kind: "ui", root: stack, clean: !dirty, trimmed: false };
  }
  return children.length === 0
    ? { kind: "text", text: cutUnits(nodeText(stack), room) }
    : { kind: "ui", root: { type: "Stack", children }, clean: false, trimmed: true };
}

/** How each bracket moves the depth of a statement: `[` and `(` one up, `]` and `)` one down. */
const BRACKET_STEP: ReadonlyMap<string, number> = new Map([
  ["[", 1],
  ["(", 1],
  ["]", -1],
  [")", -1],
]);

/**
 * The depth of brackets `text` leaves open from `from`, counting none inside a string, and, with `stopAtZero`, the index just past the bracket that
 * brings the depth back to zero (-1 when none does); `quoted` when it ends inside a string.
 */
function scanBrackets(text: string, from: number, stopAtZero: boolean): { readonly depth: number; readonly end: number; readonly quoted: boolean } {
  let depth = 0;
  let quoted = false;
  for (let at = from; at < text.length; at += 1) {
    const char = text[at] ?? "";
    if (quoted) {
      at += char === "\\" ? 1 : 0;
      quoted = char === "\\" || char !== '"';
      continue;
    }
    quoted = char === '"';
    depth += BRACKET_STEP.get(char) ?? 0;
    if (stopAtZero && depth === 0 && BRACKET_STEP.has(char)) {
      return { depth, end: at + 1, quoted };
    }
  }
  return { depth, end: -1, quoted };
}

const STATEMENT_START = /^\s*[A-Za-z_][A-Za-z0-9_]*\s*=/u;

/** The statement that starts on line `at`, with the lines that finish it, and the index of the last of them. A statement whose brackets never close is its first line alone. */
function statementAt(lines: readonly string[], at: number): { readonly text: string; readonly last: number } {
  const first = lines[at] ?? "";
  if (!STATEMENT_START.test(first) || scanBrackets(first, 0, false).depth <= 0) {
    return { text: first, last: at };
  }
  let text = first;
  let last = at;
  while (scanBrackets(text, 0, false).depth > 0 && last + 1 < lines.length) {
    last += 1;
    const next = lines[last] ?? "";
    // a line that ends inside a string broke the words themselves: the break is kept, written as `\n`, and so is the next line's indent
    // a lone `\` before the break is the person's own backslash, kept as `\\` so it doesn't swallow the break
    const lone = (text.length - text.replace(/\\+$/u, "").length) % 2 === 1 ? "\\" : "";
    text = scanBrackets(text, 0, false).quoted ? `${text}${lone}\\n${next}` : `${text.trimEnd()} ${next.trim()}`;
  }
  return scanBrackets(text, 0, false).depth > 0 ? { text: first, last: at } : { text: text.trimEnd(), last };
}

/**
 * A block with each statement that runs over several lines on one: a line that starts a statement and leaves a bracket open goes on with the
 * next lines, each trimmed and set after a space, until the brackets close; a line that ends inside a string goes on after a `\n` instead, its
 * break and the next line's indent kept as words. Only the repair reads a block this way: what the loop commits is
 * always one statement to a line (rule 267), and a client reads it by line (rule 270).
 */
function joinContinued(text: string): { readonly text: string; readonly joined: boolean } {
  const lines = text.split("\n");
  const out: string[] = [];
  let joined = false;
  for (let at = 0; at < lines.length; at += 1) {
    const statement = statementAt(lines, at);
    out.push(statement.text);
    joined ||= statement.last > at;
    at = statement.last;
  }
  return { text: out.join("\n"), joined };
}

/** Whether `call` is one expression that parses, whole. */
function parsesWhole(call: string): boolean {
  const line: Line = { text: call, at: 0 };
  const parsed = parseExpr(line, 0);
  skipSpaces(line);
  return parsed !== REFUSED && line.at === call.length;
}

const WORD_CHAR = /[A-Za-z0-9_]/u;

/** The identifier that ends `text` just before `at`, or "" when there is none. */
function wordBefore(text: string, at: number): string {
  let start = at;
  while (start > 0 && WORD_CHAR.test(text[start - 1] ?? "")) {
    start -= 1;
  }
  return text.slice(start, at);
}

/** One open bracket on the stack `pickCalls` keeps: its character, and the name of the call it opens (empty for a list or group). */
interface Open {
  readonly char: string;
  readonly owner: string;
}

/** The index of the line break that ends the line `at` is on, or the end of `text`. */
function lineEnd(text: string, at: number): number {
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end;
}

/** The index of each character of `text` that is code: outside every string and `//` comment, and not a space. */
function* codeIndexes(text: string): Generator<number> {
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? "";
    if (quoted) {
      at += char === "\\" ? 1 : 0;
      quoted = char === "\\" || char !== '"';
    } else if (char === "/" && text[at + 1] === "/") {
      at = lineEnd(text, at);
    } else if (!/\s/u.test(char)) {
      quoted = char === '"';
      yield at;
    }
  }
}

/** Keeps `open`, the brackets still open, up to date with the bracket (if it is one) at `at`. */
function trackBracket(open: Open[], text: string, at: number): void {
  const char = text[at];
  if (char === "(" || char === "[") {
    open.push({ char, owner: char === "(" ? wordBefore(text, at) : "" });
  } else if (char === ")" || char === "]") {
    open.pop();
  }
}

/** Whether a `name(` call at `at` sits where a list holds it: first or after a comma in the `[...]` of an `owner(` call. */
function startsListedCall(text: string, at: number, name: string, open: readonly Open[], last: string): boolean {
  const inList = open.at(-1)?.char === "[" && open.at(-2)?.owner === `${name}s` && (last === "[" || last === ",");
  return inList && text.startsWith(`${name}(`, at) && !WORD_CHAR.test(text[at - 1] ?? "");
}

/**
 * Every `Fare(...)` or `Stay(...)` call in `text` that parses whole on its own, each as written, in order. A call counts only where a list holds
 * it: directly inside the `[...]` of a `Fares(` (or `Stays(`) call, first or after a comma, outside every string and `//` comment, so a call a
 * quoted page spells out inside some other string, argument or comment is never taken as a row.
 */
function pickCalls(text: string, name: "Fare" | "Stay"): string[] {
  const calls: string[] = [];
  const open: Open[] = [];
  let resume = 0;
  let last = "";
  for (const at of codeIndexes(text)) {
    if (at < resume) {
      continue;
    }
    if (!startsListedCall(text, at, name, open, last)) {
      last = text[at] ?? "";
      trackBracket(open, text, at);
      continue;
    }
    const { end } = scanBrackets(text, at, true);
    if (end < 0) {
      break;
    }
    const call = text.slice(at, end);
    if (parsesWhole(call)) {
      calls.push(call);
    }
    resume = end;
    last = ")";
  }
  return calls;
}

/**
 * A block that reads as nothing, as the list of the flights or stays in it that do read: each call that is whole on its own, in a block of
 * its own. Undefined when it holds none, or what they make is no block.
 */
function salvagedPicks(text: string, room: number): Repaired | undefined {
  const fares = pickCalls(text, "Fare");
  const stays = pickCalls(text, "Stay");
  const [component, calls] = fares.length >= stays.length ? (["Fares", fares] as const) : (["Stays", stays] as const);
  if (calls.length === 0) {
    return undefined;
  }
  const made = repairBlock(`root = Stack([a])\na = ${component}([${calls.slice(0, UI_LIMITS.picks).join(", ")}])`, room, true);
  return made.kind === "ui" ? { ...made, clean: false } : undefined;
}

const QUOTED_ROW = /[[(]\s*"(?:[^"\\\n]|\\.)*"(?:\s*,\s*"(?:[^"\\\n]|\\.)*")*\s*,?\s*[\])]/gu;

/**
 * A `Table` that will not parse (a row in parentheses, rows as arguments, a bracket left open where the model's text ran out) as the table its whole rows
 * make: the first is the header, and a row of another width or a lone cell is no row. Undefined when fewer than two rows are whole.
 */
function salvagedTable(text: string, room: number): Repaired | undefined {
  const start = text.search(/\bTable\s*\(/u);
  if (start < 0) {
    return undefined;
  }
  const rows = [...text.slice(start).matchAll(QUOTED_ROW)].map((found) =>
    [...found[0].matchAll(/"((?:[^"\\\n]|\\.)*)"/gu)].map((cell) => (cell[0] ?? '""').slice(1, -1)),
  );
  const width = rows[0]?.length ?? 0;
  const whole = rows.filter((row) => row.length === width);
  if (width < 2 || whole.length < 2) {
    return undefined;
  }
  const lists = whole.slice(0, UI_LIMITS.tableRows + 1).map(
    (row) =>
      `[${row
        .slice(0, UI_LIMITS.tableColumns)
        .map((cell) => `"${cell}"`)
        .join(", ")}]`,
  );
  const made = repairBlock(`root = Stack([t])\nt = Table([${lists.join(", ")}])`, room, true);
  return made.kind === "ui" ? { ...made, clean: false } : undefined;
}

/** The words in a block's strings, for a block with no structure left to read: better those than nothing where a list was. */
function quotedWords(text: string): string {
  const words: string[] = [];
  for (const match of text.matchAll(/"((?:[^"\\\n]|\\.)*)"/gu)) {
    const word = (match[1] ?? "").replaceAll('\\"', '"').replaceAll("\\n", " ").replaceAll("\\\\", "\\").trim();
    if (word !== "") {
      words.push(word);
    }
  }
  return words.join(", ");
}

/** How many of a root's first children have a plain text of at most `room` UTF-16 code units. */
function plainChildren(children: readonly UiNode[], room: number): number {
  let units = 0;
  for (const [index, child] of children.entries()) {
    units += nodeText(child).length + (index > 0 ? 2 : 0);
    if (units > room) {
      return index;
    }
  }
  return children.length;
}

/**
 * A block as a client draws it (rule 270), from the lines between its fences. Pass `open` while the block is still being written (rule
 * 272): its last line is left out until it ends, a component that refers to a statement not yet arrived is `Pending`, and a block whose
 * root hasn't arrived is `waiting`. A client never trusts that the loop repaired a block: it reads every one this way.
 */
export function validateUiBlock(body: string, options: { readonly open?: boolean } = {}): UiReading {
  const open = options.open === true;
  const scanned = scan(body, open);
  if (codePoints(body) > UI_LIMITS.blockCodePoints || scanned.lines > UI_LIMITS.statements) {
    return { kind: "text", text: uiPlainText(body) };
  }
  if (!scanned.statements.has("root")) {
    return open ? { kind: "waiting" } : { kind: "text", text: uiPlainText(body) };
  }
  const root = resolved(scanned.statements, "root").expr;
  if (open && root.kind === "gap" && root.reason === "missing") {
    return { kind: "waiting" };
  }
  const pass: Pass = { mode: "strict", open, dirty: false };
  const stack = root.kind === "call" && root.name === "Stack" ? checkStack(root.args, 1, pass) : REFUSED;
  return stack === REFUSED || stack.type !== "Stack" ? { kind: "text", text: uiPlainText(body) } : { kind: "ui", root: stack };
}

/**
 * What the loop commits for a block (rule 271): the block as written when it reads cleanly, else the block rewritten with what fails
 * dropped, unreachable statements gone and every limit kept, else, when nothing in it can be drawn, its plain text. Normalizing a
 * normalized block changes nothing. Where the message around it leaves `room` UTF-16 code units, the block as written and as plain text
 * are each at most that.
 */
export function normalizeUiBlock(body: string, room: number = Number.POSITIVE_INFINITY): UiNormalized {
  const repaired = repairBlock(body, room);
  if (repaired.kind === "text") {
    return repaired;
  }
  if (repaired.clean && body.length <= room) {
    return { kind: "block", body };
  }
  const written = fittedBlock(repaired.root, room);
  if (written === undefined) {
    return { kind: "text", text: cutUnits(nodeText(repaired.root), room) };
  }
  return repaired.trimmed || written.count < repaired.root.children.length
    ? { kind: "block", body: written.body, trimmed: true }
    : { kind: "block", body: written.body };
}

/**
 * A repaired block written again within the block's size and line count (rule 267), as the repair keeps whole lines within them: its children
 * from the first, as many as the rewrite holds. Written again, a block can grow past what it was (a child on a line of its own, a number in a
 * cell quoted as text), and one past its limits would read whole as plain text on every client and be cut again by the next repair.
 */
function fittedBlock(root: UiStackNode, room: number): { readonly body: string; readonly count: number } | undefined {
  for (let count = Math.min(root.children.length, UI_LIMITS.statements - 1); count > 0; count -= 1) {
    const written = writeBlock({ type: "Stack", children: root.children.slice(0, count) });
    if (codePoints(written) <= UI_LIMITS.blockCodePoints && written.length <= room) {
      return { body: written, count };
    }
  }
  return undefined;
}

/** A block as plain text (rule 274): what a reader who can't draw it gets, and what Copy, Share, export and a screen reader take. */
export function uiPlainText(body: string): string {
  const repaired = repairBlock(body);
  return repaired.kind === "text" ? repaired.text : nodeText(repaired.root);
}

function writeString(text: string): string {
  return `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"`;
}

/** Arguments in their places: a skipped optional one is `null`, and trailing skipped ones are left out. */
function writeArgs(args: readonly (string | undefined)[]): string {
  const last = args.findLastIndex((arg) => arg !== undefined);
  return args
    .slice(0, last + 1)
    .map((arg) => arg ?? "null")
    .join(", ");
}

const optionalString = (text: string | undefined): string | undefined => (text === undefined ? undefined : writeString(text));
const writeList = (items: readonly string[]): string => `[${items.join(", ")}]`;

function writeAction(action: UiAction): string | undefined {
  switch (action.kind) {
    case "reply":
      return undefined;
    case "draft":
      return `@Draft(${writeString(action.text)})`;
    case "open":
      return `@Open(${writeString(`${action.target}:${action.id}`)})`;
    case "open_url":
      return `@OpenUrl(${writeString(action.url)})`;
    default:
      throw new Error("an action of no kind");
  }
}

const writePin = (pin: UiPin | undefined): string | undefined => (pin === undefined ? undefined : `[${pin[0]}, ${pin[1]}]`);

function writeSpot(spot: UiSpot): string {
  const fields = [spot.name, spot.address].map(writeString);
  const optionals = [spot.note, spot.meta, spot.url, spot.phone, spot.book, spot.ask].map(optionalString);
  const action = spot.action === undefined ? undefined : writeAction(spot.action);
  return `Spot(${writeArgs([...fields, ...optionals, action, writePin(spot.at)])})`;
}

function writeItems(node: UiNode): string {
  switch (node.type) {
    case "Options":
      return writeList(node.options.map((o) => `Option(${writeArgs([writeString(o.title), optionalString(o.detail), writeAction(o.action)])})`));
    case "Timeline":
      return writeList(node.steps.map((s) => `Step(${writeArgs([writeString(s.when), writeString(s.title), optionalString(s.detail)])})`));
    case "Stats":
      return writeList(node.stats.map((s) => `Stat(${writeArgs([writeString(s.label), writeString(s.value), optionalString(s.change)])})`));
    case "Buttons":
      return writeList(node.buttons.map((b) => `Button(${writeArgs([writeString(b.label), writeAction(b.action)])})`));
    case "Map":
      return writeList(node.spots.map(writeSpot));
    case "Fares":
      return writeList(
        node.fares.map(
          (f) =>
            `Fare(${writeArgs([...[f.airline, f.from, f.to, f.departs, f.arrives, f.duration, f.stops, f.price].map(writeString), optionalString(f.note), optionalString(f.source)])})`,
        ),
      );
    case "Stays":
      return writeList(
        node.stays.map(
          (s) =>
            `Stay(${writeArgs([writeString(s.name), writeString(s.area), writeString(s.price), optionalString(s.rating), optionalString(s.note), optionalString(s.source)])})`,
        ),
      );
    default:
      throw new Error(`${node.type} has no items`);
  }
}

/** A repaired component as one expression. A repair never leaves a `Text` or `Pending` node, which have no writing. */
function writeNode(node: UiNode): string {
  switch (node.type) {
    case "Stack":
      return `Stack(${writeList(node.children.map(writeNode))})`;
    case "Table": {
      const rows = writeList([node.header, ...node.rows].map((row) => writeList(row.map(writeString))));
      return `Table(${writeArgs([rows, optionalString(node.caption)])})`;
    }
    case "Place":
      return `Place(${writeArgs([writeString(node.name), writeString(node.address), optionalString(node.note)])})`;
    case "Flight": {
      const fields = [node.airline, node.number, node.from, node.to, node.departs, node.arrives].map(writeString);
      return `Flight(${writeArgs([...fields, optionalString(node.price)])})`;
    }
    case "Checklist":
      return `Checklist(${writeString(node.title)}, ${writeList(node.items.map(writeString))})`;
    case "Chart": {
      const labels = writeList(node.labels.map(writeString));
      return `Chart(${writeArgs([writeString(node.kind), labels, writeList(node.values.map(String)), optionalString(node.title)])})`;
    }
    case "Link":
      return `Link(${writeArgs([writeString(node.url), writeString(node.title), optionalString(node.summary)])})`;
    case "Quote": {
      const fields =
        node.fields.length === 0 ? undefined : writeList(node.fields.map((field) => writeList([writeString(field.label), writeString(field.value)])));
      return `Quote(${writeArgs([writeString(node.kind), writeString(node.body), fields, node.action === undefined ? undefined : writeAction(node.action)])})`;
    }
    case "Connect":
      return `Connect(${writeString(node.provider)})`;
    case "Import":
      return "Import()";
    case "PlaceAsk":
      return "PlaceAsk()";
    case "PermissionAsk":
      return `PermissionAsk(${writeString(node.what)})`;
    case "Brief":
      return writeBrief(node.brief);
    case "HeadsUp":
      return writeHeadsUp(node.items);
    case "Options":
    case "Timeline":
    case "Stats":
    case "Buttons":
      return `${node.type}(${writeItems(node)})`;
    case "Fares":
    case "Stays":
      return `${node.type}(${writeArgs([writeItems(node), optionalString(node.title)])})`;
    case "Map": {
      const anchor =
        node.anchor === undefined
          ? undefined
          : `Anchor(${writeArgs([writeString(node.anchor.name), writeString(node.anchor.address), writePin(node.anchor.at)])})`;
      return `Map(${writeArgs([writeItems(node), optionalString(node.title), anchor])})`;
    }
    case "Text":
    case "Pending":
      throw new Error(`a repaired block holds no ${node.type}`);
    default:
      throw new Error("a component of no type");
  }
}

/** A repaired block written out: the root first, then each of its children as a statement of its own. */
function writeBlock(root: UiStackNode): string {
  const names = root.children.map((_, index) => `c${index + 1}`);
  const children = root.children.map((child, index) => `${names[index] ?? ""} = ${writeNode(child)}`);
  return [`root = Stack(${writeList(names)})`, ...children].join("\n");
}

// --- Plain text --------------------------------------------------------------------------------------------------------------------------

/** A spot's letter on the map and in its list: A for the first, to F (rule 1099). A lone spot is A. */
export function spotLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function mapLines(node: Extract<UiNode, { readonly type: "Map" }>): string[] {
  const line = (spot: UiSpot, at: number): string =>
    `${spotLetter(at)}. ${spot.name}, ${spot.address}${spot.note === undefined ? "" : ` · ${spot.note}`}${spot.meta === undefined ? "" : ` · ${spot.meta}`}`;
  return [
    ...(node.title === undefined ? [] : [node.title]),
    ...(node.anchor === undefined ? [] : [`Near ${node.anchor.name}, ${node.anchor.address}`]),
    ...node.spots.map(line),
  ];
}

function tableText(header: readonly string[], rows: readonly (readonly string[])[], caption: string | undefined): string[] {
  const line = (row: readonly string[]): string => {
    const [first = "", ...rest] = row;
    const values = rest.filter((cell) => cell.trim() !== "").join(" · ");
    if (first.trim() === "" || values === "") {
      return first.trim() === "" ? values : first;
    }
    return `${first}: ${values}`;
  };
  const head = header[0]?.trim() === "" ? header.slice(1).join(" · ") : header.join(" · ");
  return [...(caption === undefined ? [] : [caption]), head, ...rows.map(line)].filter((text) => text !== "");
}

const withDetail = (text: string, detail: string | undefined): string => (detail === undefined || detail.trim() === "" ? text : `${text}: ${detail}`);

/** A component's lines of plain text (rule 274). */
function nodeLines(node: UiNode): string[] {
  switch (node.type) {
    case "Stack":
      return [
        node.children
          .map(nodeText)
          .filter((text) => text !== "")
          .join("\n\n"),
      ];
    case "Table":
      return tableText(node.header, node.rows, node.caption);
    case "Options":
      return node.options.map((option) => `• ${withDetail(option.title, option.detail)}`);
    case "Place":
      return [`${node.name}, ${node.address}${node.note === undefined ? "" : ` · ${node.note}`}`];
    case "Flight":
      return [`${node.airline} ${node.number}: ${node.from} ${node.departs} → ${node.to} ${node.arrives}${node.price === undefined ? "" : `, ${node.price}`}`];
    case "Map":
      return mapLines(node);
    case "Fares":
      return [
        ...(node.title === undefined ? [] : [node.title]),
        ...node.fares.map((fare) => {
          const extra = [fare.note, fare.source].filter((part) => part !== undefined).join(", ");
          return `• ${fare.airline}: ${fare.from} ${fare.departs} → ${fare.to} ${fare.arrives}, ${fare.duration}, ${fare.stops}, ${fare.price}${extra === "" ? "" : ` (${extra})`}`;
        }),
      ];
    case "Stays":
      return [
        ...(node.title === undefined ? [] : [node.title]),
        ...node.stays.map((stay) => {
          const extra = [stay.rating, stay.note, stay.source].filter((part) => part !== undefined).join(", ");
          return `• ${stay.name}, ${stay.area}: ${stay.price}${extra === "" ? "" : ` (${extra})`}`;
        }),
      ];
    case "Checklist":
      return [node.title, ...node.items.map((item) => `☐ ${item}`)];
    case "Timeline":
      return node.steps.map((step) => withDetail(`${step.when} ${step.title}`, step.detail));
    case "Stats":
      return node.stats.map((stat) => `${stat.label}: ${stat.value}${stat.change === undefined ? "" : ` (${stat.change})`}`);
    case "Chart":
      return [...(node.title === undefined ? [] : [node.title]), node.labels.map((label, index) => `${label}: ${node.values[index] ?? ""}`).join(" · ")];
    case "Link":
      return [`${node.title} ${node.url}`, ...(node.summary === undefined ? [] : [node.summary])];
    case "Buttons":
      return [`You can say: ${node.buttons.map((button) => button.label).join(", ")}`];
    case "Quote":
      return [...node.fields.map((field) => `${field.label}: ${field.value}`), ...(node.fields.length === 0 ? [] : [""]), node.body];
    case "Connect":
      return [connectText(node.provider)];
    case "Import":
      return ["Bring in your memories from Mepedia → Import."];
    case "PlaceAsk":
      return ["Tell me where you're based anytime."];
    case "PermissionAsk":
      return [permissionAskText(node.what)];
    case "Brief":
      return briefLines(node.brief);
    case "HeadsUp":
      return headsUpLines(node.items);
    case "Text":
      return [node.text];
    case "Pending":
      return [];
    default:
      throw new Error("a component of no type");
  }
}

function nodeText(node: UiNode): string {
  return nodeLines(node).join("\n");
}

// --- Blocks in a message's text ---------------------------------------------------------------------------------------------------------

// The fences the app's Markdown reads (apps/app/src/fx/markdown.ts): any fence is tracked, so a `sylo-ui` line inside another code block
// is that block's code, and only a backtick fence whose info string is `sylo-ui`, or one of its aliases over lines that read as a block,
// opens a UI block.
const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)(.*)$/;

interface Fence {
  readonly marker: string;
  /** Written as an opening tag, `<sylo ui show>` to `</sylo>`, not as a fence: the model naming the block as if it were the command that prints its page. */
  readonly tag?: boolean;
  readonly ui: boolean;
  /** Written under an alias of `UI_FENCE`: a block only when its lines read as one. */
  readonly alias: boolean;
  /** An alias that names no language of ours (no name, or `ui`): a block only when it draws. */
  readonly ambiguous: boolean;
}

// A block written between tags, which a model does when it has just read `sylo ui show` and writes the command's name as the tag: `<sylo ui show>` to
// `</sylo>`, or `<sylo-ui>` to `</sylo-ui>`. Each on a line of its own, and what is between them a block only when its lines read as one, like any alias.
const TAG_OPEN = /^\s*<sylo(?:[\s_-]+ui)?(?:[\s_-]+show)?\s*>\s*$/i;
const TAG_CLOSE = /^\s*<\/sylo(?:[\s_-]+ui)?(?:[\s_-]+show)?\s*>\s*$/i;

function fenceOf(line: string): Fence | undefined {
  if (TAG_OPEN.test(line.replace(/\r$/, ""))) {
    return { marker: "<", tag: true, ui: false, alias: true, ambiguous: false };
  }
  const match = line.replace(/\r$/, "").match(FENCE);
  if (match === null) {
    return undefined;
  }
  const [, marker = "", lang = "", rest = ""] = match;
  const plain = marker.startsWith("`") && rest.trim() === "";
  return { marker, ui: plain && lang === UI_FENCE, alias: plain && UI_FENCE_ALIASES.includes(lang), ambiguous: plain && (lang === "" || lang === "ui") };
}

/** The start of a block's root, the one line a half-written block may have so far: the whole `root = Stack(`, never a prefix of it. */
const ROOT_START = /^\s*root\s*=\s*Stack\(/;

/** Whether a reading draws something: at least one component of the catalogue, not only words. */
function drawsComponent(body: string): boolean {
  const reading = repairBlock(body);
  return reading.kind === "ui" && reading.root.children.some((child) => child.type !== "Text");
}

/**
 * What the whole lines under an alias fence are: not all statements (or a `root` that no block has), or statements with a root among them or none.
 * A statement over several lines is one statement (the repair writes it back on one line); in a block still being written, one whose brackets are
 * not closed yet is on its way, and neither it nor what follows is read.
 */
function statementsOf(lines: readonly string[], open: boolean): "code" | "root" | "no root" {
  let root = false;
  for (let at = 0; at < lines.length; at += 1) {
    const statement = statementAt(lines, at);
    const unfinished = statement.last === at && STATEMENT_START.test(statement.text) && scanBrackets(statement.text, 0, false).depth > 0;
    if (open && unfinished) {
      break;
    }
    at = statement.last;
    if (statement.text.trim() === "") {
      continue;
    }
    const parsed = parseStatement(statement.text.endsWith("\r") ? statement.text.slice(0, -1) : statement.text);
    if (parsed === undefined || (parsed.name === "root" && stackArgsOf(parsed.value) === undefined && parsed.value.kind !== "ref")) {
      return "code";
    }
    root = root || parsed.name === "root";
  }
  return root ? "root" : "no root";
}

/**
 * Whether the lines under an alias fence are a block: every non-blank line is a statement (rule 266) and `root` among them is a `Stack`, a
 * component of the catalogue, an array or a reference. A fence named `sylo`, `sylo_ui` or `syloui` is the model saying it is UI, so it is a block
 * however little of it draws, and falls back to its words (rule 271). A fence with no name, or named `ui`, could as well be a program or a
 * config (an `.editorconfig` that opens `root = true`, a Tk window), so it is a block only when the reading draws a component, and stays code,
 * exactly as written, when not. A block still being written, for a client that shows it as it streams, leaves out its last line, which may be
 * half-written; with no `root` before it, that line has to start `root = Stack(`.
 */
function readsAsBlock(body: readonly string[], open: boolean, settled: boolean, ambiguous: boolean, tag = false): boolean {
  const reading = statementsOf(open ? body.slice(0, -1) : body, open);
  if (open && !settled) {
    const last = body.at(-1) ?? "";
    // a tag on a line of its own is never words: from the line break after it, what is written is a block's start unless a line already said it is not
    // (a line that is no statement), so the tag is not shown as words for the moment before the first statement is whole
    const begun = tag && reading !== "code" && ("root=Stack(".startsWith(last.replace(/\s+/g, "")) || STATEMENT_START.test(last));
    return reading === "root" || (reading === "no root" && ROOT_START.test(last)) || begun;
  }
  return reading === "root" && (!ambiguous || drawsComponent(body.join("\n")));
}

const closes = (fence: Fence, line: string): boolean =>
  fence.tag === true
    ? TAG_CLOSE.test(line.replace(/\r$/, ""))
    : line.trim().length >= fence.marker.length && [...line.trim()].every((char) => char === fence.marker[0]);

/** The lines after an opening fence up to its closing one: the body, where it ends, and the index of the line after it. */
function fencedBody(lines: readonly string[], fence: Fence, from: number, offset: number): { body: string[]; end?: number; next: number } {
  const body: string[] = [];
  let at = offset;
  for (let index = from; index < lines.length; index += 1) {
    const inner = lines[index] ?? "";
    if (closes(fence, inner)) {
      return { body, end: at + inner.length, next: index + 1 };
    }
    body.push(inner);
    at += inner.length + 1;
  }
  return { body, next: lines.length };
}

/** Every `sylo-ui` block in a message's text, in order (rule 265), a fence under an alias of it included where its lines read as a block. A message draws its first; any later one reads as its plain text. */
export function findUiBlocks(text: string, settled = false): UiBlockSpan[] {
  return scanUiBlocks(text, settled).map(({ aliased: _aliased, ...span }) => span);
}

/** A block's span from its opening line's start and what `fencedBody` found: cut off (open) when no closing line came. */
function spanOf(start: number, found: { body: string[]; end?: number }, length: number, aliased: boolean): UiFoundBlock {
  const span = { start, end: found.end ?? length, body: found.body.join("\n"), open: found.end === undefined };
  return aliased ? { ...span, aliased: true } : span;
}

/** `findUiBlocks` with how each block was fenced: the loop relabels and reports the ones under an alias. */
export function scanUiBlocks(text: string, settled = false): UiFoundBlock[] {
  const spans: UiFoundBlock[] = [];
  const lines = text.split("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  let index = 0;
  while (index < lines.length) {
    const fence = fenceOf(lines[index] ?? "");
    const start = starts[index] ?? 0;
    index += 1;
    if (fence === undefined) {
      continue;
    }
    const found = fencedBody(lines, fence, index, starts[index] ?? text.length);
    if (fence.ui) {
      index = found.next;
      spans.push(spanOf(start, found, text.length, false));
    } else if (fence.alias && readsAsBlock(found.body, found.end === undefined, settled, fence.ambiguous, fence.tag === true)) {
      index = found.next;
      spans.push(spanOf(start, found, text.length, true));
    } else if (fence.tag !== true) {
      // a fence that is no block holds its lines as code; a tag is no container, so what follows it is read as the message goes on (a fence under it is a block)
      index = found.next;
    }
  }
  return spans;
}

/** The fence a `UiFenceTracker` is inside: where it opened, the lines kept to read it as a block, and what it has been found to be. */
interface OpenFence {
  readonly fence: Fence;
  readonly start: number;
  readonly line: string;
  readonly body: string[];
  chars: number;
  block: boolean;
  /** Under an alias, a first line that is no statement: it is code, whatever follows, so it is not read again. */
  code: boolean;
}

/**
 * A message's fences as its writer sees them while it streams in, one line at a time, so that deciding where a message may be cut costs what the
 * new text costs and not what the whole message does. It is `scanUiBlocks` kept as running state: every fence is tracked (a `sylo-ui` line inside
 * another code block is that block's code), and a fence is a block under the same rule `scanUiBlocks` applies, read again as each of its lines
 * is whole. A body past twice the size rule 267 allows is no block (it is read as text) and is tracked as code from there.
 */
export class UiFenceTracker {
  #start = 0;
  #line = "";
  #fence: OpenFence | undefined;
  readonly #starts: number[] = [];

  /** Where each block of the text so far began (the first character of its opening line), in order, once it is known to be one. */
  get blockStarts(): readonly number[] {
    return this.#starts;
  }

  /** The fence the text so far is inside, its opening line whole: where it starts, that line, whether it is a block, and the marker that closes it. */
  get open(): { readonly start: number; readonly line: string; readonly block: boolean; readonly marker: string | undefined } | undefined {
    const at = this.#fence;
    return at === undefined ? undefined : { start: at.start, line: at.line, block: at.block, marker: at.fence.tag === true ? undefined : at.fence.marker };
  }

  /** Takes the next of the text. A line is read once its line break arrives. */
  feed(text: string): void {
    let from = 0;
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", from)) {
      const line = this.#line + text.slice(from, at);
      this.#read(line, this.#start);
      this.#start += line.length + 1;
      this.#line = "";
      from = at + 1;
    }
    this.#line += text.slice(from);
  }

  #mark(start: number): void {
    if (this.#starts.at(-1) !== start) {
      this.#starts.push(start);
    }
  }

  #read(line: string, start: number): void {
    const open = this.#fence;
    if (open === undefined) {
      this.#begin(line, start);
    } else if (closes(open.fence, line)) {
      // a fence under an alias is read as the block it may be once it is whole
      if (!open.block && !open.code && open.chars <= 2 * UI_LIMITS.blockCodePoints && scanUiBlocks(`${openText(open)}\n${line}`, true).length > 0) {
        this.#mark(open.start);
      }
      this.#fence = undefined;
    } else {
      this.#extend(open, line);
    }
  }

  #begin(line: string, start: number): void {
    const fence = fenceOf(line);
    if (fence === undefined) {
      return;
    }
    this.#fence = { fence, start, line: line.replace(/\r$/, ""), body: [], chars: 0, block: fence.ui, code: !fence.ui && !fence.alias };
    if (fence.ui) {
      this.#mark(start);
    }
  }

  /** One more line of the open fence's body: kept, and read again, while it may still be a block. */
  #extend(open: OpenFence, line: string): void {
    open.chars += line.length + 1;
    if (open.chars > 2 * UI_LIMITS.blockCodePoints) {
      // over the size of a block: it is words or code from here, and the lines of it are no longer kept
      open.block = false;
      open.body.length = 0;
      return;
    }
    if (open.code) {
      return;
    }
    const first = !open.fence.ui && line.trim() !== "" && open.body.every((each) => each.trim() === "");
    open.body.push(line);
    if (first && !STATEMENT_START.test(line)) {
      // a block under an alias starts with a statement; this is code, and stays code
      open.code = true;
      open.body.length = 0;
    } else if (!open.block && scanUiBlocks(openText(open), false).length > 0) {
      open.block = true;
      this.#mark(open.start);
    }
  }
}

const openText = (open: OpenFence): string => `${open.line}\n${open.body.join("\n")}`;

/** Whether a fenced block of code in `text` holds the start of a block's root: the lines of the format left as code, which a person would read as code. One pass over the lines. */
export function holdsCodeRoot(text: string): boolean {
  const lines = text.split("\n");
  let index = 0;
  while (index < lines.length) {
    const fence = fenceOf(lines[index] ?? "");
    index += 1;
    if (fence === undefined || fence.tag === true) {
      continue;
    }
    const found = fencedBody(lines, fence, index, 0);
    index = found.next;
    if (!fence.ui && found.body.some((line) => ROOT_START.test(line))) {
      return true;
    }
  }
  return false;
}

/** A row of a Markdown table, whole (a pipe at each end), and the start of one still being written (a pipe at the front). */
const PIPE_ROW_WHOLE = /^\s*\|.+\|\s*$/;
const PIPE_ROW_START = /^\s*\|/;
/** The first backticks of a closing fence still being written. */
const CLOSING_BEGUN = /^\s*`{1,2}$/;

/**
 * Whether the lines of a fence under a name of ours are a Markdown table and nothing else: the model drew a comparison as a table and labelled the fence
 * `sylo`, as if the label made it UI. In a block still being written the last line counts at its first pipe, so a table is not a code box for the moment
 * before its first row is whole.
 */
function isPipeTable(body: readonly string[], open: boolean): boolean {
  const lines = body.map((line, at) => ({ line, last: open && at === body.length - 1 })).filter((each) => each.line.trim() !== "");
  return lines.length > 0 && lines.every((each) => (each.last ? PIPE_ROW_START : PIPE_ROW_WHOLE).test(each.line));
}

/** The lines of the table a fence of ours holds, when the fence is a table and nothing else (and no block); else undefined. */
function tableIn(fence: Fence, found: ReturnType<typeof fencedBody>, settled: boolean): string[] | undefined {
  const open = found.end === undefined;
  if (fence.ui || !fence.alias || fence.ambiguous || readsAsBlock(found.body, open, settled, false)) {
    return undefined;
  }
  // the first backticks of a closing fence, not yet a fence, are not a row of the table
  const body = open && CLOSING_BEGUN.test(found.body.at(-1) ?? "") ? found.body.slice(0, -1) : found.body;
  return isPipeTable(body, open) ? body : undefined;
}

/**
 * `text` with each fence that names the format (`sylo`, `sylo_ui`, `syloui`) over a Markdown table, which is no block, set free of its fence: the table
 * is words, drawn as the table it is. A fence of any other name, and one over code that names the format (`sylo mail list`), is left as it is: a table
 * the model labelled `sylo` showed as a code box of pipes in two replies (owner-asks-9), and no surface may show a fence of ours as code. `settled`:
 * the text is whole, not streaming.
 */
export function freeUiTables(text: string, settled = true): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const fence = fenceOf(line);
    if (fence === undefined || fence.tag === true) {
      out.push(line);
      index += 1;
      continue;
    }
    const found = fencedBody(lines, fence, index + 1, 0);
    const table = tableIn(fence, found, settled);
    if (table === undefined) {
      out.push(...lines.slice(index, found.next));
      index = found.next;
      continue;
    }
    // the fence's lines go; a table needs a blank line on each side to be one
    if ((out.at(-1) ?? "").trim() !== "") {
      out.push("");
    }
    out.push(...table);
    index = found.next;
    if (found.end !== undefined && (lines[index] ?? "").trim() !== "") {
      out.push("");
    }
  }
  return out.join("\n");
}

/** `text` with each block written under an alias of `UI_FENCE` fenced as `UI_FENCE`, the rest as it was. A block between tags is fenced, tags and all. */
export function relabelUiFences(input: string): string {
  const text = freeUiTables(input);
  let out = "";
  let from = 0;
  for (const span of scanUiBlocks(text, true)) {
    if (span.aliased === true) {
      const line = text.slice(span.start, lineEnd(text, span.start));
      if (TAG_OPEN.test(line.replace(/\r$/, ""))) {
        // the tags become a fence: the opening one, and the closing one (a block cut off has none)
        const eol = (each: string): string => (each.endsWith("\r") ? "\r" : "");
        out += text.slice(from, span.start) + UI_FENCE_OPEN + eol(line);
        from = span.start + line.length;
        if (!span.open) {
          const closing = text.lastIndexOf("\n", span.end - 1) + 1;
          out += text.slice(from, closing) + UI_FENCE_CLOSE + eol(text.slice(closing, span.end));
          from = span.end;
        }
        continue;
      }
      out += text.slice(from, span.start) + line.replace(/^(\s*`+)\s*[\w+#.-]*/, `$1${UI_FENCE}`);
      from = span.start + line.length;
    }
  }
  return out + text.slice(from);
}

/** Two pieces of text as paragraphs: the new lines between them made one blank line, and nothing added when either is empty. */
function paragraphs(before: string, after: string): string {
  const head = before.replace(/\n+$/, "");
  const tail = after.replace(/^\n+/, "");
  return head === "" || tail === "" ? head + tail : `${head}\n\n${tail}`;
}

/**
 * `text` with each span replaced: by a block, fenced where the span was, or by text, set apart as a paragraph of its own. The text
 * around the spans is kept as it was.
 */
function replaceSpans(text: string, spans: readonly UiBlockSpan[], replace: (span: UiBlockSpan, index: number) => UiNormalized): string {
  let out = "";
  let from = 0;
  let apart = false;
  spans.forEach((span, index) => {
    const before = text.slice(from, span.start);
    out = apart ? paragraphs(out, before) : out + before;
    const replaced = replace(span, index);
    apart = replaced.kind === "text";
    const fenced = replaced.kind === "text" ? "" : `\`\`\`${UI_FENCE}\n${replaced.body}\n\`\`\`${replaced.trimmed === true ? `\n\n${UI_TRIMMED_NOTE}` : ""}`;
    out = replaced.kind === "text" ? paragraphs(out, replaced.text) : out + fenced;
    from = span.end;
  });
  const rest = text.slice(from);
  return apart ? paragraphs(out, rest) : out + rest;
}

/** A block's lines as far as they're whole: an open block's last line may be half-written. */
const wholeBody = (span: UiBlockSpan): string => (span.open ? span.body.split("\n").slice(0, -1).join("\n") : span.body);

/**
 * The words a tap on a component sends as the person's message (rule 269): a `reply` action's text. A `draft` action puts its text in the composer instead, and sent
 * unedited those are the same words: a model wrote them, so they are among the words a tap can send (rule 1028). Nothing else a tap does sends.
 */
function tapWordsOf(node: UiNode, into: string[]): void {
  if (node.type === "Stack") {
    for (const child of node.children) {
      tapWordsOf(child, into);
    }
    return;
  }
  for (const action of actionsOf(node)) {
    if (action.kind === "reply" || action.kind === "draft") {
      into.push(action.text);
    }
  }
}

/** The actions a leaf block offers as taps. */
function actionsOf(node: UiNode): UiAction[] {
  switch (node.type) {
    case "Options":
      return node.options.map((option) => option.action);
    case "Buttons":
      return node.buttons.map((button) => button.action);
    case "Map":
      return node.spots.flatMap((spot) => (spot.action === undefined ? [] : [spot.action]));
    case "Fares":
      return node.fares.map((fare) => fare.action);
    case "Stays":
      return node.stays.map((stay) => stay.action);
    case "Quote":
      return node.action === undefined ? [] : [node.action];
    case "HeadsUp":
      return node.items.flatMap((item) => [item.act.action, item.later.action]);
    default:
      return [];
  }
}

/**
 * Every set of words a tap on something in the message `text` sends as the person's message (rules 269, 937 and 938): a `Button`'s or an `Option`'s label, an
 * `@Reply`'s words, a fare's or a stay's pick. A block is read as a client reads it after the loop's repair (rule 271), whatever it was committed as, so no
 * component a device would draw as something to tap is missed. None when the message offers nothing to tap.
 */
export function uiTapWords(text: string): string[] {
  const words: string[] = [];
  for (const span of findUiBlocks(text, true)) {
    const repaired = repairBlock(wholeBody(span));
    if (repaired.kind !== "text") {
      tapWordsOf(repaired.root, words);
    }
  }
  return words;
}

/**
 * Every set of words a tap sends from the text of a message still being written, as a device draws it while it streams (rule 272): each block is read as the client reads it,
 * strictly, a statement whole once its line ends, with the block's last line left out until it does. It is a superset of what `uiTapWords` finds in the same text when the
 * block is closed (the committed message is read after the loop's repair), so nothing a device can offer to tap in a streamed reply is missed. Every words a message's
 * stream could have made tappable is here before the delta that carries it is sent, which is what lets the server judge a tap on it (the commands spec, rule 169).
 */
export function uiStreamedTapWords(text: string): string[] {
  const words = new Set(uiTapWords(text));
  for (const settled of [false, true]) {
    for (const span of findUiBlocks(text, settled)) {
      const reading = validateUiBlock(span.body, { open: span.open });
      if (reading.kind === "ui") {
        const found: string[] = [];
        tapWordsOf(reading.root, found);
        for (const each of found) {
          words.add(each);
        }
      }
    }
  }
  return [...words];
}

/** A message's text with every block as its plain text (rule 274): for Copy, Share, export, a screen reader and a notification. */
export function uiMessagePlainText(text: string): string {
  return replaceSpans(text, findUiBlocks(text, true), (span) => ({ kind: "text", text: uiPlainText(wholeBody(span)) }));
}

type MapNode = Extract<UiNode, { readonly type: "Map" }>;

/**
 * `text` with each `Map` of its closed blocks changed by `change`, the blocks written again as the loop commits them (rule 271); `text` itself where nothing changed or
 * the result would not fit a frame's text. `first` limits it to the first `Map` of the message.
 */
function withMaps(text: string, change: (map: MapNode) => MapNode, first = false): string {
  const bodies = new Map<UiBlockSpan, string>();
  let done = false;
  for (const span of findUiBlocks(text, true)) {
    const repaired = span.open || done || !span.body.includes("Map(") ? undefined : repairBlock(span.body);
    if (repaired?.kind !== "ui") {
      continue;
    }
    let touched = false;
    const children = repaired.root.children.map((child): UiNode => {
      if (child.type !== "Map" || (first && done)) {
        return child;
      }
      done = first;
      const next = change(child);
      touched ||= next !== child;
      return next;
    });
    if (touched) {
      bodies.set(span, writeBlock({ type: "Stack", children }));
    }
  }
  if (bodies.size === 0) {
    return text;
  }
  const written = replaceSpans(text, [...bodies.keys()], (span) => ({ kind: "block", body: bodies.get(span) ?? span.body }));
  return written.length <= MAX_TEXT ? written : text;
}

/** `text` with no pin on any `Map` in it: code is the only writer of coordinates (rule 1098), so what a model wrote is dropped as the reply is committed. */
export function uiWithoutPins(text: string): string {
  const unpinned = (map: MapNode): MapNode => {
    if (map.spots.every((spot) => spot.at === undefined) && map.anchor?.at === undefined) {
      return map;
    }
    const { anchor, ...rest } = map;
    const bare = anchor === undefined ? {} : { anchor: { name: anchor.name, address: anchor.address } };
    return { ...rest, ...bare, spots: map.spots.map(({ at: _at, ...spot }) => spot) };
  };
  return withMaps(text, unpinned);
}

/** The addresses of the first `Map` in a message, for the edge to place: the anchor's, and each spot's in order with its name. Undefined where it has none. */
export function uiMapPlaces(text: string): { readonly anchor?: string; readonly spots: readonly string[]; readonly names: readonly string[] } | undefined {
  let found: { readonly anchor?: string; readonly spots: readonly string[]; readonly names: readonly string[] } | undefined;
  withMaps(
    text,
    (map) => {
      found = {
        ...(map.anchor === undefined ? {} : { anchor: map.anchor.address }),
        spots: map.spots.map((spot) => spot.address),
        names: map.spots.map((spot) => spot.name),
      };
      return map;
    },
    true,
  );
  return found;
}

/** `text` with the pins code found written into the first `Map`: the anchor's and each spot's, in the order `uiMapPlaces` gave their addresses. */
export function uiWithPins(text: string, pins: { readonly anchor?: UiPin; readonly spots: readonly (UiPin | undefined)[] }): string {
  return withMaps(
    text,
    (map) => ({
      ...map,
      spots: map.spots.map((spot, at) => ({ ...spot, ...(pins.spots[at] === undefined || spot.at !== undefined ? {} : { at: pins.spots[at] }) })),
      ...(map.anchor === undefined
        ? {}
        : { anchor: { ...map.anchor, ...(pins.anchor === undefined || map.anchor.at !== undefined ? {} : { at: pins.anchor }) } }),
    }),
    true,
  );
}

/** A place a search found and code holds for the turn: where it is is known to code alone (rule 1098), so it is never in what the model reads. */
export interface UiHeldPlace {
  readonly name: string;
  readonly address: string;
  readonly at: UiPin;
  /** One line of facts such as "Wine bar · $$". */
  readonly meta?: string;
  readonly phone?: string;
  readonly url?: string;
}

/** The places a turn's search held, with where it searched: the anchor, and a title for the map. */
export interface UiHeld {
  readonly places: readonly UiHeldPlace[];
  readonly anchor?: { readonly name: string; readonly address: string; readonly at: UiPin };
  readonly title?: string;
  /** A map of this search was drawn in an earlier message of the turn: no second one is built, and a model's own is still pinned. */
  readonly drawn?: true;
}

/** The most spots code draws on a map it builds. */
const HELD_MOST = UI_LIMITS.mapSpots;

const placeWords = (text: string): string => ` ${placeKey(text)} `;

/** Words a place's name shares with every place of its kind: a reply says "Bodega" for "Bodega Wine Bar". */
const KIND_WORDS: ReadonlySet<string> = new Set(["the", "and", "bar", "bars", "wine", "cafe", "coffee", "restaurant", "pub", "kitchen", "house", "shop", "co"]);

/** Where in the words of a reply a place is first named: by its whole name, or by what is left of it without its kind's words when that is a name of its own (four letters at least). -1 when it is not. */
function mentionedAt(written: string, name: string): number {
  const whole = written.indexOf(placeWords(name));
  const short = placeKey(name)
    .split(" ")
    .filter((word) => !KIND_WORDS.has(word))
    .join(" ");
  const part = short.length >= 4 ? written.indexOf(` ${short} `) : -1;
  if (whole < 0 || part < 0) {
    return Math.max(whole, part);
  }
  return Math.min(whole, part);
}

/** Whether a name a model wrote is the held place's: the same name, or one is the other's whole words with at least five letters in them. */
function sameName(written: string, held: string): boolean {
  const a = placeKey(written);
  const b = placeKey(held);
  if (a === "" || b === "") {
    return false;
  }
  return a === b || (Math.min(a.length, b.length) >= 5 && (placeWords(written).includes(placeWords(held)) || placeWords(held).includes(placeWords(written))));
}

/** A table whose data rows are exactly the mapped spots repeats the map: its rows each name one spot, and each spot is named once. */
function repeatsMap(node: UiNode, spots: readonly UiSpot[]): boolean {
  if (node.type !== "Table" || node.rows.length !== spots.length || spots.length < 2) {
    return false;
  }
  const claimed = new Set<number>();
  return node.rows.every((row) => {
    const at = spots.findIndex((spot, index) => !claimed.has(index) && row.some((cell) => sameName(cell, spot.name)));
    claimed.add(at);
    return at >= 0;
  });
}

/** The map code builds from a held search: the spots the reply names in the order it names them, with the anchor of the search. None when the reply names none of them. */
function mapOfHeld(text: string, held: UiHeld): MapNode | undefined {
  if (held.places.length < 2) {
    return undefined;
  }
  const written = placeWords(text);
  const named = held.places
    .map((place) => ({ place, at: mentionedAt(written, place.name) }))
    .filter((each) => each.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((each) => each.place);
  // A map of places the words never name would show other places than the reply's (its own come from another page and are drawn as any table of places is).
  const chosen = named.slice(0, HELD_MOST);
  const street = (address: string) => placeKey(address.split(",")[0] ?? "");
  const line = held.anchor === undefined ? "" : street(held.anchor.address);
  // A result at the anchor's own street line is the anchor, under its own name (rule 1100).
  const at = held.anchor === undefined || !/\d/u.test(line) ? undefined : chosen.find((place) => street(place.address) === line);
  const anchor = held.anchor === undefined ? undefined : { name: at?.name ?? held.anchor.name, address: held.anchor.address, at: held.anchor.at };
  const spots = chosen
    .filter((place) => place !== at)
    .map(
      (place): UiSpot => ({
        name: place.name,
        address: place.address,
        ...(place.meta === undefined ? {} : { meta: place.meta }),
        ...(place.url === undefined ? {} : { url: place.url }),
        ...(place.phone === undefined ? {} : { phone: place.phone }),
        at: place.at,
      }),
    );
  return spots.length === 0
    ? undefined
    : { type: "Map", spots, ...(held.title === undefined ? {} : { title: held.title }), ...(anchor === undefined ? {} : { anchor }) };
}

/** A map a model wrote, pinned from what the search held: a spot the search returned by that name has its pin with no lookup; the others are left for the geocoder. */
function pinnedFromHeld(map: MapNode, held: UiHeld): MapNode {
  const spots = map.spots.map((spot) => {
    const place = spot.at === undefined ? held.places.find((each) => sameName(spot.name, each.name)) : undefined;
    return place === undefined ? spot : { ...spot, at: place.at };
  });
  const street = (address: string) => placeKey(address.split(",")[0] ?? "");
  let anchor = map.anchor;
  if (anchor === undefined && held.anchor !== undefined) {
    anchor = held.anchor;
  } else if (anchor !== undefined && anchor.at === undefined && held.anchor !== undefined) {
    const line = street(held.anchor.address);
    if (sameName(anchor.name, held.anchor.name) || (/\d/u.test(line) && street(anchor.address) === line)) {
      anchor = { ...anchor, at: held.anchor.at };
    }
  }
  return { ...map, spots, ...(anchor === undefined ? {} : { anchor }) };
}

/**
 * `text` with the map of a search code held for the turn (rule 1101): the first block's own `Map` is pinned from it, with no lookup, and a `Table` of the same spots is
 * dropped; with no `Map` in the message, the one code builds from the held places is added to the first block, or in a block of its own at the end when the message has
 * none. A message that already draws something else in an unreadable block, or one still open, is left as it is, and so is one where the search found fewer than two places
 * or whose words name none of them.
 */
export function uiWithHeldPlaces(text: string, held: UiHeld): string {
  const first = findUiBlocks(text, true)[0];
  if (first?.open === true) {
    return text;
  }
  const repaired = first === undefined ? undefined : repairBlock(wholeBody(first));
  if (repaired !== undefined && repaired.kind !== "ui") {
    return text;
  }
  const children = repaired?.root.children ?? [];
  const own = children.find((child): child is MapNode => child.type === "Map");
  const built = held.drawn === true ? undefined : mapOfHeld(text, held);
  const map = own === undefined ? built : pinnedFromHeld(own, held);
  if (map === undefined) {
    return text;
  }
  const kept = children.filter((child) => !repeatsMap(child, map.spots));
  const body = writeBlock({ type: "Stack", children: own === undefined ? [...kept, map] : kept.map((child) => (child === own ? map : child)) });
  if (validateUiBlock(body).kind !== "ui") {
    return text;
  }
  const written =
    first === undefined ? `${text.replace(/\s+$/u, "")}\n\n\`\`\`${UI_FENCE}\n${body}\n\`\`\`` : replaceSpans(text, [first], () => ({ kind: "block", body }));
  return written.length <= MAX_TEXT ? written : text;
}

/** Headers of a table that lists a place's whereabouts, and of one that lists trips and fares (a table of those is not a table of places). */
const WHERE_HEAD = /\b(address|location|where|neighbou?rhood|area|district|city|street)\b/iu;
const NOT_PLACES_HEAD = /\b(airline|flight|carrier|fare|depart\w*|arriv\w*|duration|layover)\b/iu;
const NO_ADDRESS = /^(online|n\/a|none|various|varies|multiple|-+|—|–)$/iu;

const plainCell = (cell: string, most: number): string =>
  cell
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/[*_`~]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, most);

/** The first markdown pipe table of the text outside its blocks: its header and body rows. */
function markdownTable(text: string): { readonly header: readonly string[]; readonly rows: readonly (readonly string[])[] } | undefined {
  const outside = replaceSpans(text, findUiBlocks(text, true), () => ({ kind: "text", text: "" }));
  const pipeCells = (line: string): string[] =>
    line
      .trim()
      .replace(/^\||\|$/gu, "")
      .split("|");
  const lines = outside.split("\n");
  for (let at = 0; at + 1 < lines.length; at += 1) {
    const head = lines[at] ?? "";
    if (!head.includes("|") || !/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/u.test(lines[at + 1] ?? "")) {
      continue;
    }
    const rows: string[][] = [];
    for (let row = at + 2; row < lines.length && (lines[row] ?? "").includes("|"); row += 1) {
      rows.push(pipeCells(lines[row] ?? ""));
    }
    return { header: pipeCells(head), rows };
  }
  return undefined;
}

/** The map of a table whose rows each name a place and say where it is: a name column, and a different column of address, neighbourhood or city. Under two places it is none. */
function mapOfTable(table: {
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly caption?: string;
}): MapNode | undefined {
  const header = table.header.map((cell) => plainCell(cell, 80));
  const where = header.findIndex((cell, index) => index > 0 && WHERE_HEAD.test(cell));
  if (where < 0 || header.some((cell) => NOT_PLACES_HEAD.test(cell))) {
    return undefined;
  }
  const spots = table.rows.flatMap((row): UiSpot[] => {
    const name = plainCell(row[0] ?? "", 80);
    const address = plainCell(row[where] ?? "", UI_LIMITS.mapAddress);
    return name === "" || address === "" || NO_ADDRESS.test(address) ? [] : [{ name, address }];
  });
  const unique = spots.filter((spot, at) => spots.findIndex((other) => placeKey(other.name) === placeKey(spot.name)) === at);
  if (unique.length < 2) {
    return undefined;
  }
  const title = table.caption === undefined ? undefined : plainCell(table.caption, UI_LIMITS.title);
  return { type: "Map", spots: unique.slice(0, HELD_MOST), ...(title === undefined || title === "" ? {} : { title }) };
}

/**
 * `text` with a `Map` added for a table of places the reply wrote with none (rule 1102): a `Table` block, else a markdown table, whose rows each name a place and say where it is.
 * The spots carry no pin: the edge places them like a model's own. A message that has a `Map`, no such table, fewer than two places, or an unreadable block is returned as it is.
 */
export function uiWithTableMap(text: string): string {
  if (text.includes("Map(")) {
    return text;
  }
  const first = findUiBlocks(text, true)[0];
  if (first?.open === true) {
    return text;
  }
  const repaired = first === undefined ? undefined : repairBlock(wholeBody(first));
  if (repaired !== undefined && repaired.kind !== "ui") {
    return text;
  }
  const children = repaired?.root.children ?? [];
  const table = children.find((child): child is Extract<UiNode, { readonly type: "Table" }> => child.type === "Table") ?? markdownTable(text);
  const map = table === undefined ? undefined : mapOfTable(table);
  if (map === undefined) {
    return text;
  }
  const body = writeBlock({ type: "Stack", children: [...children, map] });
  if (validateUiBlock(body).kind !== "ui") {
    return text;
  }
  const written =
    first === undefined ? `${text.replace(/\s+$/u, "")}\n\n\`\`\`${UI_FENCE}\n${body}\n\`\`\`` : replaceSpans(text, [first], () => ({ kind: "block", body }));
  return written.length <= MAX_TEXT ? written : text;
}

/** For the host: which of the first `Map`'s addresses already have a pin, so only the others are looked up. Undefined where there is no `Map`. */
export function uiMapPinned(text: string): { readonly anchor: boolean; readonly spots: readonly boolean[] } | undefined {
  let found: { readonly anchor: boolean; readonly spots: readonly boolean[] } | undefined;
  withMaps(
    text,
    (map) => {
      found = { anchor: map.anchor?.at !== undefined, spots: map.spots.map((spot) => spot.at !== undefined) };
      return map;
    },
    true,
  );
  return found;
}

/** What a connection must speak to be sent a block as written: the newest minor of the components it names, and the capabilities some of them need. */
function needsOf(body: string): { readonly minor: number; readonly caps: ReadonlySet<Cap> } {
  const entries = new Map(uiComponents.map((entry) => [entry.name, entry]));
  let needed: number = UI_BLOCKS_MINOR;
  const caps = new Set<Cap>();
  const visit = (expr: Expr): void => {
    if (expr.kind === "call") {
      const entry = entries.get(expr.name);
      needed = Math.max(needed, entry?.minor ?? UI_BLOCKS_MINOR);
      if (entry?.cap !== undefined) {
        caps.add(entry.cap);
      }
      // A card for an app other than the person's email is newer than the card for their email (rule 291).
      const first = expr.args[0];
      if (expr.name === "Connect" && first?.kind === "string" && first.value !== "email") {
        needed = Math.max(needed, CONNECT_ANY_MINOR);
      }
      expr.args.forEach(visit);
    } else if (expr.kind === "array") {
      expr.items.forEach(visit);
    }
  };
  scan(body, false).statements.forEach(visit);
  return { minor: needed, caps };
}

/** The capabilities some component of the catalogue needs, each one a connection must speak to be sent that component (rule 275). */
export const UI_BLOCK_CAPS: readonly Cap[] = Object.freeze([...new Set(uiComponents.flatMap((entry) => (entry.cap === undefined ? [] : [entry.cap])))]);

/** The newest minor of any component in the catalogue: a connection below it may be sent a block it can only read as plain text. */
const NEWEST_MINOR: number = Math.max(CONNECT_ANY_MINOR, ...uiComponents.map((entry) => entry.minor));

/**
 * Whether a connection reads every block as written, whatever it holds: its minor is the newest component's and it speaks every capability a component needs. The
 * edge sends such a connection the text as committed, with no reading of it.
 */
export function readsEveryBlock(speech: Speech): boolean {
  return speech.minor >= NEWEST_MINOR && UI_BLOCK_CAPS.every((cap) => speech.caps.has(cap));
}

/**
 * A message's text as a connection that speaks `speech` reads it (rule 275): below `UI_BLOCKS_MINOR`, every block as its plain text; from it on,
 * as written, but for a block naming a component newer than its minor or one that needs a capability it does not speak (`Map` needs `ui_map`), which reads as its plain text. Where that runs past a frame's text
 * (`MAX_TEXT`), as it can for a message stored before the loop kept its blocks within it, the words around the blocks stay and each
 * block's plain text is cut to the room left, its last code point `…`.
 */
export function uiTextFor(text: string, speech: Speech): string {
  const { minor } = speech;
  const spans = findUiBlocks(text, true);
  const older =
    minor < UI_BLOCKS_MINOR
      ? spans
      : spans.filter((span) => {
          const needs = needsOf(wholeBody(span));
          return needs.minor > minor || [...needs.caps].some((cap) => !speech.caps.has(cap));
        });
  const plain = replaceSpans(text, older, (span) => ({ kind: "text", text: uiPlainText(wholeBody(span)) }));
  if (plain.length <= MAX_TEXT || text.length > MAX_TEXT) {
    return plain;
  }
  let room = MAX_TEXT - replaceSpans(text, older, () => ({ kind: "text", text: "" })).length - BLOCK_OVERHEAD * older.length;
  return replaceSpans(text, older, (span) => {
    const shown = cutUnits(uiPlainText(wholeBody(span)), Math.max(room, 0));
    room -= shown.length;
    return { kind: "text", text: shown };
  });
}

/** What a block takes of a message beyond its words: its fences, and the line breaks that set its plain text apart as a paragraph. */
const BLOCK_OVERHEAD = 20;

/** The line that follows a block which lost its last components to fit (rule 271), so a reader knows there was more. */
export const UI_TRIMMED_NOTE = "(Some of this was cut to fit.)";
/** What the note takes of a message: its line breaks and its words. */
const TRIMMED_NOTE_UNITS = UI_TRIMMED_NOTE.length + 2;

/** The first block within `part` UTF-16 code units; when it loses components to fit, within what the note after it leaves. */
function fitBlock(body: string, part: number): UiNormalized {
  const fits = normalizeUiBlock(body, part);
  return fits.kind === "block" && fits.trimmed === true ? normalizeUiBlock(body, Math.max(part - TRIMMED_NOTE_UNITS, 0)) : fits;
}

/** The most Connect cards the loop adds under a reply (rule 291): a reply that names more apps than this has the first. */
export const MAX_CONNECT_CARDS = 3;

/** The apps (or `email`) whose Connect card a message's text draws: those of its first block, as it is committed. */
export function connectCardsIn(text: string): string[] {
  const first = findUiBlocks(normalizeUiText(text))[0];
  const reading = first === undefined || first.open ? undefined : validateUiBlock(first.body);
  if (reading === undefined || reading.kind !== "ui") {
    return [];
  }
  const found = (node: UiNode): string[] => {
    if (node.type === "Connect") {
      return [node.provider];
    }
    return node.type === "Stack" ? node.children.flatMap(found) : [];
  };
  return found(reading.root);
}

/**
 * The fenced block of a Connect card for each of `providers` (rule 291), in a message of its own after a reply that needs the person to connect them:
 * empty where none is valid. The loop writes it itself, so the card never depends on the model remembering to.
 */
export function connectCardBlock(providers: readonly string[]): string {
  const cards = [...new Set(providers)].filter((provider) => CONNECT_APP.test(provider)).slice(0, MAX_CONNECT_CARDS);
  if (cards.length === 0) {
    return "";
  }
  const body = writeBlock({ type: "Stack", children: cards.map((provider) => ({ type: "Connect", provider })) });
  return `\`\`\`${UI_FENCE}\n${body}\n\`\`\``;
}

/**
 * A message's text as the loop commits it (rule 271): its first block normalized, closed if the model never closed it, and every later
 * block as its plain text, since a message holds at most one. The message stays within a frame's text (`MAX_TEXT`) as committed and as
 * every connection reads it, plain text included (rule 275): the words around the blocks stay as they are, and the blocks share what room
 * is left, each cut to its part (`normalizeUiBlock`), so a block that expands far past what it is written in cannot make a message no
 * connection can be sent.
 */
export function normalizeUiText(text: string): string {
  const spans = findUiBlocks(text, true);
  let room = MAX_TEXT - replaceSpans(text, spans, () => ({ kind: "text", text: "" })).length - BLOCK_OVERHEAD * spans.length;
  const fitted = replaceSpans(text, spans, (span, index) => {
    const part = Math.max(room, 0);
    const normalized: UiNormalized = index === 0 ? fitBlock(span.body, part) : { kind: "text", text: cutUnits(uiPlainText(span.body), part) };
    room -=
      normalized.kind === "block"
        ? Math.max(normalized.body.length, uiPlainText(normalized.body).length) + (normalized.trimmed === true ? TRIMMED_NOTE_UNITS : 0)
        : normalized.text.length;
    return normalized;
  });
  return withinMessage(fitted);
}

/**
 * The backstop of `normalizeUiText`: `text` itself where it, written and as plain text, is within a frame's text, else its plain text cut
 * to one. Each block is cut to its part before this, so it is only ever reached if those parts were wrong; it keeps the message whole
 * whatever they did.
 */
export function withinMessage(text: string): string {
  return text.length <= MAX_TEXT && uiMessagePlainText(text).length <= MAX_TEXT ? text : cutUnits(uiMessagePlainText(text), MAX_TEXT);
}
