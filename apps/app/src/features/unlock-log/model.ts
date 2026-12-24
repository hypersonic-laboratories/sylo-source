/**
 * What the Unlock Log screen draws, shaped from the log as the core read it (core/unlock-log): the checks first, then the entries, newest
 * first, by day. One screen, two sources (./source.ts): a signed-in build hands this the core's snapshot, the sample-data build a sample of
 * the same shape. Nothing here reads, opens or checks anything.
 *
 *   const view = logView(source.log, { through, shown: 50, filter: "all" }, { now: Date.now() });
 *
 * - Every sentence about who opened what, when, for what, why an entry is suspect and how a check came out is the core's
 *   (core/unlock-log/words.ts), whole and unedited. What the screen adds is in ./copy.ts.
 * - A suspect entry, a receipt that doesn't check out and a failed check each carry a standing here, so the screen marks them with colour,
 *   a glyph and the core's words together. A suspect entry stays where it happened, and nothing folds its reasons.
 * - Nothing is dropped: an entry's `facts` hold every member the core gave of it.
 * - Entries that arrive while the list is being read wait behind a count (`held`): the list never moves under a reading eye.
 */
import type { LoggedIntent, LogItem, ReleaseCheck, ScopeEpoch, UnlockLogEntry } from "@/core/unlock-log/entries";
import type { ReleasesCheck } from "@/core/unlock-log/receipts";
import type { UnlockLogChecks, UnlockLogFork, UnlockLogSnapshot } from "@/core/unlock-log/unlock-log-core";

import { checkParts, checkWords, deviceWords, entryWords, failureWords, forkWords, hourStyle, LOG_WORDS, scopeWord } from "../../core/unlock-log/words";
import { COPY, entriesOf, FIELD, fileLine, keyLine, lastRead, newEntries, numberOf, recordLine, releasesOf, validFrom, validUntil, writerWords } from "./copy";

/** How many entries the list shows at first, and adds each time the person asks for older ones. */
export const PAGE = 50;

/**
 * How a line or an entry stands: checked and fine, plain (nothing to say either way), waiting on something, worth a look, or a problem.
 * Only `good` may carry a tick, and only where the core's own check says so.
 */
export type Tone = "good" | "plain" | "waiting" | "caution" | "problem";

/** A field of an entry or of the checks: its name and its lines, each shown whole. */
export interface Fact {
  readonly label: string;
  readonly lines: readonly string[];
  readonly note?: string;
  /** Its lines are ids or names from the protocol: set in a fixed-width face, and never broken to fit. */
  readonly isCode?: boolean;
}

/** One line of the checks: the core's sentence and how it stands. */
export interface CheckLine {
  readonly key: string;
  readonly text: string;
  readonly tone: Tone;
}

/** A fork, for the person to look into: what the core found in its own words, the two hashes, and the control over the key that showed it. */
export interface ForkView {
  readonly lines: readonly string[];
  readonly facts: readonly Fact[];
  /** Only while no head lists the key any more; the core's words for the control and for what it does. */
  readonly setAside?: { readonly key: string; readonly action: string; readonly note: string };
}

export interface Summary {
  /** A problem (a failed check or a suspect entry), every check passed, or neither: something not checked yet, or nothing to check. */
  readonly standing: "problem" | "checked" | "open";
  readonly lines: readonly CheckLine[];
  /** How many entries of the whole log are shown as suspect, with the line that says so. */
  readonly suspects: number;
  readonly suspectsLine?: string;
  /** The log was refused for a fork: never folded, since nothing else of the log is shown until it is looked into. */
  readonly fork?: ForkView;
  /** Everything else the checks hold, one press away. */
  readonly facts: readonly Fact[];
  /** The checks as one sentence for a screen reader, problems first. */
  readonly label: string;
}

export type EntryGlyph = "permission" | "opened" | "changed" | "released" | "unknown" | "sealed";

