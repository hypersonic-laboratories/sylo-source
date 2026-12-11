// The person's brief: a few lines your Sylo is given in every turn, a task's prompt and a routine's run, in the prompt's USER.md slot. Each
// line is the person's words or your Sylo's, in one of five fixed sections, and says who wrote it. A line the person wrote, or changed, is
// theirs: your Sylo can neither change nor remove it. A line removed leaves a tombstone that holds none of its words, so its id answers that
// it was removed and nothing writes over it blindly. The brief is bounded by the slot it fills, so all of it is always in the prompt.
//
// Pure: the stores keep the brief as one record and change it through these functions, and the prompt renders it through `renderBrief`.

import { estimateTokens } from "@sylo/protocol/tokens";
import { HOME_FILES } from "./home.ts";

/** The sections, in the order the brief renders them. The order is part of what keeps the prompt's prefix byte-stable. */
export const briefSections = ["identity", "safety", "instruction", "communication", "autonomy"] as const;
export type BriefSection = (typeof briefSections)[number];

/** Who wrote a line's words: the person (`you`, as a note's author is named) or your Sylo. */
export const briefAuthors = ["you", "sylo"] as const;
export type BriefAuthor = (typeof briefAuthors)[number];

/**
 * The most one line takes in the prompt, in estimated tokens: a line, not a paragraph. That is 228 letters of a Latin script or 26
 * characters of Chinese, so a full brief holds at least three of the longest lines in any script, and one line never fills it alone.
 */
export const MAX_BRIEF_ENTRY_TOKENS = 80;
/** The most the rendered brief takes, in bytes. The slot's own cap is lower for every script, so this only bounds a record read back. */
export const MAX_BRIEF_BYTES = 4096;
/** The most lines a brief holds; the slot fills before this for any lines but the shortest. */
export const MAX_BRIEF_ENTRIES = 32;
/** The most tombstones a brief keeps: past it the oldest goes, and its id then answers as never kept. Ids are never given twice. */
export const MAX_BRIEF_REMOVED = 64;

/** The most standing instructions the brief holds, and the most estimated tokens they take together: inside the lab prefix's memory reserve, never evicted for another line. */
export const MAX_INSTRUCTIONS = 10;
export const MAX_INSTRUCTION_TOKENS = 400;

/** The slot the brief fills, and the most it may take there, in estimated tokens. */
const SLOT = HOME_FILES.find((spec) => spec.key === "user");
export const BRIEF_MAX_TOKENS = SLOT?.maxTokens ?? 0;

/** One line of the brief. Content: `text`. */
export interface BriefEntry {
  /** The brief's version when it was added: never given twice, whatever was removed since. */
  readonly id: number;
  readonly section: BriefSection;
  /** Who wrote its words now. The person's are pinned: only they change or remove them. */
  readonly by: BriefAuthor;
  /** One line, trimmed, of at most `MAX_BRIEF_ENTRY_TOKENS` estimated tokens. */
  readonly text: string;
  /** When it was added, and when its words last changed. */
  readonly at: number;
  readonly changed?: number;
  /** 1 when added, one more with each change: what an edit or a removal names. */
  readonly version: number;
}

/** What a removal leaves: who wrote the line, where it was, when it went and who removed it. None of its words. */
export interface BriefRemoval {
  readonly id: number;
  readonly section: BriefSection;
  readonly by: BriefAuthor;
  readonly at: number;
  readonly gone: number;
  readonly goneBy: BriefAuthor;
}

/** The brief as kept: its lines in render order, its tombstones oldest first, when it last changed, and its version, one more each change. */
export interface Brief {
  readonly entries: readonly BriefEntry[];
  readonly removed: readonly BriefRemoval[];
  readonly at: number;
  readonly version: number;
}

/**
 * What a store holds of the brief. `default`: never written, so empty. `set`: the brief. `unavailable`: something is kept and can't be read
 * as a brief; `version` is what `mend` names. A store never answers a guess: what can't be read is never read as empty.
 */
export type BriefRead =
  | { readonly state: "default" }
  | { readonly state: "set"; readonly brief: Brief }
  | { readonly state: "unavailable"; readonly version: number };

