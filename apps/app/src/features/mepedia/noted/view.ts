/**
 * What the list of lines shows, worked out from a source's state: every word on the screen, the lines grouped by when they were noted,
 * the search and the filters, what is on its way for each line and what became of it, and what is said aloud when something ends. Plain
 * functions, so every state and every sentence can be read here and checked without a screen.
 *
 *   const view = notedView(state, { name, now, query, filter, can });
 *   view.notice     // nothing to list: why, in words (not connected, sealed, an older Sylo, couldn't be read, nothing noted yet)
 *   view.sections   // Recently learned (the last week) · then by month
 *   rowDoingWords(doing, name) · putBackView(putBack, name) · forgetAllView(state, name) · exportView(…)
 *
 * Who or what a line is about (its subjects) is drawn as chips under it, the main one first (`subjectChips`), heard with the line
 * (`subjectsHeard`), searched with its words, and filtered by: one chip for each subject the lines name, grouped by kind as the palette
 * groups them (People, Places, Plans, Work, Interests), and "Not filed" for the lines that name none.
 *
 * WHAT THESE WORDS MAY SAY ABOUT FORGETTING, and no more (each is true of how your Sylo keeps notes):
 * - a forgotten note's words leave your Sylo at once;
 * - they leave the stored history kept apart from your Sylo as soon as your Sylo reaches it, and are not sent there again;
 * - forgetting one note can be undone for ten minutes, from the device that still has its words;
 * - backups can hold a copy for a limited time.
 * They never say a note is gone everywhere, gone from backups, that nothing of it is left, that it can't return, that forgetting
 * everything covers anything but the notes listed here, or that the AI model never had it.
 *
 * Every sentence is whole per case (no fragments glued round a number).
 */

import { plural, t } from "@lingui/core/macro";
import { SYLO_SUBJECT } from "@sylo/mepedia/seed";
import type { NoteSubjectKind } from "@sylo/protocol/client/frames";
import { subjectKey } from "@sylo/protocol/client/keeping";
import { i18n } from "@/i18n";
import { DAY, date, dayLabel, dayWords, stamp, startOfDay } from "../../things/time";
import { GROUPS, type Group, groupOf } from "../groups";
import { factWords, kindWordOf } from "../words";
import { sensitiveFact } from "./hidden-words";
import type { NotedBy, NotedDoing, NotedExport, NotedHeld, NotedLine, NotedPutBack, NotedSaid, NotedState, NotedStatus, NotedSubject } from "./source";
import { subjectsInUse } from "./subjects";

/** The search shows from this many lines (a handful is read at a glance), and stays while it holds a question. */
export const SEARCH_FROM = 6;

/**
 * Which lines to show: one writer's, one topic's, both, or (null) every one; and, where `about` is given, the lines about one subject
 * (its name as names are compared, `subjectKey`), or with `NOT_FILED` the lines about none.
 */
export type NotedFilter = { by: NotedBy | null; topic: string | null; about?: string; faded?: true };
export const NO_FILTER: NotedFilter = { by: null, topic: null };
/** `about` for the lines that name no subject. No subject's compared name is empty (rule 183), so it is no subject's. */
export const NOT_FILED = "";

/** `filter` about `about`, or about anything where it is undefined. */
function withAbout(filter: NotedFilter, about: string | undefined): NotedFilter {
  const { about: _, ...rest } = filter;
  return about === undefined ? rest : { ...rest, about };
}

/** One subject a row names, as its chip draws it: the name, its kind, and whether it is the main one (marked only beside others). */
export type SubjectChipView = { key: string; name: string; kind: NoteSubjectKind; kindWord: string; main: boolean };

export type NotedRowView = {
  /** The line's own id: the row's key, so a row keeps its place and its state while the list changes round it. */
  id: string;
  /** The line as drawn: what is handed back to the source when something is asked of it. */
  line: NotedLine;
  /** The line, whole. */
  text: string;
  /** Under it: its topic, who wrote it when that isn't your Sylo, and when. */
  meta: string;
  /** When it stopped being current, or stops ("Ended Nov 3", "Replaced Nov 3", "Until Nov 3"; `endOf`): also in `meta`, and kept on a page's compact row, which leaves the rest of `meta` to the sheet. None for a fact with no end. */
  end?: string;
  /** What a screen reader hears for the row: the line, then its topic, who and when in a sentence. */
  label: string;
  /** The opened row's sentence: who wrote it, when, and when its words last changed. */
  origin: string;
  /** Who or what it is about, as chips: none for a line about nothing. */
  about: SubjectChipView[];
  /** A sensitive line is hidden until shown (rule 371): what stands in its place for a screen reader, and under it (no topic, no subjects). */
  hidden?: { label: string; meta: string };
};

export type NotedSectionView = { key: string; title: string; rows: NotedRowView[] };

export type NotedNotice = {
  kind: "unavailable" | "unreachable" | "empty" | "offline" | "locked" | "busy";
  title: string;
  line: string;
  /** A way to read again, by this name. */
  again?: string;
};

export type FilterChip = { key: string; label: string; selected: boolean; filter: NotedFilter; a11y: string; kind?: NoteSubjectKind };

/** The subjects the lines name, of one group of kinds: the group's word, then a chip for each. */
export type SubjectGroupView = { group: Group; label: string; chips: FilterChip[] };

