// The general memory (lab): one short document rendered by code from the person's live notes and put after the message, so what is known about them
// is in view on every turn without a search. Pure: it never reads a store, and every line has a live note (or an open commitment) behind it, so the
// document cannot say what the notes do not. `renderable` is the one boundary every line passes. Delivery (in full, or as its change) is `deliver`.
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { estimateTokens } from "@sylo/protocol/tokens";
import { DOMAINS, type Domain, domainOf, isSensitiveDomain, scopeOf, withoutScope } from "./domains.ts";
import { fromThePerson, keptByTheirTurn, shortDay, touchedAt } from "./lately.ts";
import { sensitiveFloor } from "./sensitive.ts";
import type { Note } from "./store.ts";
import type { IndexedSubject } from "./subject-index.ts";

/** The most tokens the whole document takes, and the most its change form takes. */
export const GENERAL_MEMORY_TOKENS = 1000;
export const GENERAL_MEMORY_CHANGE_TOKENS = 200;
/** More changed lines than this, and the document is sent in full again. */
export const GENERAL_MEMORY_CHANGE_LINES = 8;
/** The most code points of one domain's preference line, the most "Only for" pointer lines. */
const PREFERENCE_POINTS = 120;
const ONLY_FOR_LINES = 4;
const PEOPLE_LINES = 8;
const PLAN_AHEAD_DAYS = 30;
const DAY_MS = 86_400_000;
/** How long a note they stated for one occasion, with no last day, stays a pointer. */
const STATED_OCCASION_DAYS = 60;

export type GeneralNote = Pick<
  Note,
  | "id"
  | "at"
  | "by"
  | "text"
  | "changed"
  | "lastSeen"
  | "topic"
  | "key"
  | "value"
  | "about"
  | "sensitive"
  | "faded"
  | "replacedBy"
  | "claim"
  | "horizon"
  | "until"
  | "said"
  | "seq"
  | "outside"
  | "source"
  | "importance"
  | "day"
>;

export type Section = "about" | "preference" | "only" | "commitment" | "fact" | "person";

/** One line of the document as the marker knows it: its slot (what a newer line replaces), a hash of its words, and the words. */
export interface MemoryItem {
  readonly slot: string;
  readonly hash: string;
  readonly text: string;
  readonly section: Section;
  /** The attribute a newer line of the same slot replaces ("city"), for "no longer: city". Never a value. */
  readonly attribute?: string;
  /** For a line that sums up several notes: each note's slot and a hash of its words, so a note taken away is seen even when the line only shortens. */
  readonly members?: readonly { readonly slot: string; readonly hash: string }[];
}

export interface GeneralMemory {
  readonly text: string;
  readonly items: readonly MemoryItem[];
  readonly tokens: number;
  /** The marker keys of notes that still stand and would be shown but for a newer note, an archive or the slot's one-line rule: leaving the document is no forget for them. */
  readonly quiet?: ReadonlySet<string>;
}

export interface GeneralMemoryInput {
  readonly notes: readonly GeneralNote[];
  readonly leaveOut: readonly string[];
  readonly now: number;
  /** The person's local day, `YYYY-MM-DD`. */
  readonly today: string;
  /** The brief's identity and communication lines, folded into About them. */
  readonly brief?: readonly string[];
  /** What the open reminders, routines and standing asks hold, already worded, each with a stable slot. */
  readonly commitments?: readonly { readonly slot: string; readonly line: string }[];
  /** The subject index (`indexSubjects`), for the People section. */
  readonly people?: readonly IndexedSubject[];
}

const ABOUT_KEYS: ReadonlySet<string> = new Set([
  "name",
  "call name",
  "nickname",
  "city",
  "home",
  "job",
  "employer",
  "timezone",
  "language",
  "languages",
  "partner",
  "kids",
  "pet",
  "pets",
  "doctor",
  "dentist",
]);