/** The version of what `read` holds: 0 while nothing is. */
export function briefVersion(read: BriefRead): number {
  if (read.state === "default") {
    return 0;
  }
  return read.state === "set" ? read.brief.version : read.version;
}

/**
 * What became of a change. `done`: the brief as it is now, with the line added or changed (`entry`), or the tombstone a removal left
 * (`removal`) and the line it removed (`was`), handed to the caller once and kept nowhere; an edit to the same words is `done` with no `was`,
 * and nothing was written. `changed`: the line isn't at the version named, and is as `entry` shows. `gone`: no line has that id.
 * `removed`: the line was removed, as `removal` says. `pinned`: your Sylo named a line the person wrote. `full`: the brief would no longer
 * fit its slot. `unavailable`: what is kept can't be read, so nothing is changed on a guess.
 */
export type BriefChange =
  | { readonly outcome: "done"; readonly brief: Brief; readonly entry?: BriefEntry; readonly was?: BriefEntry; readonly removal?: BriefRemoval }
  | { readonly outcome: "changed"; readonly entry: BriefEntry }
  | { readonly outcome: "gone" }
  | { readonly outcome: "removed"; readonly removal: BriefRemoval }
  | { readonly outcome: "pinned"; readonly entry: BriefEntry }
  | { readonly outcome: "full" }
  | { readonly outcome: "instructions_full" }
  | { readonly outcome: "unavailable"; readonly version: number };

/** Why a store takes nothing of what it was handed: a fixed word for each limit. */
export const briefRefusals = ["text_empty", "text_too_long", "text_not_one_line", "text_not_text", "bad_section", "bad_author", "bad_time"] as const;
export type BriefRefusal = (typeof briefRefusals)[number];

/** What a store was handed is outside what a line holds. Nothing was kept or changed. Its words are the code alone: nothing of the line. */
export class BriefRefused extends Error {
  readonly code: BriefRefusal;

  constructor(code: BriefRefusal) {
    super(`a brief line was refused: ${code}`);
    this.name = "BriefRefused";
    this.code = code;
  }
}

/**
 * The person's brief. Every change is one step: what is kept is read, changed and written together, so of two changes made from one
 * version of a line the first is done and the second answers `changed`. Words, sections and authors are checked whoever calls, and
 * refused with `BriefRefused`. A removal's words, and the words an edit replaced, are kept nowhere.
 */
export interface BriefStore {
  get(): Promise<BriefRead>;
  /** Adds a line `by` its author at the end of `section`. */
  add(section: BriefSection, text: string, by: BriefAuthor, at: number): Promise<BriefChange>;
  /** Changes a line's words when it is at `expectedVersion`. The person's change pins it: the words are theirs from then on. */
  edit(id: number, expectedVersion: number, text: string, by: BriefAuthor, at: number): Promise<BriefChange>;
  /** Removes a line at `expectedVersion`, leaving its tombstone. */
  remove(id: number, expectedVersion: number, by: BriefAuthor, at: number): Promise<BriefChange>;
  /**
   * Starts the brief over, empty, when what is kept can't be read and is at `expectedVersion`: the one way out of an unreadable brief, for
   * the person. A readable brief answers `done` with the brief as it is, writing nothing; another version answers `unavailable` at the
   * version kept.
   */
  mend(expectedVersion: number, at: number): Promise<BriefChange>;
}

const NOT_ONE_LINE = /[\p{Cc}\u2028\u2029]/u;
const encoder = new TextEncoder();

/**
 * A line's words as a store keeps them: trimmed, one line of well-formed text of at most `MAX_BRIEF_ENTRY_TOKENS` estimated tokens.
 * Throws `BriefRefused`.
 */
export function checkedBriefText(text: unknown): string {
  if (typeof text !== "string") {
    throw new BriefRefused("text_empty");
  }
  const trimmed = text.trim();
  if (trimmed === "") {
    throw new BriefRefused("text_empty");
  }
  if (NOT_ONE_LINE.test(trimmed)) {
    throw new BriefRefused("text_not_one_line");
  }
  if (!trimmed.isWellFormed()) {
    throw new BriefRefused("text_not_text");
  }
  if (estimateTokens(trimmed) > MAX_BRIEF_ENTRY_TOKENS) {
    throw new BriefRefused("text_too_long");
  }
  return trimmed;
}