export interface EntryRow {
  readonly seq: number;
  readonly glyph: EntryGlyph;
  /** Suspect (the core's rule 78), a receipt that doesn't check out, one whose link can't be checked, or none of these. */
  readonly standing: "plain" | "suspect" | "failed" | "caution";
  /** The core's words for it (`entryWords`). */
  readonly what: string;
  readonly who: string;
  readonly when: string;
  readonly detail?: string;
  /** How a release's receipt stands, for the glyph beside the core's line about it. */
  readonly check?: Tone;
  /** Why it is suspect, each reason in the core's words; none when it isn't. */
  readonly suspect: readonly string[];
  /** Its time of day, in this device's locale and zone, under its day's heading. */
  readonly time: string;
  /** The whole row for a screen reader: that it is suspect and why come first. */
  readonly label: string;
  readonly facts: readonly Fact[];
}

export interface Day {
  /**
   * What the list draws this group by, unlike any other group's: the day, or the day and which run of it this is. The backend dates the
   * entries by its own clock (backend API spec, rule 65) and nothing holds those dates to the entries' order, so a day can come twice.
   */
  readonly key: string;
  /** The day in this device's zone, as YYYY-MM-DD. */
  readonly day: string;
  readonly title: string;
  readonly rows: readonly EntryRow[];
}

export type Filter = "all" | "suspect";

/** What the screen holds between reads: the newest entry it shows, how many it shows, and whether only suspect ones. */
export interface Reading {
  /** The `seq` of the newest entry on screen; later ones wait behind the count. Undefined: show whatever is there. */
  readonly through: number | undefined;
  readonly shown: number;
  readonly filter: Filter;
}

export interface Clock {
  readonly now: number;
  /** An IANA zone and a locale, for the tests; the device's own when absent. */
  readonly zone?: string;
  readonly locale?: string;
}

export type LogView =
  /** This build or device can't read the log. */
  | { readonly kind: "unavailable"; readonly words: string }
  /** The first read is on its way: nothing is known yet. */
  | { readonly kind: "reading"; readonly words: string }
  /** The first read failed (the backend not reached, or this device's storage or check): nothing to show from before. */
  | { readonly kind: "unreached"; readonly words: string }
  | {
      readonly kind: "log";
      readonly summary: Summary;
      /** The last read failed, and why: what is shown is from the read before, and `lastRead` says when that was. */
      readonly unreachable?: string;
      readonly lastRead?: string;
      /** Entries that arrived since the list was last settled, waiting to be shown. */
      readonly held?: { readonly count: number; readonly text: string; readonly tone: "plain" | "problem" };
      readonly filter: Filter;
      readonly days: readonly Day[];
      /** Nothing has been opened: what that means. */
      readonly empty?: { readonly title: string; readonly line: string };
      /** How many older entries the list can still add. */
      readonly older: number;
    };

/** The screen's states and the log itself, from what the core read and what the screen holds. */
export function logView(log: UnlockLogSnapshot, reading: Reading, clock: Clock): LogView {
  if (log.status === "unavailable") {
    return { kind: "unavailable", words: LOG_WORDS.unavailable };
  }
  if (log.checks.chain === undefined) {
    return log.failure === undefined ? { kind: "reading", words: LOG_WORDS.reading } : { kind: "unreached", words: failureWords(log.failure, false) };
  }
  const say = sayer(clock);
  const all = log.entries;
  const suspects = all.filter((entry) => entry.suspect.length > 0);
  const filter: Filter = reading.filter === "suspect" && suspects.length > 0 ? "suspect" : "all";
  const through = reading.through ?? Number.POSITIVE_INFINITY;
  const visible = all.filter((entry) => entry.seq <= through);
  const waiting = all.length - visible.length;
  const waitingSuspects = suspects.filter((entry) => entry.seq > through).length;
  const listed = filter === "suspect" ? visible.filter((entry) => entry.suspect.length > 0) : visible;
  const page = listed.slice(0, Math.max(0, reading.shown));
  const isEmpty = log.status === "ready" && log.checks.chain.ok && all.length === 0;
  return {
    kind: "log",
    summary: summaryOf(log, suspects.length, say),
    ...(log.failure === undefined ? {} : { unreachable: failureWords(log.failure, true) }),
    ...(log.readAt === undefined ? {} : { lastRead: lastRead(say.recent(log.readAt)) }),
    ...(waiting > 0
      ? {
          held: {
            count: waiting,
            text: waitingSuspects > 0 ? `${newEntries(waiting)}. ${LOG_WORDS.suspect}: ${waitingSuspects}` : newEntries(waiting),
            tone: waitingSuspects > 0 ? ("problem" as const) : ("plain" as const),
          },
        }
      : {}),
    filter,
    days: byDay(page, say),
    ...(isEmpty ? { empty: { title: LOG_WORDS.empty, line: LOG_WORDS.intro } } : {}),
    older: listed.length - page.length,
  };
}

