// One search, written once by the model, as each provider's search takes it: Gmail's operators and Outlook's KQL differ, and a date in either is a day
// on the person's own clock, never the provider's (Gmail reads `after:2026/10/01` as midnight in California). Used by the clients' `query`.
import type { CountWindow, ProviderQuery, SearchScope } from "./mail-client.ts";
import { addDays, dayOf, instantOf, type WallTime, wallTime, zoneReader } from "./zoned.ts";

/** A date operator's day as Gmail writes it, `2026/10/01`, or as the model often does, `2026-10-01` (one-digit month and day too). */
const DATE = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/;

/** The query in parts: the even ones outside quotes, the odd ones quoted phrases (with their quotes), which are words to find and never rewritten. */
export function quotedParts(query: string): string[] {
  return query.split(/("[^"]*")/);
}

/** The day a date operator names, or undefined for text that is no real day. */
export function dateDay(text: string): WallTime | undefined {
  const match = text.match(DATE);
  return match === null ? undefined : dayOf(`${match[1]}-${(match[2] ?? "").padStart(2, "0")}-${(match[3] ?? "").padStart(2, "0")}`);
}

/** A day as `YYYY-MM-DD`. */
export function isoDay(wall: Pick<WallTime, "year" | "month" | "day">): string {
  return `${wall.year}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
}

/** Today on the person's clock, at its midnight. */
export function today(scope: SearchScope): WallTime {
  const now = wallTime(scope.now, zoneReader(scope.zone));
  return { ...now, hour: 0, minute: 0 };
}

/** The day `count` units (`d` days, `w` weeks, `m` months, `y` years) before today on the person's clock; undefined for a unit no provider takes. */
export function daysBack(scope: SearchScope, count: number, unit: string): WallTime | undefined {
  const from = today(scope);
  switch (unit.toLowerCase()) {
    case "d":
      return addDays(from, -count);
    case "w":
      return addDays(from, -7 * count);
    case "m":
      return monthsBack(from, count);
    case "y":
      return monthsBack(from, 12 * count);
    default:
      return undefined;
  }
}

/** The same day `months` months earlier, the month's last day where it has fewer. */
function monthsBack(from: WallTime, months: number): WallTime {
  const index = from.year * 12 + (from.month - 1) - months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { ...from, year, month, day: Math.min(from.day, last) };
}

/**
 * The search as Gmail takes it: a date of `after:`, `before:` (and their old names `newer:`, `older:`) as the instant the day starts on the person's clock, in
 * the epoch seconds Gmail takes, since Gmail reads a written date in Pacific time; with `--day`, the day's span the same way, the asked search grouped so a top-level
 * OR in it cannot lift the day off the other side. A quoted phrase is never touched. Gmail takes everything else, so nothing is dropped.
 */
export function gmailScoped(asked: string, scope: SearchScope): ProviderQuery {
  const reader = zoneReader(scope.zone);
  const dated = quotedParts(asked)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(/(^|[\s({-])(after|before|newer|older):(\S+?)(?=$|[\s)}])/gi, (whole, before: string, name: string, value: string) => {
            const day = dateDay(value);
            return day === undefined ? whole : `${before}${name}:${Math.floor(instantOf(day, reader) / 1000)}`;
          }),
    )
    .join("");
  return { query: scope.day === undefined ? dated : dayQuery(dated.trim(), scope.day.window), dropped: [] };
}

/** A search kept to one span: grouped, so a top-level OR in it cannot lift the span off the other side, and the span in epoch seconds as Gmail takes them. */
export function dayQuery(asked: string, window: CountWindow): string {
  const within = `after:${Math.floor(window.from / 1000)} before:${Math.floor(window.to / 1000)}`;
  return asked === "" ? within : `(${asked}) ${within}`;
}

/** Gmail's operators Outlook's search has no form for: an unread state, a star, a folder or a label. Each is left out, and the search says so. */
const OUTLOOK_DROPS = /^-?(?:is|in|label|category|folder):\S+$/i;
/** The Drafts folder, however the model writes it: what Outlook lists from the folder itself (never with a minus, which asks for everything else). */
const DRAFTS_FOLDER = /^(?:in:drafts?|is:draft|label:drafts?)$/i;
/** Junk Email, however the model writes it (Gmail's `in:spam` and the spellings its search mistakes): listed from the folder itself, as Drafts is. */
const JUNK_FOLDER = /^(?:in|is|label|folder|category):(?:spam|junk)$/i;
/** Gmail's `in:anywhere`: the whole mailbox and Junk Email with it. */
const ANYWHERE = /^in:anywhere$/i;

/**
 * The search as Outlook's KQL takes it (Graph's `$search`), from the Gmail-style search the model writes for every account: `has:attachment` as
 * `hasAttachments:true`; `newer_than:7d` and `after:2026/10/01` as `received>=` the day on the person's clock, `older_than:` and `before:` as `received<`; `from:`,
 * `to:`, `subject:` and words as they are. Drafts and Junk Email (`in:drafts`, `in:spam`) pick the folder searched, and `in:anywhere` adds Junk Email to the whole
 * mailbox. Any other state, folder or label (`is:unread`, `in:inbox`, `label:work`) is left out and named, since Graph's search has no form for it and cannot be
 * joined with a filter on messages. With `--day`, the day's span the same way. A quoted phrase is never touched.
 */
export function outlookQuery(asked: string, scope: SearchScope): ProviderQuery {
  const dropped: string[] = [];
  let folder: ProviderQuery["folder"];
  const written = quotedParts(asked)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .replace(/(^|[\s(])([^\s()]+)(?=[\s()]|$)/g, (_whole, before: string, word: string) => {
              // Graph searches one folder by its address, not by a word: a Drafts, Junk or anywhere operator picks where to look and leaves the search.
              const named = folderNamed(word);
              if (named !== undefined) {
                folder = narrowest(folder, named);
                return before;
              }
              const kql = outlookWord(word, scope);
              if (kql === undefined) {
                dropped.push(word);
                return before;
              }
              return `${before}${kql}`;
            })
            .replace(/\s+/g, " "),
    )
    .join("");
  // A word left out can leave an OR or an AND with nothing on one side, or an empty group, which KQL refuses.
  const query = dropped.length === 0 && folder === undefined ? written.trim() : tidied(written);
  const inFolder = folder === undefined ? {} : { folder };
  if (scope.day === undefined) {
    return { query, dropped, ...inFolder };
  }
  const first = dayOf(scope.day.text);
  const span = first === undefined ? "" : `received>=${isoDay(first)} received<${isoDay(addDays(first, 1))}`;
  return { query: query === "" ? span : `(${query}) ${span}`, dropped, ...inFolder };
}

/** The place an operator asks Outlook to look in, where it is one Graph lists by its address. */
function folderNamed(word: string): ProviderQuery["folder"] {
  if (DRAFTS_FOLDER.test(word)) {
    return "drafts";
  }
  if (JUNK_FOLDER.test(word)) {
    return "junk";
  }
  return ANYWHERE.test(word) ? "anywhere" : undefined;
}

/** Of two places a search was told to look, the narrower, whatever their order: Drafts, then Junk Email, then everywhere. */
function narrowest(held: ProviderQuery["folder"], named: NonNullable<ProviderQuery["folder"]>): NonNullable<ProviderQuery["folder"]> {
  const order = ["drafts", "junk", "anywhere"] as const;
  return held === undefined || order.indexOf(named) < order.indexOf(held) ? named : held;
}

/** A search with words left out of it, without an OR or an AND left with nothing on a side, or a group left empty. */
function tidied(query: string): string {
  let text = query;
  // Each pass can leave another to take away, as in `((is:unread) OR from:bo)`; a search holds a few groups at most.
  for (let pass = 0; pass < 4; pass += 1) {
    text = text
      .replace(/\b(?:OR|AND)(?:\s+(?:OR|AND)\b)+/g, "OR")
      .replace(/\(\s*(?:OR|AND)\b/g, "(")
      .replace(/\b(?:OR|AND)\s*\)/g, ")")
      .replace(/\(\s*\)/g, "")
      .replace(/^\s*(?:OR|AND)\b|\b(?:OR|AND)\s*$/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }
  return text;
}

/** One unquoted word of a search as KQL takes it; undefined for one Outlook has no form for. */
function outlookWord(word: string, scope: SearchScope): string | undefined {
  if (OUTLOOK_DROPS.test(word)) {
    return undefined;
  }
  if (/^has:attachments?$/i.test(word)) {
    return "hasAttachments:true";
  }
  const day = receivedDay(word, scope);
  if (day === null) {
    return word;
  }
  return day === undefined ? undefined : `received${day.from ? ">=" : "<"}${isoDay(day.wall)}`;
}

/**
 * The day a date word names on the person's clock, and whether it is the first day kept (`newer_than:`, `after:`, `newer:`) or the first left out (`older_than:`,
 * `before:`, `older:`); null for a word that is no date word, undefined for a date word whose date is no day.
 */
function receivedDay(word: string, scope: SearchScope): { readonly wall: WallTime; readonly from: boolean } | null | undefined {
  const relative = word.match(/^(newer_than|older_than):(\d{1,4})([dwmy])$/i);
  const dated = word.match(/^(after|before|newer|older):(\S+)$/i);
  if (relative === null && dated === null) {
    return null;
  }
  const name = (relative?.[1] ?? dated?.[1] ?? "").toLowerCase();
  const wall = relative === null ? dateDay(dated?.[2] ?? "") : daysBack(scope, Number(relative[2]), relative[3] ?? "");
  return wall === undefined ? undefined : { wall, from: ["newer_than", "after", "newer"].includes(name) };
}