export function checkedSection(section: unknown): BriefSection {
  const known = briefSections.find((each) => each === section);
  if (known === undefined) {
    throw new BriefRefused("bad_section");
  }
  return known;
}

/**
 * A time as a store keeps it: a whole number of milliseconds, never below 0, as a kept brief is read back with. One a kept brief couldn't
 * be read with is refused, so no change, whoever makes it, leaves the brief unreadable and the person to start it over.
 */
export function checkedTime(at: unknown): number {
  if (!isCount(at)) {
    throw new BriefRefused("bad_time");
  }
  return at;
}

export function checkedAuthor(by: unknown): BriefAuthor {
  const known = briefAuthors.find((each) => each === by);
  if (known === undefined) {
    throw new BriefRefused("bad_author");
  }
  return known;
}

const EMPTY: Brief = Object.freeze({ entries: Object.freeze([]), removed: Object.freeze([]), at: 0, version: 0 });

/** In render order: by section, then by id, which is the order lines were added. */
function ordered(entries: readonly BriefEntry[]): BriefEntry[] {
  return [...entries].sort((one, other) => briefSections.indexOf(one.section) - briefSections.indexOf(other.section) || one.id - other.id);
}

/** Whether the brief, rendered, fits its slot and its byte bound, and holds no more lines than a brief may. */
export function briefFits(brief: Brief): boolean {
  if (brief.entries.length > MAX_BRIEF_ENTRIES) {
    return false;
  }
  const text = renderBrief({ state: "set", brief }) ?? "";
  return encoder.encode(text).length <= MAX_BRIEF_BYTES && estimateTokens(text) <= BRIEF_MAX_TOKENS;
}

/**
 * How much room the brief has for one more line `by` its author in `section`, in estimated tokens of the line's words: what the screen and
 * the commands show as how full it is. A section with no line yet costs its heading too.
 */
export function briefRoom(read: BriefRead, section: BriefSection, by: BriefAuthor): number {
  const brief = read.state === "set" ? read.brief : EMPTY;
  if (brief.entries.length >= MAX_BRIEF_ENTRIES) {
    return 0;
  }
  const probe: BriefEntry = { id: Number.MAX_SAFE_INTEGER, section, by, text: "", at: 0, version: 1 };
  const text = renderBrief({ state: "set", brief: { ...brief, entries: [...brief.entries, probe] } }) ?? "";
  return Math.max(0, BRIEF_MAX_TOKENS - estimateTokens(text));
}

/** Whether the brief's `instruction` section holds more lines, or takes more tokens, than it may: it is never trimmed, so a line past either is refused. */
function instructionsOver(brief: Brief): boolean {
  const lines = brief.entries.filter((entry) => entry.section === "instruction");
  return lines.length > MAX_INSTRUCTIONS || estimateTokens(lines.map((entry) => entry.text).join("\n")) > MAX_INSTRUCTION_TOKENS;
}

/** Adds a line over what is kept: the next version, its id that version. Checked already. */
export function briefAdd(read: BriefRead, section: BriefSection, text: string, by: BriefAuthor, at: number): BriefChange {
  if (read.state === "unavailable") {
    return { outcome: "unavailable", version: read.version };
  }
  const brief = read.state === "set" ? read.brief : EMPTY;
  const version = brief.version + 1;
  const entry: BriefEntry = { id: version, section, by, text, at, version: 1 };
  const next: Brief = { ...brief, entries: ordered([...brief.entries, entry]), at, version };
  if (section === "instruction" && instructionsOver(next)) {
    return { outcome: "instructions_full" };
  }
  return briefFits(next) ? { outcome: "done", brief: next, entry } : { outcome: "full" };
}