/** Attributes that hold many lines at once: a new value adds a line and never takes another's place. */
const ACCUMULATING: ReadonlySet<string> = new Set([
  "allergy",
  "dislike",
  "like",
  "cuisine",
  "brand",
  "kid",
  "child",
  "pet",
  "language",
  "sibling",
  "friend",
  "hobby",
  "colleague",
  "subscription",
]);

const PREFERENCE_WORDS = /\b(?:prefers?|always|never|likes?|loves?|hates?|dislikes?|favou?rite|avoid|no)\b/iu;

function attributeOf(note: GeneralNote): string | undefined {
  const key = note.key?.replaceAll("_", " ").trim().toLowerCase();
  return key === undefined || key === "" ? undefined : key;
}

function flat(text: string): string {
  return text
    .replace(/\p{Cf}/gu, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
}

/** The notes' own subjects other than the person: a note that names none is about the person. */
function subjectsOf(note: GeneralNote): string[] {
  return (note.about ?? []).map((subject) => subject.name);
}

function personSubject(note: GeneralNote): string | undefined {
  return (note.about ?? []).find((subject) => subject.kind === "person" || subject.kind === "pet")?.name;
}

/** A sweep's note: its own words kept from the person's messages, with nothing from outside in view and no task, routine or card behind it. */
function sweepFromOwnMessages(note: GeneralNote): boolean {
  const source = note.source;
  return (
    note.by === "sylo" &&
    note.seq === undefined &&
    note.outside !== true &&
    (source === undefined ||
      (source.app === "chat" && source.by === "person" && source.run === undefined && source.routine === undefined) ||
      (source.app === "memory" && source.run === undefined))
  );
}

/**
 * Whether a note may be a line of the document (spec 3, "Rendered at one boundary"): above the floor (not sensitive, archived, replaced, left out, or of a
 * sensitive domain), and one of the person's own (said by them, kept by their own live turn, a sweep's from their own messages), or an import's with nothing
 * from outside, which only a fact about someone or something may rest on (`where: "fact"`), never a preference that steers an action.
 */
export function renderable(note: GeneralNote, leaveOut: readonly string[], where: "any" | "fact" = "any"): boolean {
  const words = flat(note.text);
  if (
    words === "" ||
    note.sensitive === true ||
    note.faded === true ||
    note.replacedBy !== undefined ||
    isSensitiveDomain(domainOf(note)) ||
    sensitiveFloor(words, note.topic, note.value) ||
    leftOutBy(leaveOut, [words, note.topic, note.key, note.value, ...subjectsOf(note)])
  ) {
    return false;
  }
  if (fromThePerson(note) || keptByTheirTurn(note) || sweepFromOwnMessages(note)) {
    return true;
  }
  return where === "fact" && note.by === "import" && note.outside !== true;
}

/** Whether the note is a preference line, by what it says it is, not by who wrote it. */
function isPreference(note: GeneralNote): boolean {
  return note.claim === undefined ? PREFERENCE_WORDS.test(note.text) && note.key === undefined : note.claim === "preference";
}

function hashOf(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

function dayOf(note: GeneralNote): string {
  return note.day ?? new Date(touchedAt(note)).toISOString().slice(0, 10);
}

function dayLabel(day: string): string {
  return shortDay(day).replace(/^\w+ /u, "");
}

function sentence(text: string): string {
  const words = flat(text);
  return /[.!?]$/u.test(words) ? words : `${words}.`;
}

function bare(text: string): string {
  return flat(text).replace(/[.!?\s]+$/u, "");
}

function capital(text: string): string {
  return text === "" ? text : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** A note is observed when no one said it: neither the person's own words nor a keep of their turn. */
function observed(note: GeneralNote): boolean {
  return !fromThePerson(note) && !keptByTheirTurn(note);
}

/** A note the sweep kept from the person's words in passing: theirs, but not something they asked to keep, so a reply names it as mentioned. */
function inPassing(note: GeneralNote): boolean {
  return note.by === "sylo" && note.said === true && note.source?.by === "sylo";
}

/** The mark of a line that groups several notes: observed or mentioned only when every note in it is. */
function lineMark(notes: readonly GeneralNote[], day: string): string {
  if (notes.every(observed)) {
    return ` (observed, ${day})`;
  }
  return notes.every(inPassing) ? ` (mentioned, ${day})` : ` (${day})`;
}

function mark(note: GeneralNote, day: string): string {
  if (observed(note)) {
    return ` (observed, ${dayLabel(day)})`;
  }
  const since = note.changed === undefined ? "" : "since ";
  return inPassing(note) ? ` (mentioned, ${since}${dayLabel(day)})` : ` (${since}${dayLabel(day)})`;
}

/** Of the notes in one slot (a subject, an attribute and a scope), the newest live one; accumulating attributes keep every note. */
function collapsed(notes: readonly GeneralNote[]): GeneralNote[] {
  const newest = new Map<string, GeneralNote>();
  const kept: GeneralNote[] = [];
  for (const note of notes) {
    const attribute = attributeOf(note);
    if (attribute === undefined || ACCUMULATING.has(attribute)) {
      kept.push(note);
      continue;
    }
    const slot = `${personSubject(note)?.toLowerCase() ?? "me"}|${attribute}|${scopeOf(note).label ?? ""}`;
    const held = newest.get(slot);
    if (held === undefined || touchedAt(note) > touchedAt(held) || (touchedAt(note) === touchedAt(held) && note.id > held.id)) {
      newest.set(slot, note);
    }
  }
  return [...kept, ...newest.values()].sort((a, b) => a.id - b.id);
}

function slotOf(note: GeneralNote): string {
  const attribute = attributeOf(note);
  if (attribute === undefined || ACCUMULATING.has(attribute)) {
    return `n${note.id}`;
  }
  return `s:${personSubject(note)?.toLowerCase() ?? "me"}|${attribute}|${scopeOf(note).label ?? ""}`;
}

function item(slot: string, text: string, section: Section, attribute?: string, members?: readonly GeneralNote[]): MemoryItem {
  return {
    slot,
    hash: hashOf(text),
    text,
    section,
    ...(attribute === undefined ? {} : { attribute }),
    ...(members === undefined ? {} : { members: members.map((note) => ({ slot: noteSlot(note), hash: hashOf(flat(note.text)) })) }),
  };
}

/** A note's own marker key: what a forget of it leaves missing, whichever line of the document shows it. */
function noteSlot(note: GeneralNote): string {
  return `note:${note.id}`;
}

function factLine(note: GeneralNote): string {
  const attribute = attributeOf(note);
  const day = dayOf(note);
  if (attribute !== undefined && note.value !== undefined && note.value.trim() !== "") {
    return `${capital(attribute)}: ${bare(note.value)}.${mark(note, day)}`;
  }
  return `${sentence(note.text)}${mark(note, day)}`;
}

/** The document's items by section, before the bound is applied. */
interface Gathered {
  about: MemoryItem[];
  brief: MemoryItem[];
  preferences: Map<Domain, { note: GeneralNote; piece: string }[]>;
  only: Map<string, { label: string; domain: Domain; pieces: string[]; notes: GeneralNote[] }>;
  commitments: MemoryItem[];
  facts: { note: GeneralNote; item: MemoryItem }[];
  /** The People lines, closest first, made once for every trim. */
  people: MemoryItem[];
  /** Every domain's count of renderable lines, for the More line. */
  counts: Map<Domain, number>;
  quiet: ReadonlySet<string>;
}

/** A preference of the person's: durable in its domain's line, or under the occasion it is for. */
function placeOccasion(gathered: Gathered, note: GeneralNote, domain: Domain, words: string): void {
  const label = scopeOf(note).label ?? "one occasion";
  const group = gathered.only.get(label) ?? { label, domain, pieces: [], notes: [] };
  group.pieces.push(bare(words).slice(0, 40));
  group.notes.push(note);
  gathered.only.set(label, group);
}

function placePreference(gathered: Gathered, note: GeneralNote, domain: Domain, words: string): void {
  if (scopeOf(note).kind === "occasion") {
    placeOccasion(gathered, note, domain, words);
    return;
  }
  const list = gathered.preferences.get(domain) ?? [];
  list.push({ note, piece: bare(words) });
  gathered.preferences.set(domain, list);
}

/** A fact: in About them when it is one of the person's own attributes, else a current fact; an occasion's fact is only a pointer under "Only for an occasion", and shown at all only with a last day. */
function placeFact(gathered: Gathered, note: GeneralNote, today: string): void {
  if (scopeOf(note).kind === "occasion") {
    if (note.until !== undefined) {
      placeOccasion(gathered, note, domainOf(note), flat(note.text));
    } else if ((fromThePerson(note) || keptByTheirTurn(note)) && Date.parse(today) - Date.parse(dayOf(note)) <= STATED_OCCASION_DAYS * DAY_MS) {
      // What they stated for one occasion has no last day, so it points for a while from its day and then goes (never the Preferences section).
      placeOccasion(gathered, note, domainOf(note), withoutScope(flat(note.text)));
    }
    return;
  }
  const attribute = attributeOf(note);
  if (attribute !== undefined && ABOUT_KEYS.has(attribute) && note.by !== "import") {
    gathered.about.push(item(slotOf(note), factLine(note), "about", attribute, [note]));
    return;
  }
  gathered.facts.push({ note, item: item(slotOf(note), factLine(note), "fact", attribute, [note]) });
}

/** Puts one live note where it belongs, or nowhere: events, other people's notes, past plans and ended facts are not the person's own line. */
function place(gathered: Gathered, note: GeneralNote, today: string, horizon: string): void {
  const words = flat(note.text);
  if (note.claim === "event" || personSubject(note) !== undefined) {
    return;
  }
  if (note.claim === "plan") {
    if (note.until !== undefined && note.until >= today && note.until <= horizon && note.by !== "import") {
      gathered.commitments.push(item(`plan:${note.id}`, `They: ${bare(words)}. (plan, until ${dayLabel(note.until)})`, "commitment", undefined, [note]));
    }
    return;
  }
  if (note.until !== undefined && note.until < today) {
    return;
  }
  const domain = domainOf(note);
  gathered.counts.set(domain, (gathered.counts.get(domain) ?? 0) + 1);
  if (isPreference(note) && note.by !== "import") {
    placePreference(gathered, note, domain, words);
    return;
  }
  placeFact(gathered, note, today);
}

function gather(input: GeneralMemoryInput): Gathered {
  const gathered: Gathered = {
    about: [],
    brief: [],
    preferences: new Map(),
    only: new Map(),
    commitments: [],
    facts: [],
    people: [],
    counts: new Map(),
    quiet: new Set(),
  };
  const horizon = new Date(Date.parse(`${input.today}T00:00:00Z`) + PLAN_AHEAD_DAYS * DAY_MS).toISOString().slice(0, 10);
  const shown = input.notes.filter((each) => renderable(each, input.leaveOut, "fact"));
  for (const note of collapsed(shown)) {
    place(gathered, note, input.today, horizon);
  }
  gathered.people = peopleItems(input, shown, 30);
  for (const [at, line] of (input.brief ?? []).entries()) {
    const text = bare(line);
    if (text !== "") {
      gathered.brief.push(item(`b${at}:${hashOf(text)}`, `${text}.`, "about"));
    }
  }
  for (const commitment of input.commitments ?? []) {
    // A reminder, routine or hold is the person's words too: it meets the floor, the permission check and Leave out as a note does.
    const words = flat(commitment.line);
    if (!(sensitiveFloor(words) || leftOutBy(input.leaveOut, [words]))) {
      gathered.commitments.push(item(`c:${commitment.slot}`, commitment.line, "commitment"));
    }
  }
  return gathered;
}

function preferenceItem(domain: Domain, entries: readonly { note: GeneralNote; piece: string }[], maxPoints: number): MemoryItem[] {
  const ordered = [...entries].sort((a, b) => touchedAt(b.note) - touchedAt(a.note) || b.note.id - a.note.id);
  const head = `${domain}: `;
  const shown: typeof ordered = [];
  let length = head.length;
  for (const entry of ordered) {
    const piece = entry.piece.charAt(0).toLowerCase() + entry.piece.slice(1);
    const next = length + (shown.length === 0 ? 0 : 2) + piece.length;
    if (shown.length > 0 && next > maxPoints) {
      break;
    }
    shown.push({ note: entry.note, piece });
    length = next;
  }
  const newest = shown.map((entry) => entry.note).reduce((latest, each) => (touchedAt(each) > touchedAt(latest) ? each : latest));
  const tag = lineMark(
    shown.map((entry) => entry.note),
    dayLabel(dayOf(newest)),
  );
  const text = `${head}${shown.map((entry) => entry.piece).join("; ")}.${tag}`;
  // One item per domain line: it changes whenever any piece does, and a piece taken away is a removal at the line's own slot.
  return [
    item(
      `pref:${domain}`,
      text,
      "preference",
      undefined,
      ordered.map((entry) => entry.note),
    ),
  ];
}

/** The People lines from notes already `renderable`: each stands on the person's notes about them (all are members, so a forget of any is seen) and on a page's lead. */
function peopleItems(input: GeneralMemoryInput, notes: readonly GeneralNote[], limit: number): MemoryItem[] {
  const subjects = (input.people ?? []).filter((subject) => subject.kind === "person" || subject.kind === "pet").slice(0, limit);
  return subjects.map((subject) => {
    const key = subject.name.toLowerCase();
    const about = notes.filter((note) => (note.about ?? []).some((each) => each.name.toLowerCase() === key));
    const slots = about
      .filter((note) => note.claim !== "event")
      .sort((a, b) => touchedAt(b) - touchedAt(a) || b.id - a.id)
      .slice(0, 2)
      .map((note) => bare(note.text).slice(0, 60));
    const lead = subject.summary ?? "";
    const text = `${subject.name}: ${[lead, ...slots.filter((slot) => slot !== lead)].filter((part) => part !== "").join("; ")}`.replace(/: $/u, "");
    return item(`person:${key}`, `${text.endsWith(":") ? text.slice(0, -1) : text}.`, "person", undefined, about);
  });
}

/** The open records the Commitments section is made of: reminders, routines, and holds the person's own words set (`sylo ledger hold`, which the intake plan writes for "check with me next week"). */
export interface CommitmentRecords {
  readonly reminders: readonly { readonly id: string; readonly text: string; readonly day: string }[];
  readonly routines: readonly string[];
  /** Open holds; one written in a turn that read outside content is data and is never listed. */
  readonly holds: readonly { readonly id: string; readonly todo: string; readonly until: string; readonly outside?: true }[];
}

const MOST_REMINDERS = 8;
const MOST_ROUTINES = 5;
const MOST_HOLDS = 8;

/** The commitments' lines with their slots, from the records that exist already: no new record type. A hold is "after <what it waits for>". */
export function commitmentsOf(records: CommitmentRecords): { readonly slot: string; readonly line: string }[] {
  return [
    ...records.holds
      .filter((hold) => hold.outside !== true)
      .slice(0, MOST_HOLDS)
      .map((hold) => ({ slot: `hold:${hold.id}`, line: `You said you'd come back: ${bare(hold.todo)} (${bare(hold.until)}).` })),
    ...records.reminders
      .slice(0, MOST_REMINDERS)
      .map((reminder) => ({ slot: `rem:${reminder.id}`, line: `Reminder: ${bare(reminder.text)} (due ${reminder.day}).` })),
    ...records.routines.slice(0, MOST_ROUTINES).map((title, at) => ({ slot: `routine:${at}:${title}`, line: `Routine: ${bare(title)}.` })),
  ];
}

const HEADER =
  'What you know about them (live; what they say now wins; name what you use, lightly, as in "you mentioned..." or "you usually..."; "(observed)" means you inferred it: say "I think"):';

interface Trim {
  briefLines: number;
  commitments: number;
  prefPoints: number;
  people: number;
  facts: number;
  /** Whole lines taken off the end of the document, for the bound (the last resort, once the fixed order has cut what it may). */
  cut: number;
}

function assemble(gathered: Gathered, trim: Trim): GeneralMemory {
  const sections: { heading: string; lines: MemoryItem[] }[] = [];
  const section = (heading: string, lines: readonly MemoryItem[]): void => {
    if (lines.length > 0) {
      sections.push({ heading, lines: [...lines] });
    }
  };
  section("About them", [...gathered.about, ...gathered.brief.slice(0, trim.briefLines)]);
  const prefs = DOMAINS.flatMap((domain) => {
    const entries = gathered.preferences.get(domain);
    return entries === undefined || entries.length === 0 ? [] : preferenceItem(domain, entries, trim.prefPoints);
  });
  section("Preferences", prefs);
  const only = [...gathered.only.values()].slice(0, ONLY_FOR_LINES).map((group) => {
    const text = `Only for ${group.label}: ${group.pieces.length} line${group.pieces.length === 1 ? "" : "s"} (${group.pieces.join(", ")}). Use them when that comes up; sylo note profile ${group.domain.toLowerCase()}`;
    return item(`only:${group.label.toLowerCase()}`, text, "only", undefined, group.notes);
  });
  section("Only for an occasion", only);
  section("Commitments", gathered.commitments.slice(0, trim.commitments));
  const facts = [...gathered.facts]
    .sort((a, b) => (b.note.importance ?? 0.5) - (a.note.importance ?? 0.5) || touchedAt(b.note) - touchedAt(a.note) || b.note.id - a.note.id)
    .slice(0, trim.facts)
    .map((each) => each.item);
  section("Current facts", facts);
  section("People (closest first; read a page with sylo note profile <name>)", gathered.people.slice(0, trim.people));
  for (let left = trim.cut; left > 0 && sections.length > 0; left -= 1) {
    const last = sections.at(-1);
    last?.lines.pop();
    if (last?.lines.length === 0) {
      sections.pop();
    }
  }
  const items = sections.flatMap((each) => each.lines);
  const more = DOMAINS.flatMap((domain) => {
    const total = gathered.counts.get(domain) ?? 0;
    const shown = gathered.preferences.get(domain)?.length ?? 0;
    return total > 0 && domain !== "General" && total > Math.min(shown, 1) ? [`${domain.toLowerCase()} ${total}`] : [];
  });
  const out: string[] = [HEADER, ...sections.flatMap((each) => [each.heading, ...each.lines.map((line) => `- ${line.text}`)])];
  const left = trim.cut + gathered.facts.length - trim.facts;
  const cutNote = left > 0 ? ` ${left} more line${left === 1 ? "" : "s"} left out for room.` : "";
  if (more.length > 0 || left > 0) {
    out.push(`More: ${more.length > 0 ? `${more.join(", ")} lines (sylo note profile <domain>).` : "sylo note profile <domain> reads the rest."}${cutNote}`);
  }
  const text = out.length === 1 ? "" : out.join("\n");
  return { text, items, tokens: text === "" ? 0 : estimateTokens(text), quiet: gathered.quiet };
}

/**
 * The document for `input`, or one with no text when nothing is known. Over `GENERAL_MEMORY_TOKENS` the code cuts in a fixed order (the brief's folded lines, then
 * the commitments, then each preference line to half, then the people to the top 8 and then 4, then the current facts by importance), and if that still is not enough
 * whole lines from the end, counted in the More line; never by the message. The bound holds for any input.
 */
export function renderGeneralMemory(input: GeneralMemoryInput): GeneralMemory {
  const gathered = gather(input);
  gathered.quiet = quietKeys(input.notes, input.leaveOut);
  const full: Trim = {
    briefLines: gathered.brief.length,
    commitments: gathered.commitments.length,
    prefPoints: PREFERENCE_POINTS,
    people: 30,
    facts: gathered.facts.length,
    cut: 0,
  };
  const stages: readonly Partial<Trim>[] = [
    {},
    { briefLines: 0 },
    { briefLines: 0, commitments: 5 },
    { briefLines: 0, commitments: 5, prefPoints: PREFERENCE_POINTS / 2 },
    { briefLines: 0, commitments: 5, prefPoints: PREFERENCE_POINTS / 2, people: PEOPLE_LINES },
    { briefLines: 0, commitments: 5, prefPoints: PREFERENCE_POINTS / 2, people: 4 },
  ];
  let made = assemble(gathered, full);
  for (const stage of stages) {
    made = assemble(gathered, { ...full, ...stage });
    if (made.tokens <= GENERAL_MEMORY_TOKENS) {
      return made;
    }
  }
  const tail: Trim = { ...full, briefLines: 0, commitments: 5, prefPoints: PREFERENCE_POINTS / 2, people: 4 };
  for (let facts = gathered.facts.length; facts >= 0; facts -= 1) {
    made = assemble(gathered, { ...tail, facts });
    if (made.tokens <= GENERAL_MEMORY_TOKENS) {
      return made;
    }
  }
  // Still over (many long lines in one section): the smallest number of whole lines off the end that fits, by bisection since fewer lines is never longer.
  const base: Trim = { ...tail, facts: 0 };
  let [low, high] = [1, made.items.length];
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (assemble(gathered, { ...base, cut: middle }).tokens <= GENERAL_MEMORY_TOKENS) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return assemble(gathered, { ...base, cut: low });
}

/** The marker keys of the notes that stand (live but for a newer note replacing them): their leaving a line is a change, never a forget. */
function quietKeys(notes: readonly GeneralNote[], leaveOut: readonly string[]): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const note of notes) {
    // A supersede is stored as faded plus replacedBy; a bare archive is not a supersede.
    const { replacedBy: _replaced, faded: _faded, ...unreplaced } = note;
    if (renderable(note.replacedBy === undefined ? note : unreplaced, leaveOut, "fact")) {
      keys.add(keyOf(noteSlot(note)));
    }
  }
  return keys;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Delivery

/** What a turn kept of what it was sent: each shown line's slot and hash, and whether it was sent in full. */
export interface MemoryMarker {
  readonly full: boolean;
  /** Set on a full copy that follows a forget or a removal: every older copy is left out of the replay. */
  readonly strips?: true;
  /** A hash of each line's slot (a commitment's keeps a `c:` in front) to a hash of its words: nothing of what was said is kept in the marker. */
  readonly items: Readonly<Record<string, string>>;
}

export interface Delivered {
  readonly text: string;
  readonly marker: MemoryMarker;
  readonly lines: number;
  readonly changed: number;
}

const FRAMING_AS_ABOVE = "What you know about them: as above";

/** The key a slot has in the marker: a hash, so no name, title or label is kept; a commitment's slot stays recognisable, for it ends by time and not by a forget. */
function keyOf(slot: string): string {
  return slot.startsWith("c:") ? `c:${hashOf(slot)}` : hashOf(slot);
}

function markerOf(memory: GeneralMemory, full: boolean, strips: boolean): MemoryMarker {
  const entries = memory.items.flatMap((each) => [
    [keyOf(each.slot), each.hash] as const,
    ...(each.members ?? []).map((member) => [keyOf(member.slot), member.hash] as const),
  ]);
  return { full, ...(strips ? { strips: true as const } : {}), items: Object.fromEntries(entries) };
}

/** The words of a line of an earlier copy, as `deliver` found it: a full copy's "- line", or a line of a change. */
function lineWords(line: string): string {
  return line.replace(/^- /u, "").replace(/^What you know about them: as above, plus: /u, "");
}

/**
 * What a turn sends of `memory`: the whole document when nothing of it is in view (`previous` is undefined, the last full copy is out of the replay),
 * after a line the person's data no longer has (a forget or a removal, of a line or of any note under it) or a note whose words changed in place (an edit): then older copies are
 * stripped from the replay, so a forgotten or replaced value is never left in view,
 * or past `GENERAL_MEMORY_CHANGE_LINES` changes; otherwise its change, or "as above, unchanged". A line a newer one replaced reads "no longer: <attribute>", never the old value,
 * and a commitment that ended reads "no longer: <it>", worded as `previous.lines` (the words of the copies in view) had it.
 */
export function deliver(
  memory: GeneralMemory,
  previous: { readonly items: Readonly<Record<string, string>>; readonly lines?: readonly string[] } | undefined,
): Delivered | undefined {
  if (memory.text === "" && previous === undefined) {
    return undefined;
  }
  const full = (stripping: boolean, count: number): Delivered => ({
    text: memory.text,
    marker: markerOf(memory, true, stripping),
    lines: memory.items.length,
    changed: count,
  });
  if (previous === undefined) {
    return full(false, memory.items.length);
  }
  const marker = markerOf(memory, false, false);
  const held = marker.items;
  // A note that still stands but left the line (a newer one, an archive) is a change; a note the person's data lost is a removal.
  const gone = Object.keys(previous.items).filter((slot) => !(slot in held) && memory.quiet?.has(slot) !== true);
  // A reminder or routine ending is time, not a forget: it leaves quietly, and the change says so.
  const ended = gone.filter((slot) => slot.startsWith("c:"));
  if (gone.length > ended.length) {
    return full(true, gone.length);
  }
  // A note whose words the person changed keeps its key: only its hash moves. Its old words are taken back as a forgotten value is, not sent on as a change.
  if (
    memory.items.some((each) =>
      (each.members ?? []).some((member) => keyOf(member.slot) in previous.items && previous.items[keyOf(member.slot)] !== member.hash),
    )
  ) {
    return full(true, 1);
  }
  const plus = memory.items.filter((each) => previous.items[keyOf(each.slot)] !== each.hash);
  const changed = plus.length + gone.length;
  if (changed > GENERAL_MEMORY_CHANGE_LINES) {
    return full(false, changed);
  }
  if (plus.length === 0 && gone.length === 0) {
    return { text: `${FRAMING_AS_ABOVE}, unchanged.`, marker, lines: memory.items.length, changed: 0 };
  }
  const replaced = plus.filter((each) => keyOf(each.slot) in previous.items && each.attribute !== undefined).map((each) => each.attribute as string);
  const closed = ended.map((slot) => {
    const said = (previous.lines ?? []).map(lineWords).find((words) => hashOf(words) === previous.items[slot]);
    return said === undefined ? "a reminder or routine from above" : bare(said).slice(0, 100);
  });
  const parts = [
    ...(plus.length === 0 ? [] : [`plus: ${plus.map((each) => each.text).join("\n")}`]),
    ...(replaced.length === 0 && closed.length === 0 ? [] : [`no longer: ${[...new Set([...replaced, ...closed])].join(", ")}`]),
  ];
  const text = `${FRAMING_AS_ABOVE}, ${parts.join("; ")}`;
  if (estimateTokens(text) > GENERAL_MEMORY_CHANGE_TOKENS) {
    return full(false, changed);
  }
  return { text, marker, lines: memory.items.length, changed };
}