export type NotedView = {
  /** The first read is on its way: the page's bones, never an empty list. */
  loading: boolean;
  /** What a screen reader hears for the bones. */
  loadingLabel: string;
  /** Nothing to list, and why. With it there are no sections. */
  notice?: NotedNotice;
  /** The page's sentence over the list. */
  lede?: string;
  /** How many lines are shown. */
  count?: string;
  /** Reading again: its name, whether that read is on its way, and whether it takes a press (not while any read is on its way). */
  again?: { label: string; reading: boolean; busy: boolean };
  /** Why the lines shown may be behind, or can't be changed just now: said under the count. */
  problem?: string;
  /** Whether a line can be added, corrected or forgotten right now; where not, `cant` is why, in a few words. */
  canChange: boolean;
  cant?: string;
  search?: {
    placeholder: string;
    /** Where it searches, for a screen reader: what is on this device, nothing more. */
    hint: string;
  };
  /**
   * Who wrote the lines, their topics, and who or what they are about (by kind group, with "Not filed"), to narrow the list by. Absent
   * when there is nothing to choose between.
   */
  filters?: { by: FilterChip[]; topics: FilterChip[]; subjects: SubjectGroupView[]; unfiled?: FilterChip };
  /** What the question and the filters found, once there is either. */
  result?: string;
  sections: NotedSectionView[];
  /** Faded facts exist (or are being shown): how many, and whether the list is of them. */
  faded?: { count: number; showing: boolean };
  /** Older lines to load: the control's name, whether they're on their way, and whether it takes a press (not while any read is). */
  more?: { label: string; loading: boolean; busy: boolean };
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** A month's section title, "March" or "March 2025": English keeps the app's own words, every other language reads through Intl. */
function monthTitle(d: Date, withYear: boolean): string {
  if (i18n.locale === "en") return withYear ? `${MONTHS[d.getMonth()]} ${d.getFullYear()}` : (MONTHS[d.getMonth()] ?? "");
  return i18n.date(d, withYear ? { month: "long", year: "numeric" } : { month: "long" });
}

/** A name at the start of a sentence ("Your Sylo notes…"). */
export function atStart(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * Whether your Sylo adds notes, as far as this device knows from the person's setting (../keeping/view `keepsOf`): it does (`on`),
 * "Remember new things" is off (`off`), it can't read the setting and so adds none (`unreadable`), or no setting has been read yet
 * (`unknown`).
 */
export type NotedKeeps = "on" | "off" | "unreadable" | "unknown";

/**
 * What your Sylo notes, said the same way over the list and where there is nothing in it yet. It never says your Sylo notes what it
 * judges worth keeping while it adds nothing: with remembering off, and while it can't read the setting, it says that; and until a
 * setting has been read it says only what the list is.
 */
export function notedLede(name: string, keeps: NotedKeeps = "on"): string {
  switch (keeps) {
    case "on":
      return t`${{ atStart: atStart(name) }} notes what it judges worth keeping, and what you ask it to.`;
    case "off":
      return t`“Remember new things” is off, so ${name} adds no new facts. It can still correct or forget one when you ask.`;
    case "unreadable":
      return t`${{ atStart: atStart(name) }} can’t read your setting for what it keeps, so it is adding no facts. Set it again under “What ${name} keeps”.`;
    case "unknown":
      return t`The facts ${name} keeps about you.`;
  }
}

/** Under "Nothing noted yet": the same, and where a note shows once there is one. */
function emptyLine(name: string, keeps: NotedKeeps, can: boolean): string {
  const lede = notedLede(name, keeps);
  switch (keeps) {
    case "on":
      return t`${lede} What it notes shows here.`;
    case "unknown":
      return t`What ${name} notes about you shows here.`;
    default:
      return can ? t`${lede} A fact you add yourself shows here.` : lede;
  }
}

/** A number never parts from its noun at a line's end: a non-breaking space holds "14 notes" together, here and in every sentence below. */
function countWords(n: number): string {
  return plural(n, { one: "1\u00A0fact", other: "#\u00A0facts" });
}

/** Whole days from `now`'s calendar day to `ms`'s (negative: before today). */
function daysFrom(now: number, ms: number): number {
  return Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
}

/** A line's section: the last week together (and a time ahead of this device's clock), else its month. */
function sectionOf(at: number, now: number): { key: string; title: string; recent: boolean } {
  if (daysFrom(now, at) > -7) return { key: "recent", title: t`Recently learned`, recent: true };
  const d = new Date(at);
  const thisYear = d.getFullYear() === new Date(now).getFullYear();
  return { key: `m${d.getFullYear()}-${d.getMonth()}`, title: monthTitle(d, !thisYear), recent: false };
}

/** When, as the row says it: the day in words within the last week ("Today, 9:41 AM"), the date before. */
export function whenOf(at: number, now: number, recent: boolean): string {
  return `${recent ? dayLabel(at, now) : dayWords(at, now)}, ${stamp(at)}`;
}

/** A line as a sentence to hear: its own full stop where it has one, else one added, so who and when never run on from it. */
function spoken(text: string): string {
  const said = text.trim();
  return /[.!?…]$/.test(said) ? said : `${said}.`;
}

/** A kind as a word inside a sentence, with its article: "a person", "an organization". */
export function aKind(subject: { readonly kind: NoteSubjectKind; readonly name: string }): string {
  const word = kindWordOf(subject).toLowerCase();
  return /^[aeiou]/.test(word) ? t`an ${word}` : t`a ${word}`;
}

/** A line's subjects as chips: the main one marked only where there are others to tell it from. */
export function subjectChips(about: readonly NotedSubject[] | undefined): SubjectChipView[] {
  // there is one Sylo for now, so a fact says nothing by naming it: its chip is left off (the Sylo's own filter, in All notes, stays)
  const all = (about ?? []).filter((subject) => !(subject.kind === SYLO_SUBJECT.kind && subject.name === SYLO_SUBJECT.name));
  return all.map((subject, i) => ({
    key: `${i}:${subjectKey(subject.name)}`,
    name: subject.name,
    kind: subject.kind,
    kindWord: kindWordOf(subject),
    main: i === 0 && all.length > 1,
  }));
}

/** Who or what a line is about, as a sentence to hear: "About Ana, a person." or "Mainly about Ana, a person; also Lisbon, a place." */
export function subjectsHeard(about: readonly NotedSubject[] | undefined, now?: number): string {
  const [main, ...others] = about ?? [];
  if (main === undefined) return "";
  // a page named by a date is said as a date is everywhere: "Jun 14", not "14 June"
  const one = (subject: NotedSubject) => {
    const named = now === undefined ? subject.name : factWords(subject.name, now);
    const kind = aKind(subject);
    return t`${named}, ${kind}`;
  };
  const first = one(main);
  if (others.length === 0) return t`About ${first}.`;
  const also = others.map(one).join(t`, and `);
  return t`Mainly about ${first}; also ${also}.`;
}

/**
 * The facts of a page that are preferences (a like, a dislike, a habit or a taste), by id and in the page's order: the person's own page draws them
 * as a section of their own, in the same rows. Nothing new is kept for it; it is a view of the facts.
 *
 * A fact your Sylo typed is read as typed (`claim`, or the `diet` key). One it has not typed yet waits for the next sweep: its words are never read.
 */
export function preferenceIds(
  lines: readonly Pick<NotedLine, "id" | "text" | "claim" | "key" | "about">[],
  ids: readonly string[],
  _person?: string,
): string[] {
  const preferences = new Set(lines.filter((line) => (line.claim !== undefined ? line.claim === "preference" : line.key === "diet")).map((line) => line.id));
  return ids.filter((id) => preferences.has(id));
}

/**
 * When a fact stops being current, as its row says it: "Until Nov 3" while that day is still to come, "Ended Nov 3" once it has passed, and
 * "Replaced Nov 3" for a fact a newer one took the place of (rules 1015 and 1016). Nothing for a fact with no end.
 */
export function endOf(line: Pick<NotedLine, "until" | "replacedBy">, now: number): string | undefined {
  const [year, month, day] = (line.until ?? "").split("-").map(Number);
  if (line.until === undefined || year === undefined || month === undefined || day === undefined) return undefined;
  const at = new Date(year, month - 1, day).getTime();
  const words = dayWords(at, now);
  if (line.replacedBy !== undefined) return t`Replaced ${words}`;
  return at >= startOfDay(now) ? t`Until ${words}` : t`Ended ${words}`;
}

/** A day `YYYY-MM-DD` as the moment its local day starts, or undefined for anything else. */
function dayStart(day: string | undefined): number | undefined {
  if (day === undefined || !/^\d{4}-\d{2}-\d{2}$/u.test(day)) return undefined;
  const [year = 0, month = 0, of = 0] = day.split("-").map(Number);
  return new Date(year, month - 1, of).getTime();
}

/** What a fact needs to be placed in time: the day it was said (capability `fact_day`, whoever kept it) and when it was kept. Who kept it does not matter. */
type Dated = Pick<NotedLine, "day" | "at"> & { readonly by?: NotedLine["by"] };

/** The start of the local day a fact was said, when that is not the day it was kept; nothing for a fact with no known day or one said the day it was kept. */
function saidDay(line: Dated): number | undefined {
  const said = dayStart(line.day);
  return said === undefined || startOfDay(said) === startOfDay(line.at) ? undefined : said;
}

/**
 * When a fact was said, as its row says it: "Said Jul 14, 2024", the day of the message it was read from and not the day it was kept. Nothing for a
 * fact with no known day, or one said the day it was kept.
 */
export function saidOn(line: Dated, now: number): string | undefined {
  const said = saidDay(line);
  if (said === undefined) return undefined;
  const day = dayWords(said, now);
  return t`Said ${day}`;
}

/**
 * The moment a fact belongs to, the one rule for every grouping of facts by time (the growth index, the story, the front lists, an import's own
 * list): the start of the day it was said when that is not the day it was kept, else when it was kept. A history imported today is counted on the
 * days it was said, not in the year it was brought in.
 */
export function factTime(line: Dated): number {
  return saidDay(line) ?? line.at;
}

/** What a screen reader hears of who noted a line and when, each case a whole sentence (the end of a fact's time follows its own sentence). */
function heardOf(who: string | undefined, saidDayWords: string | undefined, when: string, end: string | undefined): string {
  const sentence = who === undefined ? t`Noted ${when}` : saidDayWords === undefined ? t`${who}, ${when}` : t`${who}, said ${saidDayWords}`;
  return end === undefined ? t`${sentence}.` : t`${sentence}. ${end}.`;
}

function rowOf(line: NotedLine, now: number, name: string, recent: boolean): NotedRowView {
  const said = saidOn(line, now);
  // a fact brought in says the day it was said (the card promises it), not the day it came in
  const when = said ?? whenOf(line.at, now, recent);
  const from = line.from;
  const brought = from ? t`Brought in from ${from}` : t`Brought in`;
  // a fact brought in that names its source has the source's chip (or its mark) to say so: "Brought in" under it would say it twice
  const sourced = (line.sources?.length ?? 0) > 0;
  const who = line.by === "you" ? t`You wrote this` : line.by === "import" && !sourced ? brought : undefined;
  const end = endOf(line, now);
  const meta = [line.topic, who, when, end].filter((part) => part !== undefined).join(" · ");
  const topic = line.topic;
  const about = topic === undefined ? "" : ` ${t`About ${topic}.`}`;
  const subjects = line.about === undefined ? "" : ` ${subjectsHeard(line.about, now)}`;
  const saidAt = saidDay(line);
  const heard = heardOf(who, saidAt === undefined ? undefined : dayWords(saidAt, now), when, end);
  const on = t`${{ date: date(line.at, now) }} at ${{ stamp: stamp(line.at) }}`;
  const sayDay = dayStart(line.day);
  const Name = atStart(name);
  const first =
    line.by === "you"
      ? t`You wrote this on ${on}.`
      : line.by === "import"
        ? said === undefined || sayDay === undefined
          ? t`${brought} on ${on}.`
          : t`${brought} on ${on}. Said ${{ date: date(sayDay, now) }}.`
        : t`${Name} noted this on ${on}.`;
  const origin =
    line.changed === undefined ? first : t`${first} Its words last changed on ${{ date: date(line.changed, now) }} at ${{ stamp: stamp(line.changed) }}.`;
  const sensitive = sensitiveFact();
  const hidden = line.sensitive === true ? { label: t`${sensitive}. ${heard}`, meta: [who, when].filter((part) => part !== undefined).join(" · ") } : undefined;
  const text = factWords(line.text, now);
  return {
    id: line.id,
    line,
    text,
    meta,
    ...(end === undefined ? {} : { end }),
    label: t`${{ spoken: spoken(text) }}${about}${subjects} ${heard}`,
    origin,
    about: subjectChips(line.about),
    ...(hidden === undefined ? {} : { hidden }),
  };
}

/** The lines as rows, in the order given, with no sections: a page's notes, drawn as the list draws each (../pages, ./PageNotes). */
export function rowsOf(lines: readonly NotedLine[], now: number, name: string): NotedRowView[] {
  return lines.map((line) => rowOf(line, now, name, sectionOf(line.at, now).recent));
}

/** The lines in their sections, in the order given (newest first): a section starts where the last week ends or the month changes. */
function sectionsOf(lines: readonly NotedLine[], now: number, name: string): NotedSectionView[] {
  const sections: NotedSectionView[] = [];
  const byKey = new Map<string, NotedSectionView>();
  for (const line of lines) {
    const section = sectionOf(line.at, now);
    let into = byKey.get(section.key);
    if (into === undefined) {
      into = { key: section.key, title: section.title, rows: [] };
      byKey.set(section.key, into);
      sections.push(into);
    }
    into.rows.push(rowOf(line, now, name, section.recent));
  }
  return sections;
}

/**
 * The lines to draw while the reader is down the page: the ones that arrived above the first line drawn wait, so nothing moves under a
 * reading eye; back at the top, or with nothing drawn yet, every line is drawn. `drawn` is the ids drawn last, in order: when the first
 * of them has been forgotten meanwhile, the next one still listed is where the reader is. The same list comes back as itself when none
 * waits.
 */
export function heldBelow(lines: readonly NotedLine[], drawn: readonly string[], away: boolean): readonly NotedLine[] {
  if (!away || drawn.length === 0) return lines;
  const listed = new Map(lines.map((line, i) => [line.id, i]));
  for (const id of drawn) {
    const from = listed.get(id);
    if (from !== undefined) return from > 0 ? lines.slice(from) : lines;
  }
  return lines;
}

/**
 * Whether the rows drawn changed under a finger: a line arrived, left or changed place, or the note under a line reads otherwise (your
 * Sylo or another device corrected it, or another store's note took its id). A line is the same object for as long as its note reads
 * the same, so the lines are compared as they are. A press on a row's acts rests after this: the act under the finger may be for a
 * note the person hasn't read.
 */
export function rowsMoved(before: readonly NotedLine[], after: readonly NotedLine[]): boolean {
  return before.length !== after.length || after.some((line, i) => line !== before[i]);
}

/**
 * What the page that forgets everything was last drawn for: the list, and a number that goes up each time the list changes. The hold is
 * for one list. It starts over, and rests, when the list changes in any way, not only in how many it holds: one note added and one
 * forgotten leave the count as it was.
 */
export type ShownList = { readonly lines: readonly NotedLine[]; readonly turn: number };

export function shownList(before: ShownList | undefined, lines: readonly NotedLine[]): ShownList {
  if (before === undefined) return { lines, turn: 0 };
  return before.lines === lines ? before : { lines, turn: before.turn + 1 };
}

/**
 * The lines whose words hold the whole question as written, ignoring case. A line's topic is searched with it, and the names of who or
 * what it is about.
 */
export function searchLines(lines: readonly NotedLine[], query: string): readonly NotedLine[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return lines;
  // a sensitive fact is hidden until shown, so a search never finds it by its words (rule 371)
  return lines.filter(
    (line) =>
      line.sensitive !== true &&
      (line.text.toLowerCase().includes(needle) ||
        (line.topic?.toLowerCase().includes(needle) ?? false) ||
        (line.about?.some((subject) => subject.name.toLowerCase().includes(needle)) ?? false)),
  );
}

/** Whether `line` is one `about` asks for: about that subject, or (`NOT_FILED`) about none. */
function isAbout(line: NotedLine, about: string): boolean {
  if (about === NOT_FILED) return line.about === undefined || line.about.length === 0;
  return line.about?.some((subject) => subjectKey(subject.name) === about) ?? false;
}

/** The lines one writer wrote, about one topic, about one subject (or none), or any of those together. */
export function filterLines(lines: readonly NotedLine[], filter: NotedFilter): readonly NotedLine[] {
  const { by, topic, about } = filter;
  if (by === null && topic === null && about === undefined) return lines;
  return lines.filter((line) => (by === null || line.by === by) && (topic === null || line.topic === topic) && (about === undefined || isAbout(line, about)));
}

/**
 * A filter that still has something to choose: a writer, topic or subject no longer among the lines is let go, and so is "Not filed"
 * once every line is filed (the lines chosen to file have left it).
 */
export function settledFilter(lines: readonly NotedLine[], filter: NotedFilter): NotedFilter {
  const by = filter.by !== null && lines.some((line) => line.by === filter.by) ? filter.by : null;
  const topic = filter.topic !== null && lines.some((line) => line.topic === filter.topic) ? filter.topic : null;
  const about = filter.about !== undefined && lines.some((line) => isAbout(line, filter.about as string)) ? filter.about : undefined;
  return by === filter.by && topic === filter.topic && about === filter.about
    ? filter
    : withAbout({ by, topic, ...(filter.faded ? { faded: true as const } : {}) }, about);
}

/** How many subjects of a group the filter row shows before it says how many more there are. */
export const GROUP_FOLD = 5;

/**
 * A group of subjects as the filter row draws it: folded to its `GROUP_FOLD` most named, the one chosen always among them (in the last place
 * where it isn't one of them), with how many more there are; every one of them while `open`. Search finds any subject by name too.
 */
export function foldedGroup(group: SubjectGroupView, open: boolean): { chips: FilterChip[]; more: number } {
  if (open || group.chips.length <= GROUP_FOLD) return { chips: group.chips, more: 0 };
  const top = group.chips.slice(0, GROUP_FOLD);
  const chosen = group.chips.find((chip) => chip.selected);
  const chips = chosen === undefined || top.includes(chosen) ? top : [...top.slice(0, GROUP_FOLD - 1), chosen];
  return { chips, more: group.chips.length - chips.length };
}

/** The subjects the lines name, by kind group in the palette's order, each group's most named first; and "Not filed" where it narrows. */
function subjectFilters(lines: readonly NotedLine[], filter: NotedFilter): { subjects: SubjectGroupView[]; unfiled?: FilterChip } {
  const inUse = subjectsInUse(lines);
  const subjects = GROUPS.flatMap((group) => {
    const chips = inUse
      .filter((each) => groupOf(each) === group.id)
      .map(
        (each): FilterChip => ({
          key: `s:${each.key}`,
          label: each.name,
          selected: filter.about === each.key,
          filter: withAbout(filter, filter.about === each.key ? undefined : each.key),
          a11y: t`Facts about ${{ name: each.name }}, ${{ aKind: aKind(each) }}`,
          kind: each.kind,
        }),
      );
    return chips.length === 0 ? [] : [{ group: group.id, label: group.label, chips }];
  });
  // "Not filed" narrows only where some lines are filed and some aren't: with none filed it is every line, with all filed none
  const unfiled = lines.filter((line) => isAbout(line, NOT_FILED)).length;
  const narrows = unfiled > 0 && unfiled < lines.length;
  return {
    subjects,
    ...(narrows || filter.about === NOT_FILED
      ? {
          unfiled: {
            key: "unfiled",
            label: t`Not filed`,
            selected: filter.about === NOT_FILED,
            filter: withAbout(filter, filter.about === NOT_FILED ? undefined : NOT_FILED),
            a11y: t`Facts not filed under anyone or anything`,
          },
        }
      : {}),
  };
}

function filtersOf(lines: readonly NotedLine[], filter: NotedFilter, name: string): NotedView["filters"] {
  const writers = (["sylo", "you", "import"] as const).filter((by) => lines.some((line) => line.by === by));
  const topics = [...new Set(lines.flatMap((line) => (line.topic === undefined ? [] : [line.topic])))].sort((a, b) => a.localeCompare(b));
  const { subjects, unfiled } = subjectFilters(lines, filter);
  if (writers.length < 2 && topics.length === 0 && subjects.length === 0 && unfiled === undefined) return undefined;
  const label: Record<NotedBy, string> = { sylo: atStart(name), you: t`You`, import: t`Brought in` };
  const heard: Record<NotedBy, string> = { sylo: t`Facts ${name} wrote`, you: t`Facts you wrote`, import: t`Facts brought in` };
  const by: FilterChip[] =
    writers.length < 2
      ? []
      : [
          { key: "all", label: t`All`, selected: filter.by === null, filter: { ...filter, by: null }, a11y: t`Facts by anyone` },
          ...writers.map((who) => ({ key: who, label: label[who], selected: filter.by === who, filter: { ...filter, by: who }, a11y: heard[who] })),
        ];
  return {
    by,
    // a topic is pressed on and pressed off: there is no "every topic" chip to keep in step
    topics: topics.map((topic) => ({
      key: `t:${topic}`,
      label: topic,
      selected: filter.topic === topic,
      filter: { ...filter, topic: filter.topic === topic ? null : topic },
      a11y: t`Facts about ${topic}`,
    })),
    subjects,
    ...(unfiled === undefined ? {} : { unfiled }),
  };
}

function resultWords(found: number, query: string, narrowed: boolean, loaded: number, more: boolean): string {
  const asked = query.trim();
  const said =
    found === 0
      ? asked === ""
        ? t`No fact here matches.`
        : narrowed
          ? t`No fact here matches with “${asked}”.`
          : t`No fact here has “${asked}”.`
      : asked !== "" && !narrowed
        ? plural(found, { one: `1\u00A0fact has “${asked}”.`, other: `#\u00A0facts have “${asked}”.` })
        : asked === ""
          ? plural(found, { one: "1\u00A0fact matches.", other: "#\u00A0facts match." })
          : plural(found, { one: `1\u00A0fact matches with “${asked}”.`, other: `#\u00A0facts match with “${asked}”.` });
  // older lines not loaded yet were not looked through, and the result says so
  if (!more) return said;
  const rest = plural(loaded, {
    one: "Only the 1\u00A0fact loaded so far was looked through.",
    other: "Only the #\u00A0facts loaded so far were looked through.",
  });
  return t`${said} ${rest}`;
}

/** Why nothing can be changed just now, in the few words a control says in place of its own. */
export function cantWords(status: NotedStatus, name: string): string | undefined {
  switch (status) {
    case "ready":
    case "loadingMore":
    // read again on an open connection: what is asked now is still sent, and your Sylo checks it against what it has
    case "checking":
      return undefined;
    case "locked":
      return t`${{ atStart: atStart(name) }} is sealed`;
    case "busy":
      return t`${{ atStart: atStart(name) }} is busy`;
    case "unavailable":
      return t`Not available yet`;
    default:
      return t`Not connected`;
  }
}

export function noticeOf(status: NotedStatus, name: string): NotedNotice | undefined {
  const Name = atStart(name);
  switch (status) {
    case "unavailable":
      return {
        kind: "unavailable",
        title: t`Facts aren’t available yet`,
        line: t`${Name} is running a version that can’t show its facts here yet. That says nothing about whether it has any.`,
      };
    case "unreachable":
      return { kind: "unreachable", title: t`Couldn’t read the facts`, line: t`${Name}’s facts couldn’t be read just now.`, again: t`Try again` };
    case "offline":
      return {
        kind: "offline",
        title: t`Not connected`,
        line: t`This device isn’t connected to ${name}, so its facts can’t be read right now. They show here once it is.`,
      };
    case "locked":
      return { kind: "locked", title: t`${Name} is sealed`, line: t`${Name} is sealed, so this device can’t read your facts yet. They show here once it can.` };
    case "busy":
      return { kind: "busy", title: t`${Name} is busy`, line: t`${Name} couldn’t list your facts just now. Try again in a moment.`, again: t`Try again` };
    default:
      return undefined;
  }
}

/** Over lines already shown: why they may be behind. */
function problemOf(status: NotedStatus, name: string): string | undefined {
  switch (status) {
    case "unreachable":
      return t`Couldn’t reach ${name}’s facts just now. What’s here is what was read before.`;
    case "offline":
      return t`Not connected. This is what ${name} had noted when this device last heard from it.`;
    case "locked":
      return t`${{ atStart: atStart(name) }} is sealed, so this device can’t read your facts just now. This is how they stood when it last could.`;
    case "busy":
      return t`${{ atStart: atStart(name) }} couldn’t list your facts just now. What’s here is what was read before.`;
    default:
      return undefined;
  }
}

export type NotedViewOptions = {
  name: string;
  now: number;
  query?: string;
  filter?: NotedFilter;
  /** The source can change lines (it has `does`): without it the list is read, and nothing is offered. */
  can?: boolean;
  /** Whether your Sylo adds notes, by the person's setting; `on` where the source has no setting. */
  keeps?: NotedKeeps;
};

export function notedView(state: NotedState, { name, now, query = "", filter = NO_FILTER, can = false, keeps = "on" }: NotedViewOptions): NotedView {
  const { status, more } = state;
  // a faded fact is out of the list unless the person asks for them (rule 383), and then they are the list
  const fadedCount = state.lines.filter((line) => line.faded === true).length;
  const lines = state.lines.filter((line) => (line.faded === true) === (filter.faded === true));
  const loadingLabel = t`Reading what ${name} has noted`;
  const none = state.lines.length === 0;
  const cant = cantWords(status, name);
  const canChange = can && cant === undefined;
  const base = { loadingLabel, canChange, ...(can && cant !== undefined ? { cant } : {}) };
  if (none && status === "loading") return { ...base, loading: true, sections: [] };
  const notice = noticeOf(status, name);
  // an older Sylo holds no notes this app may show, whatever was read before
  if (notice !== undefined && (none || status === "unavailable")) return { ...base, loading: false, notice, sections: [] };
  // a source with older lines still to load is not empty, whatever it holds so far
  if (none && !more) {
    return {
      ...base,
      loading: false,
      notice: { kind: "empty", title: t`Nothing noted yet`, line: emptyLine(name, keeps, can) },
      sections: [],
    };
  }
  const asked = query.trim() !== "";
  const chosen = settledFilter(lines, filter);
  const narrowed = chosen.by !== null || chosen.topic !== null || chosen.about !== undefined || chosen.faded === true;
  const found = searchLines(filterLines(lines, chosen), query);
  const failed = status === "unreachable" || status === "busy";
  const total = state.total;
  const problem = problemOf(status, name);
  const filters = filtersOf(lines, chosen, name);
  return {
    ...base,
    loading: false,
    lede: notedLede(name, keeps),
    count: !more
      ? countWords(lines.length)
      : total !== undefined && total > lines.length
        ? t`${{ length: lines.length }} of ${{ countWords: countWords(total) }} loaded`
        : t`${{ countWords: countWords(lines.length) }} shown, with older ones to load`,
    ...(status === "loading" || status === "checking"
      ? { again: { label: t`Checking…`, reading: true, busy: true } }
      : failed
        ? { again: { label: t`Try again`, reading: false, busy: false } }
        : {}),
    ...(problem === undefined ? {} : { problem }),
    ...(lines.length >= SEARCH_FROM || asked
      ? {
          search: {
            placeholder: t`Search these facts`,
            hint: more ? t`Searches the facts loaded so far, on this device.` : t`Searches the facts shown here, on this device.`,
          },
        }
      : {}),
    ...(filters === undefined ? {} : { filters }),
    ...(fadedCount > 0 || filter.faded === true ? { faded: { count: fadedCount, showing: filter.faded === true } } : {}),
    ...(asked || narrowed ? { result: resultWords(found.length, query, narrowed, lines.length, more) } : {}),
    sections: sectionsOf(found, now, name),
    ...(more
      ? {
          more:
            status === "loadingMore"
              ? { label: t`Loading older facts…`, loading: true, busy: true }
              : { label: t`Show older facts`, loading: false, busy: status !== "ready" },
        }
      : {}),
  };
}

// ───────────────────────────────────────── what is on its way, and what became of it

/** Something on its way that hasn't landed: why, in a sentence, where there is a reason to give. */
export function heldWords(held: NotedHeld | undefined, name: string, plain: string): string {
  switch (held) {
    case "offline":
      return t`Not connected. This is kept here and sent when this device is back.`;
    case "locked":
      return t`${{ atStart: atStart(name) }} is sealed and can’t take this yet. It goes through once it can.`;
    case "slow":
      return t`Still waiting for ${name} to answer…`;
    default:
      return plain;
  }
}

export type DoingWords = {
  /** On its way: nothing more can be asked of the line until it lands. */
  busy: boolean;
  words: string;
};

/** What a row says of what is being done to its line, or of what became of the last thing asked. */
export function rowDoingWords(doing: NotedDoing, name: string): DoingWords {
  const Name = atStart(name);
  if (doing.kind === "forgetting") return { busy: true, words: heldWords(doing.held, name, t`Forgetting…`) };
  if (doing.kind === "weighing") return { busy: true, words: heldWords(doing.held, name, t`Saving…`) };
  const weigh = doing.what === "weigh";
  // each case is a whole sentence for changing and another for forgetting: the verb is never glued in
  switch (doing.why) {
    case "offline":
      return { busy: false, words: weigh ? t`Not connected, so this wasn’t changed.` : t`Not connected, so this wasn’t forgotten.` };
    case "changed":
      return {
        busy: false,
        words: weigh
          ? t`This fact changed just now, so it wasn’t changed. Read it again, then change it if you still want to.`
          : t`This fact changed just now, so it wasn’t forgotten. Read it again, then forget it if you still want to.`,
      };
    case "busy":
      return {
        busy: false,
        words: weigh
          ? t`${Name} is busy just now, so this wasn’t changed. Try again in a moment.`
          : t`${Name} is busy just now, so this wasn’t forgotten. Try again in a moment.`,
      };
    case "locked":
      return { busy: false, words: weigh ? t`${Name} is sealed, so this wasn’t changed.` : t`${Name} is sealed, so this wasn’t forgotten.` };
    case "reread":
      return {
        busy: false,
        words: weigh
          ? t`Your facts were read again from ${name}, so this wasn’t changed. Try again.`
          : t`Your facts were read again from ${name}, so this wasn’t forgotten. Try again.`,
      };
    case "unknown":
      return {
        busy: false,
        words: weigh
          ? t`Couldn’t confirm this was changed. If it looks the same, it wasn’t.`
          : t`Couldn’t confirm this was forgotten. If it’s still listed, it wasn’t.`,
      };
    default:
      return { busy: false, words: weigh ? t`${Name} didn’t change this.` : t`${Name} didn’t forget this.` };
  }
}

export type PutBackView = {
  words: string;
  /** The way back, and whether it takes a press. Absent when nothing is left to put back. */
  action?: { label: string; busy: boolean; hint: string };
  /** Lets go of the offer, and the words kept for it. */
  dismiss: string;
};

/** The bar that offers a forgotten note back, for as long as this device holds its words. */
export function putBackView(putBack: NotedPutBack, name: string): PutBackView {
  const { count, putting, failed } = putBack;
  const Name = atStart(name);
  const hint = t`Ten minutes after a fact is forgotten, this device lets go of its words.`;
  const dismiss = t`Dismiss`;
  const again = count > 0 ? { action: { label: t`Try again`, busy: false, hint } } : {};
  if (putting) {
    // a put-back of many, a minute at a time: how far it has got, where nothing holds it up
    const back = putBack.back;
    const going = putBack.held === undefined && back !== undefined ? t`Putting back… ${back} of ${{ total: back + count }} back so far.` : undefined;
    return { words: going ?? heldWords(putBack.held, name, t`Putting back…`), action: { label: t`Put back`, busy: true, hint }, dismiss };
  }
  if (failed !== undefined) return { words: failedWords(failed, Name, name), ...again, dismiss };
  return {
    words: plural(count, { one: "Fact forgotten", other: "#\u00A0facts forgotten" }),
    action: { label: t`Put back`, busy: false, hint },
    dismiss,
  };
}

/**
 * Why a put-back didn't bring every note back. Where some came back first (`back`), it says how many did, and that the rest didn't:
 * never that nothing was put back.
 */
function failedWords(failed: NonNullable<NotedPutBack["failed"]>, Name: string, name: string): string {
  const one = failed.count === 1;
  const back = failed.back ?? 0;
  const came = plural(back, { one: "1 fact put back.", other: "#\u00A0facts put back." });
  // what didn't happen, where some did: the rest, counted
  const rest = plural(failed.count, { one: "1 wasn’t", other: "# weren’t" });
  // each case is whole: nothing put back, or `came` and then what happened to the rest
  const withCame = (sentence: string): string => (back === 0 ? sentence : t`${came} ${sentence}`);
  switch (failed.why) {
    case "gone":
      return withCame(
        plural(failed.count, {
          one: "It was too late to put that fact back: ten minutes had passed.",
          other: "It was too late to put #\u00A0facts back: ten minutes had passed.",
        }),
      );
    case "offline":
      return back === 0 ? t`Not connected, so nothing was put back.` : t`${came} Not connected, so ${rest}.`;
    case "busy":
      return back === 0 ? t`${Name} is busy just now, so nothing was put back.` : t`${came} ${Name} is busy just now, so ${rest}.`;
    case "full":
      return back === 0
        ? t`${Name} is keeping as many facts as it can, so nothing was put back.`
        : t`${came} ${Name} is keeping as many facts as it can, so ${rest}.`;
    case "reread":
      return withCame(
        one
          ? t`Your facts were read again from ${name}, so this device can no longer put that fact back.`
          : t`Your facts were read again from ${name}, so this device can no longer put those facts back.`,
      );
    case "unknown":
      return back === 0
        ? t`Couldn’t confirm it was put back. The list shows what is kept.`
        : one
          ? t`${came} Couldn’t confirm the other was put back. The list shows what is kept.`
          : t`${came} Couldn’t confirm the others were put back. The list shows what is kept.`;
    default:
      return back === 0 ? t`${Name} didn’t put it back.` : t`${came} ${Name} didn’t put the rest back.`;
  }
}

/** The subjects your Sylo kept under another spelling or kind than the one sent, said after what was done: "Filed under “Ana”, a person, …". */
/** What is said once when something lands (a toast, and aloud). A forgotten note is said aloud only: its bar is the words on screen. */
export function saidWords(said: NotedSaid): { words: string; toast: boolean } {
  switch (said.kind) {
    case "forgotten":
      return { words: plural(said.count, { one: "Fact forgotten.", other: "#\u00A0facts forgotten." }), toast: false };
    case "forgotten_late":
      // no bar shows for it, so these are the only words on screen
      return {
        words:
          said.count > 1
            ? plural(said.count, { other: "#\u00A0facts forgotten. The answer came too late for this device to offer them back." })
            : t`Fact forgotten. The answer came too late for this device to offer it back.`,
        toast: true,
      };
    case "put_back":
      return { words: plural(said.count, { one: "Put back.", other: "#\u00A0facts put back." }), toast: true };
    case "faded":
      return { words: t`Faded. It’s left out of lists.`, toast: true };
  }
}

// ───────────────────────────────────────── the foot of the list, and forgetting everything

export type ExportView = {
  title: string;
  /** What the export is, and isn't. */
  line: string;
  formats: { format: "markdown" | "json"; label: string; a11y: string }[];
  /** An export is on its way: neither format takes a press. */
  busy: boolean;
  /** What is happening, or what became of the last one. */
  status?: string;
  /** The last one has ended, and its words can be let go. */
  settled: boolean;
  /** Why no export can be made right now, in place of the buttons' own words. */
  cant?: string;
};

export function exportView(state: NotedState, name: string): ExportView {
  const exporting: NotedExport | undefined = state.exporting;
  const base = {
    title: t`Export facts`,
    line: state.lines.some((line) => line.sensitive === true)
      ? t`A file of the facts listed here, made on this device. It isn’t an export of your whole account. Facts marked sensitive are left out.`
      : t`A file of the facts listed here, made on this device. It isn’t an export of your whole account.`,
    formats: [
      { format: "markdown" as const, label: t`Markdown`, a11y: t`Export facts as Markdown, to read` },
      { format: "json" as const, label: t`JSON`, a11y: t`Export facts as JSON, for another program` },
    ],
  };
  // why no file can be made now. Why the list can't be read comes first: a list that holds nothing because it couldn't be read (an older
  // Sylo, a sealed one, no connection, a first read still on its way) is not a list with nothing to export, and is never said to be.
  // Where the panel sits beside a list that is drawn, there are lines by then; where it sits away from one (Settings), there may be none.
  const none = state.lines.length === 0 && !state.more;
  const cant = none && state.status === "loading" ? t`Checking ${name}’s facts…` : (cantWords(state.status, name) ?? (none ? t`Nothing to export` : undefined));
  if (exporting === undefined) return { ...base, busy: false, settled: false, ...(cant === undefined ? {} : { cant }) };
  const Name = atStart(name);
  switch (exporting.kind) {
    case "reading": {
      const have = state.lines.length;
      const total = state.total;
      return {
        ...base,
        busy: true,
        settled: false,
        status: total !== undefined && total >= have ? t`Reading every fact first… ${have} of ${total} so far.` : t`Reading every fact first…`,
      };
    }
    case "sharing": {
      const n = countWords(exporting.count);
      return { ...base, busy: true, settled: false, status: t`Making a file of ${n}…` };
    }
    case "done": {
      const n = countWords(exporting.count);
      const left = exporting.leftOut;
      const out =
        left === undefined
          ? ""
          : ` ${plural(left, { one: "1\u00A0fact marked sensitive was left out.", other: "#\u00A0facts marked sensitive were left out." })}`;
      const status =
        exporting.how === "downloaded"
          ? t`Downloaded a file of ${n}.`
          : exporting.how === "dismissed"
            ? t`Closed without sharing. The file wasn’t kept.`
            : exporting.how === "offered"
              ? // nothing says what was done in the sheet, so nothing is said to have been handed over
                t`Opened the share sheet with a file of ${n}.`
              : t`Handed over a file of ${n}.`;
      return {
        ...base,
        busy: false,
        settled: true,
        status: exporting.how === "dismissed" ? status : `${status}${out}`,
        ...(cant === undefined ? {} : { cant }),
      };
    }
    case "failed": {
      const status =
        exporting.why === "file"
          ? t`Couldn’t make the file on this device. Nothing was exported.`
          : exporting.why === "changing"
            ? t`A change to your facts is still on its way. Nothing was exported: export again once it lands.`
            : exporting.why === "locked"
              ? t`${Name} is sealed, so the facts couldn’t all be read. Nothing was exported.`
              : exporting.why === "busy"
                ? t`${Name} is busy just now, so the facts couldn’t all be read. Nothing was exported.`
                : t`Not connected, so the facts couldn’t all be read. Nothing was exported.`;
      return { ...base, busy: false, settled: true, status, ...(cant === undefined ? {} : { cant }) };
    }
  }
}

export type ForgetAllView = {
  title: string;
  /** What the page says first: what will happen, is happening, or happened. */
  lead: string;
  /** What forgetting everything does and doesn't do, a sentence each. Only before the hold. */
  body: string[];
  /** The hold, when everything listed can be forgotten now: its words, and what it was shown for (handed to the source). */
  hold?: { label: string; action: string; hint: string; count: number; newest: NotedLine };
  /** The way out that forgets nothing. */
  keep: string;
  /** Every older note is being read first, or the removal is on its way: nothing takes a press. */
  busy: boolean;
  /** It has ended, whichever way: the words can be let go. */
  settled: boolean;
  /** Whether Export is offered on this page. */
  offersExport: boolean;
};

/** The page that forgets every note listed: it states how many, what that does, offers Export first, and takes a hold. */
export function forgetAllView(state: NotedState, name: string): ForgetAllView {
  const Name = atStart(name);
  const title = t`Forget everything`;
  const n = state.lines.length;
  const all = state.forgetAll;
  const still = n === 0 ? t`No fact is listed now.` : plural(n, { one: "1\u00A0fact is still listed.", other: "#\u00A0facts are still listed." });
  const back = t`Back`;
  if (all?.kind === "forgetting") {
    return {
      title,
      lead: heldWords(all.held, name, plural(all.count, { one: "Forgetting 1\u00A0fact…", other: "Forgetting #\u00A0facts…" })),
      body: [],
      keep: back,
      busy: true,
      settled: false,
      offersExport: false,
    };
  }
  if (all?.kind === "done") {
    const lead =
      all.count === 0
        ? t`${Name} had no fact left to forget.`
        : plural(all.count, { one: `${Name} forgot 1\u00A0fact.`, other: `${Name} forgot #\u00A0facts.` });
    const after = n === 0 ? [] : [plural(n, { one: "1\u00A0fact added since is still kept.", other: "#\u00A0facts added since are still kept." })];
    return { title, lead, body: after, keep: t`Done`, busy: false, settled: true, offersExport: false };
  }
  if (all?.kind === "failed") {
    const why =
      all.why === "changed"
        ? t`Your facts changed while this was open, so nothing was forgotten.`
        : all.why === "offline"
          ? t`This device isn’t connected, so nothing was forgotten.`
          : all.why === "busy"
            ? t`${Name} is busy just now, so nothing was forgotten.`
            : all.why === "locked"
              ? t`${Name} is sealed, so nothing was forgotten.`
              : all.why === "unknown"
                ? t`Couldn’t confirm it. What is still listed wasn’t forgotten.`
                : t`${Name} didn’t forget them.`;
    return { title, lead: t`Couldn’t forget everything.`, body: [why, still], keep: back, busy: false, settled: true, offersExport: false };
  }
  if (state.readingAll || state.status === "loadingMore") {
    const total = state.total;
    return {
      title,
      lead:
        total !== undefined && total >= n
          ? t`Reading every fact first, so this page can say how many there are… ${n} of ${total} so far.`
          : t`Reading every fact first, so this page can say how many there are…`,
      body: [],
      keep: back,
      busy: true,
      settled: false,
      offersExport: false,
    };
  }
  if (state.status === "loading" || state.status === "checking")
    return { title, lead: t`Checking ${name}’s facts…`, body: [], keep: back, busy: true, settled: false, offersExport: false };
  if (state.status !== "ready") {
    const notice = noticeOf(state.status, name);
    return {
      title,
      lead: notice?.line ?? t`Your facts can’t be read right now.`,
      body: [t`Nothing can be forgotten from here until they can.`],
      keep: back,
      busy: false,
      settled: false,
      offersExport: false,
    };
  }
  const newest = state.lines[0];
  if (newest === undefined || state.more) {
    return {
      title,
      lead: state.more ? t`Older facts haven’t been read yet.` : t`${Name} has no facts to forget.`,
      body: [],
      keep: back,
      busy: false,
      settled: false,
      offersExport: false,
    };
  }
  const one = n === 1;
  return {
    title,
    lead: plural(n, { one: `${Name} will forget the 1\u00A0fact listed in Mepedia.`, other: `${Name} will forget all #\u00A0facts listed in Mepedia.` }),
    body: [
      one ? t`Its words leave ${name} at once.` : t`Their words leave ${name} at once.`,
      t`They leave the stored history kept apart from ${name} as soon as ${name} reaches it, and aren’t sent there again.`,
      t`Backups can hold a copy for a limited time.`,
      t`A fact added after you hold stays.`,
      t`There’s no put-back for this. Export your facts first if you want a copy.`,
    ],
    hold: {
      label: plural(n, { one: "Hold to forget 1\u00A0fact", other: "Hold to forget #\u00A0facts" }),
      action: plural(n, { one: "Forget the 1\u00A0fact listed", other: "Forget all #\u00A0facts listed" }),
      hint: t`Hold until it fills. There is no put-back.`,
      count: n,
      newest,
    },
    keep: one ? t`Keep it` : t`Keep them`,
    busy: false,
    settled: false,
    offersExport: true,
  };
}

/**
 * A fact's own Forget, a hold (one tap forgets nothing): its words, the act a screen reader is asked about first ("Forget this fact?"),
 * and its hint. No timer, no put-back promised.
 */
export const forgetOne = () => ({ hold: t`Hold to forget`, action: t`Forget this fact`, hint: t`Removes this fact. Press and hold until it fills.` });

// ───────────────────────────────────────── what is said aloud

/**
 * What is said aloud when the read of the list changes, for a screen reader (the page shows the same in words): the first read
 * landing, a read again ending with or without new lines, older lines arriving, and a read that failed. Undefined when there is nothing
 * new to say. What a change did is said from `saidWords`, not here.
 */
export function notedSays(before: NotedState, after: NotedState, name: string): string | undefined {
  if (before.status === after.status && before.lines === after.lines) return undefined;
  const wasReading = before.status === "loading" || before.status === "checking" || before.status === "loadingMore";
  if (!wasReading) return undefined;
  if (after.status === "unreachable") {
    return after.lines.length === 0 ? t`${{ atStart: atStart(name) }}’s facts couldn’t be read just now.` : t`Couldn’t reach ${name}’s facts just now.`;
  }
  const notice = after.status === "ready" ? undefined : noticeOf(after.status, name);
  if (notice !== undefined) return notice.line;
  if (after.status !== "ready") return undefined;
  if (after.lines.length === 0) return after.more ? undefined : t`Nothing noted yet.`;
  if (before.lines.length === 0) {
    const n = countWords(after.lines.length);
    return t`${n}.`;
  }
  const known = new Set(before.lines.map((line) => line.id));
  const added = after.lines.filter((line) => !known.has(line.id)).length;
  if (before.status === "loadingMore") {
    return added === 0 ? t`No older facts.` : plural(added, { one: "1 older fact loaded.", other: "# older facts loaded." });
  }
  return added === 0 ? undefined : plural(added, { one: "1 new fact.", other: "# new facts." });
}