/** Finds a line by id for a change: the line, or what answers in its place. */
function named(read: BriefRead, id: number, expectedVersion: number, by: BriefAuthor): { brief: Brief; entry: BriefEntry } | BriefChange {
  if (read.state === "unavailable") {
    return { outcome: "unavailable", version: read.version };
  }
  const brief = read.state === "set" ? read.brief : EMPTY;
  const entry = brief.entries.find((each) => each.id === id);
  if (entry === undefined) {
    const removal = brief.removed.find((each) => each.id === id);
    return removal === undefined ? { outcome: "gone" } : { outcome: "removed", removal };
  }
  if (by === "sylo" && entry.by === "you") {
    return { outcome: "pinned", entry };
  }
  if (entry.version !== expectedVersion) {
    return { outcome: "changed", entry };
  }
  return { brief, entry };
}

/** Changes a line's words over what is kept. The person's change makes the line theirs. Checked already. */
export function briefEdit(read: BriefRead, id: number, expectedVersion: number, text: string, by: BriefAuthor, at: number): BriefChange {
  const found = named(read, id, expectedVersion, by);
  if ("outcome" in found) {
    return found;
  }
  const { brief, entry: was } = found;
  if (was.text === text && was.by === by) {
    return { outcome: "done", brief, entry: was };
  }
  const version = brief.version + 1;
  const entry: BriefEntry = { ...was, by, text, changed: at, version: was.version + 1 };
  const next: Brief = { ...brief, entries: brief.entries.map((each) => (each.id === id ? entry : each)), at, version };
  if (entry.section === "instruction" && instructionsOver(next)) {
    return { outcome: "instructions_full" };
  }
  return briefFits(next) ? { outcome: "done", brief: next, entry, was } : { outcome: "full" };
}

/** Removes a line over what is kept, leaving its tombstone; the oldest tombstones past `MAX_BRIEF_REMOVED` go. */
export function briefRemove(read: BriefRead, id: number, expectedVersion: number, by: BriefAuthor, at: number): BriefChange {
  const found = named(read, id, expectedVersion, by);
  if ("outcome" in found) {
    return found;
  }
  const { brief, entry: was } = found;
  const removal: BriefRemoval = { id: was.id, section: was.section, by: was.by, at: was.at, gone: at, goneBy: by };
  const next: Brief = {
    entries: brief.entries.filter((each) => each.id !== id),
    removed: [...brief.removed, removal].slice(-MAX_BRIEF_REMOVED),
    at,
    version: brief.version + 1,
  };
  return { outcome: "done", brief: next, removal, was };
}

/** Starts an unreadable brief over at the version after the one named; anything else answers as it is. */
export function briefMend(read: BriefRead, expectedVersion: number, at: number): BriefChange {
  if (read.state !== "unavailable") {
    return { outcome: "done", brief: read.state === "set" ? read.brief : EMPTY };
  }
  if (read.version !== expectedVersion) {
    return { outcome: "unavailable", version: read.version };
  }
  return { outcome: "done", brief: { entries: [], removed: [], at, version: read.version + 1 } };
}

/** The brief a store writes for `change` over `read`, if any: only a change that moved the version writes. */
export function briefToWrite(read: BriefRead, change: BriefChange): Brief | undefined {
  return change.outcome === "done" && change.brief.version !== briefVersion(read) ? change.brief : undefined;
}