/**
 * The newest entry the list shows after this read, given the one it showed before. A list showing nothing takes whatever came; so does one
 * the person has just asked to read again. Otherwise it keeps its place and what is newer waits. A log that didn't pass its check shows
 * no entries, and starts again from whatever passes next.
 */
export function shownThrough(before: number | undefined, log: UnlockLogSnapshot, isAsking: boolean): number | undefined {
  if (log.status === "unavailable" || log.checks.chain?.ok !== true) {
    return undefined;
  }
  const top = log.entries[0]?.seq ?? 0;
  return before === undefined || before === 0 || isAsking ? top : before;
}

/**
 * The checks as lines, each the core's own sentence with how it stands. The core names the check each line speaks of (`checkParts`), so a
 * line's standing comes from the state it speaks of and never from reading its words.
 */
export function checkLines(checks: UnlockLogChecks): CheckLine[] {
  const { chain } = checks;
  const counted = new Map<string, number>();
  return checkParts(checks).map((said): CheckLine => {
    const at = counted.get(said.part) ?? 0;
    counted.set(said.part, at + 1);
    const key = `${said.part}-${at}`;
    switch (said.part) {
      case "chain":
        return { key, text: said.text, tone: chain?.ok === true ? (chain.seq > 0 ? "good" : "plain") : "problem" };
      case "releases":
        return { key, text: said.text, tone: releasesTone(checks.releases, said.isProblem, chain?.ok === true) };
      case "aside":
        return { key, text: said.text, tone: "plain" };
      case "restart":
        return { key, text: said.text, tone: "caution" };
    }
  });
}

/**
 * How the releases' line stands. A log that failed its own check keeps what the core last said of the releases (the read before it), about
 * entries no longer shown: the sentence stays the core's, and it carries no tick.
 */
function releasesTone(check: ReleasesCheck, isProblem: boolean, isLogOk: boolean): Tone {
  if (isProblem) {
    return "problem";
  }
  if (check.state === "matched") {
    return isLogOk ? "good" : "plain";
  }
  return check.state === "pending" || check.state === "unknown" ? "waiting" : "plain";
}

function summaryOf(log: UnlockLogSnapshot, suspects: number, say: Sayer): Summary {
  const lines = checkLines(log.checks);
  const { isProblem } = checkWords(log.checks);
  const hasProblem = isProblem || lines.some((line) => line.tone === "problem");
  const suspectsLine = suspects > 0 ? `${LOG_WORDS.suspect}: ${entriesOf(suspects)}` : undefined;
  const standing = hasProblem || suspects > 0 ? "problem" : lines.length > 0 && lines.every((line) => line.tone === "good") ? "checked" : "open";
  // what is wrong is heard first
  const heard = [...lines.filter((line) => line.tone === "problem"), ...lines.filter((line) => line.tone !== "problem")];
  return {
    standing,
    lines,
    suspects,
    ...(suspectsLine === undefined ? {} : { suspectsLine }),
    ...(log.checks.chain?.ok === false && log.checks.chain.fork !== undefined ? { fork: forkView(log.checks.chain.fork) } : {}),
    facts: checkFacts(log, say),
    label: sentences([COPY.checks, suspectsLine, ...heard.map((line) => line.text)]),
  };
}

function forkView(fork: UnlockLogFork): ForkView {
  const { lines, setAside } = forkWords(fork);
  return {
    lines,
    facts: [
      { label: FIELD.heldHash, lines: [fork.held], isCode: true },
      { label: FIELD.servedHash, lines: [fork.served], isCode: true },
    ],
    ...(setAside === undefined || fork.pin === undefined ? {} : { setAside: { key: fork.pin.key, ...setAside } }),
  };
}

/** Everything the checks hold beyond their sentences: when the log was read, how far it was checked, and the receipt chain's own numbers. */
function checkFacts(log: UnlockLogSnapshot, say: Sayer): Fact[] {
  const facts: Fact[] = [];
  const { chain, releases } = log.checks;
  if (log.readAt !== undefined) {
    facts.push({ label: FIELD.lastRead, lines: [say.full(log.readAt)] });
  }
  if (chain?.ok === true && chain.seq > 0) {
    facts.push({ label: FIELD.checkedTo, lines: [`${FIELD.entry} ${chain.seq}`] });
  }
  if (chain?.ok === false) {
    facts.push({ label: FIELD.refused, lines: [chain.code], isCode: true });
  }
  if (releases.state !== "unknown") {
    facts.push({ label: FIELD.recordSince, lines: [say.full(releases.since)] });
  }
  if (releases.state === "matched" || releases.state === "pending" || releases.state === "missing") {
    facts.push({ label: FIELD.latestRelease, lines: [numberOf(releases.head.seq)] }, { label: FIELD.receiptId, lines: [releases.head.id], isCode: true });
  }
  if (releases.state === "pending" || releases.state === "missing") {
    facts.push({ label: FIELD.notInLog, lines: [releasesOf(releases.missing)] });
  }
  if (releases.state === "broken") {
    facts.push({ label: FIELD.refused, lines: [releases.code], isCode: true });
  }
  for (const restart of releases.restarts) {
    facts.push({ label: FIELD.restart, lines: [say.full(restart.since)] }, { label: FIELD.recordBefore, lines: [validFrom(say.full(restart.before))] });
    if (restart.matched !== undefined) {
      facts.push({ label: FIELD.matchedBefore, lines: [numberOf(restart.matched.seq)], note: restart.matched.id });
    }
  }
  return facts;
}

/** One entry as its row: the core's words, how it stands, and every member the core gave of it. */
export function entryRow(entry: UnlockLogEntry, clock: Clock): EntryRow {
  return rowOf(entry, sayer(clock));
}

function rowOf(entry: UnlockLogEntry, say: Sayer): EntryRow {
  const words = entryWords(entry);
  const isSuspect = words.suspect.length > 0;
  const check = entry.kind === "release" && entry.receipt !== undefined ? checkTone(entry.check) : undefined;
  const standing = isSuspect ? "suspect" : check === "problem" ? "failed" : check === "caution" ? "caution" : "plain";
  return {
    seq: entry.seq,
    glyph: GLYPHS[entry.kind],
    standing,
    what: words.what,
    who: words.who,
    when: words.when,
    ...(words.detail === undefined ? {} : { detail: words.detail }),
    ...(check === undefined ? {} : { check }),
    suspect: words.suspect,
    time: say.time(entry.at),
    label: sentences([isSuspect ? LOG_WORDS.suspect : undefined, ...words.suspect, words.what, words.who, words.when, words.detail]),
    facts: entryFacts(entry, say),
  };
}