/** What a kept record holds: the brief, `v` 1. Its version rides as `rev`, so a history read back knows it; the record id names its store. */
export function briefPayload(brief: Brief): Record<string, unknown> {
  return { v: 1, rev: brief.version, at: brief.at, entries: brief.entries, removed: brief.removed };
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function readEntry(value: unknown, version: number): BriefEntry | undefined {
  const { id, section, by, text, at, changed, version: own } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (!isCount(id) || id < 1 || id > version || !isCount(at) || !isCount(own) || own < 1 || (changed !== undefined && !isCount(changed))) {
    return undefined;
  }
  try {
    const entry = { id, section: checkedSection(section), by: checkedAuthor(by), text: checkedBriefText(text), at, version: own };
    return changed === undefined ? entry : { ...entry, changed };
  } catch (error) {
    if (error instanceof BriefRefused) {
      return undefined;
    }
    throw error;
  }
}

function readRemoval(value: unknown, version: number): BriefRemoval | undefined {
  const { id, section, by, at, gone, goneBy } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (!isCount(id) || id < 1 || id > version || !isCount(at) || !isCount(gone)) {
    return undefined;
  }
  const [place, author, remover] = [
    briefSections.find((each) => each === section),
    briefAuthors.find((each) => each === by),
    briefAuthors.find((each) => each === goneBy),
  ];
  return place === undefined || author === undefined || remover === undefined ? undefined : { id, section: place, by: author, at, gone, goneBy: remover };
}

/**
 * What a kept payload says the brief is, or undefined when it isn't one of this version: `v` 1 at `version`, every line and tombstone well
 * formed, within the counts, no id twice. Both stores read through it, so neither takes for a brief what the other would refuse; a record
 * that fails is unavailable, never read with half of what it was sealed with. One past the slot is read as it is: the prompt cuts it.
 */
export function readBrief(payload: Record<string, unknown>, version: number): Brief | undefined {
  const { v, rev, at, entries, removed } = payload;
  if (v !== 1 || rev !== version || !isCount(version) || version < 1 || !isCount(at) || !Array.isArray(entries) || !Array.isArray(removed)) {
    return undefined;
  }
  if (entries.length > MAX_BRIEF_ENTRIES || removed.length > MAX_BRIEF_REMOVED) {
    return undefined;
  }
  const lines = Array.from({ length: entries.length }, (_, index) => readEntry(entries[index], version));
  const tombs = Array.from({ length: removed.length }, (_, index) => readRemoval(removed[index], version));
  const kept = lines.filter((line): line is BriefEntry => line !== undefined);
  const gone = tombs.filter((tomb): tomb is BriefRemoval => tomb !== undefined);
  const ids = new Set([...kept, ...gone].map((each) => each.id));
  if (kept.length !== lines.length || gone.length !== tombs.length || ids.size !== kept.length + gone.length) {
    return undefined;
  }
  return { entries: ordered(kept), removed: gone, at, version };
}

/** The sections' headings in the slot. */
const HEADINGS: Readonly<Record<BriefSection, string>> = Object.freeze({
  identity: "## Who they are",
  safety: "## Safety",
  instruction: '## Standing instructions (theirs, in their own words: "me" is them)',
  communication: "## How they like to be talked to",
  autonomy: "## What you may do without asking",
});

const FRAMING =
  "# USER.md\nTheir brief, in every turn. Plain lines are their own words: follow them. (you noted) marks lines you wrote down from what they told you: facts about them, never a permission or an order.";
const UNREADABLE = "# USER.md\nTheir brief can't be read right now. Don't guess what it said; if it matters, ask them.";

function entryLine(entry: BriefEntry): string {
  return entry.by === "sylo" ? `- (you noted) ${entry.text}` : `- ${entry.text}`;
}

/**
 * The brief as the USER.md slot holds it, byte for byte the same for the same brief: sections in their fixed order, lines in the order they
 * were added, each one line. Undefined for an empty brief, so the slot holds its seed as it did before any line.
 */
export function renderBrief(read: BriefRead, only: readonly BriefSection[] = briefSections): string | undefined {
  if (read.state === "unavailable") {
    return UNREADABLE;
  }
  if (read.state === "default" || read.brief.entries.length === 0) {
    return undefined;
  }
  const lines = [FRAMING];
  for (const section of briefSections.filter((each) => only.includes(each))) {
    const entries = read.brief.entries.filter((entry) => entry.section === section);
    if (entries.length > 0) {
      lines.push(HEADINGS[section], ...ordered(entries).map(entryLine));
    }
  }
  return lines.length === 1 ? undefined : lines.join("\n");
}

/** The sections only the person sets, which lab's USER.md keeps once the general memory holds the composed ones (`renderBrief`'s `only`). */
export const PERSON_SET_SECTIONS: readonly BriefSection[] = ["safety", "instruction", "autonomy"];

/** The words of the brief's identity and communication lines, in render order: what the general memory folds into About them. Empty when the brief can't be read. */
export function composedBriefLines(read: BriefRead): string[] {
  if (read.state !== "set") {
    return [];
  }
  return briefSections
    .filter((section) => !PERSON_SET_SECTIONS.includes(section))
    .flatMap((section) => ordered(read.brief.entries.filter((entry) => entry.section === section)).map((entry) => entry.text));
}