const GLYPHS: Readonly<Record<UnlockLogEntry["kind"], EntryGlyph>> = {
  intent: "permission",
  read: "opened",
  write: "changed",
  release: "released",
  other: "unknown",
  unopened: "sealed",
};

function checkTone(check: ReleaseCheck): Tone {
  if (typeof check === "object") {
    return "problem";
  }
  const tones: Readonly<Record<Exclude<ReleaseCheck, object>, Tone>> = {
    verified: "good",
    unlinked: "caution",
    "before-restart": "plain",
    repeated: "plain",
    unchecked: "waiting",
    uncheckable: "plain",
  };
  return tones[check];
}

/** The kinds of permission the core's sentence already names; any other is shown by its own name. */
const KNOWN_KINDS: ReadonlySet<string> = new Set(["session", "sub", "routine", "renewal", "task"]);

function entryFacts(entry: UnlockLogEntry, say: Sayer): Fact[] {
  const facts: Fact[] = [
    { label: FIELD.entry, lines: [numberOf(entry.seq)] },
    { label: FIELD.logged, lines: [say.full(entry.at)] },
    { label: FIELD.sentBy, lines: [writerWords(entry.writer)], note: COPY.asLabelled },
  ];
  switch (entry.kind) {
    case "intent":
      if (entry.intent !== undefined) {
        facts.push(...permissionFacts(entry.intent, say, false), { label: FIELD.permission, lines: [entry.intent.id], isCode: true });
      }
      break;
    case "read":
    case "write":
      if (entry.items.length > 0) {
        facts.push({ label: FIELD.items, lines: entry.items.map(itemLine), isCode: true });
      }
      facts.push({ label: FIELD.permission, lines: [entry.intent], isCode: true });
      if (entry.under !== undefined) {
        facts.push(...permissionFacts(entry.under, say, true));
      }
      break;
    case "release":
      if (entry.receipt !== undefined) {
        facts.push(
          { label: FIELD.receipt, lines: [numberOf(entry.receipt.seq)] },
          { label: FIELD.due, lines: [say.full(entry.receipt.due)] },
          { label: FIELD.released, lines: [say.full(entry.receipt.at)], note: COPY.serviceClock },
          ...keyFacts(entry.receipt.scopes),
          { label: FIELD.receiptId, lines: [entry.receipt.id], isCode: true },
          { label: FIELD.permission, lines: [entry.receipt.intent], isCode: true },
        );
      }
      if (typeof entry.check === "object") {
        facts.push({ label: FIELD.refused, lines: [entry.check.code], isCode: true });
      }
      if (entry.under !== undefined) {
        facts.push(...permissionFacts(entry.under, say, true));
      }
      break;
    case "other":
      facts.push({ label: FIELD.event, lines: [entry.event], isCode: true });
      break;
    case "unopened":
      facts.push({ label: FIELD.refused, lines: [entry.code], isCode: true });
      break;
  }
  return facts;
}

/**
 * A permission a device signed and logged: who signed it, its kind, when it holds, which key versions it names, and its routine. The
 * permission's own entry says its kind in the core's sentence, so there only a kind the core has no sentence for is named. A read, a change
 * or a release says only whose permission or which routine it was under: its kind is named (`isUnder`), by the protocol's name for it.
 */
function permissionFacts(intent: LoggedIntent, say: Sayer, isUnder: boolean): Fact[] {
  const device = intent.device;
  return [
    { label: FIELD.signedBy, lines: [deviceWords(device)] },
    ...(device.kind === "unlisted" ? [] : [{ label: FIELD.device, lines: [device.id], isCode: true }]),
    ...(KNOWN_KINDS.has(intent.kind) && !isUnder ? [] : [{ label: FIELD.kind, lines: [intent.kind], isCode: true }]),
    { label: FIELD.valid, lines: [validFrom(say.full(intent.nbf)), validUntil(say.full(intent.exp))] },
    ...keyFacts(intent.scopes),
    ...(intent.routine === undefined ? [] : [{ label: FIELD.routine, lines: [intent.routine.id], isCode: true }]),
  ];
}

function keyFacts(scopes: readonly ScopeEpoch[]): Fact[] {
  return scopes.length === 0 ? [] : [{ label: FIELD.keys, lines: scopes.map((each) => keyLine(scopeWord(each.scope), each.epoch)), isCode: true }];
}

function itemLine(item: LogItem): string {
  const part = scopeWord(item.scope);
  return "blob" in item ? fileLine(part, item.blob) : recordLine(part, item.kind, item.id, item.version);
}

/**
 * The entries under the day each was logged in this device's zone, in the log's own order, newest first. An entry is never moved to sit
 * with its day: where the backend's dates go back and forth, a day's heading comes again, each run a group of its own.
 */
function byDay(entries: readonly UnlockLogEntry[], say: Sayer): Day[] {
  const days: { key: string; day: string; title: string; rows: EntryRow[] }[] = [];
  const runs = new Map<string, number>();
  for (const entry of entries) {
    const day = say.dayKey(entry.at);
    let group = days.at(-1);
    if (group === undefined || group.day !== day) {
      const run = (runs.get(day) ?? 0) + 1;
      runs.set(day, run);
      group = { key: run === 1 ? day : `${day}~${run}`, day, title: say.dayTitle(entry.at, day), rows: [] };
      days.push(group);
    }
    group.rows.push(rowOf(entry, say));
  }
  return days;
}

/** Sentences joined for a screen reader: each ends once, whether or not it brought its own full stop. */
function sentences(parts: readonly (string | undefined)[]): string {
  return parts
    .filter((part): part is string => part !== undefined && part !== "")
    .map((part) => (/[.!?…]$/.test(part) ? part : `${part}.`))
    .join(" ");
}

interface Sayer {
  /** A time of day: "07:00", or "7:00 AM" on a twelve-hour clock. */
  time(at: number): string;
  /** A moment in full, to the second, with its zone: for the detail. */
  full(at: number): string;
  /** A time of day when it was today, its day and time otherwise. */
  recent(at: number): string;
  dayKey(at: number): string;
  dayTitle(at: number, key: string): string;
}

/** How times are said: in the device's locale and zone, or the ones a test names. */
function sayer(clock: Clock): Sayer {
  const zone = clock.zone === undefined ? {} : { timeZone: clock.zone };
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(clock.locale, { ...options, ...zone });
  const hour = hourStyle(clock.locale);
  const time = format({ hour, minute: "2-digit" });
  const full = format({
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour,
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  });
  const moment = format({ weekday: "short", day: "numeric", month: "short", hour, minute: "2-digit" });
  const thisYear = format({ weekday: "long", day: "numeric", month: "long" });
  const anotherYear = format({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const parts = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit", day: "2-digit", ...zone });
  const dayKey = (at: number): string => {
    const found = new Map(parts.formatToParts(new Date(at)).map((part) => [part.type, part.value]));
    return `${found.get("year") ?? ""}-${found.get("month") ?? ""}-${found.get("day") ?? ""}`;
  };
  const today = dayKey(clock.now);
  const yesterday = dayBefore(today);
  return {
    time: (at) => time.format(new Date(at)),
    full: (at) => full.format(new Date(at)),
    recent: (at) => (dayKey(at) === today ? time.format(new Date(at)) : moment.format(new Date(at))),
    dayKey,
    dayTitle: (at, key) => {
      if (key === today) {
        return COPY.today;
      }
      if (key === yesterday) {
        return COPY.yesterday;
      }
      return (key.slice(0, 4) === today.slice(0, 4) ? thisYear : anotherYear).format(new Date(at));
    },
  };
}

/** The calendar day before a YYYY-MM-DD day, whatever the zone's clocks did that night. */
function dayBefore(key: string): string {
  const [year = 0, month = 1, day = 1] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}
