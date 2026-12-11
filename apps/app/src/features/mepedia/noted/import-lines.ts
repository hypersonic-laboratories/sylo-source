/**
 * An import's lines, read on this device from what the person pasted or the file they chose. Nothing here asks a model, a server or
 * your Sylo anything, and nothing in the text can steer anything: it is cut into facts, and that is all that is done with it.
 *
 *   const read = readImport(text);
 *   if (read.kind === "lines") does.bringIn(read, "chatgpt");   // every fact of it, at once, one note each
 *
 * One fact is one note. Another assistant's export comes as a list (one fact a line), or, as ChatGPT's does, as a few long paragraphs
 * of labelled facts run together ("Event: March 23, 2026: Leo turned two. Person: Mira: My wife. Fact: …"). Either way each fact
 * comes in as a note of its own, so that filing gives each note its own subjects and every page reads only what is about it:
 *
 * - The text is cut at its line ends, and inside a line at every label that starts a fact: a word or two and a colon (`Fact:`,
 *   `Person:`, `Event:`, `Preference:`, `Commitment:` …) at the start of the line and again after the end of a sentence. A label that
 *   isn't one of the known ones counts where it starts a line, or starts facts more than once in the text. A colon inside a sentence
 *   ("9:30", "e.g.:", a link) is never a label. A bullet set inside a line ("• ", or "- " and "2. " after a sentence) starts a fact too.
 * - The known labels are taken off ("Preference: I dislike long phone calls." is "I dislike long phone calls."). A person's keeps their name
 *   first, so filing puts it on their page: "Person: Mira: My wife …" is "Mira: my wife …". An event keeps its date: "March 23, 2026:
 *   Leo …". A label this app doesn't know stays on the fact it starts.
 * - A fact longer than a few sentences' worth (`FACT_TEXT`) is cut at the ends of its sentences, short ones kept together. An abbreviation
 *   ("Dr.", "e.g.", "a.m."), an initial, a decimal, an amount or a web address ("Rivo.app") ends no sentence. A fact cut that way carries
 *   the name or date it started with onto each piece.
 * - A bullet or a list's number in front ("- ", "* ", "+ ", "— ", "3. ") is taken off. A number of four digits or more is no list's
 *   ("2019. Moved to Lisbon" keeps its year). Runs of white space are one space.
 * - Left out, and counted (`skipped`): a heading (a line ending in a colon, a Markdown "# …"), a line with no letter in it (a rule, a
 *   code fence, a bare number such as a code "567255"), a lone character, a lone filler word ("OK", "Thanks"), a lone code of letters and
 *   digits, and a fact said twice in the text (compared without case, white space or a full stop at the end). A fact already kept as a
 *   note is your Sylo's to skip (it counts those itself, and a note removed is no longer kept, so the same text brought in again after
 *   Remove comes in again).
 * - A fact still longer than a note can be is cut into several notes, at the end of a sentence where there is one, else between words,
 *   else between characters as a reader sees them (never between a letter and its accent, or through a joined emoji or a flag), and
 *   counted (`split`). Cut and kept, not refused: an import brings everything in.
 * - Facts past the most one import takes are not brought in, and counted (`over`).
 * - Control characters go (a tab becomes a space): a note is plain words. So do the marks that turn the reading order round (the
 *   bidirectional embeddings, overrides and isolates) and the tag characters, which draw nothing and could carry words a person never
 *   sees to whatever reads the note later. Nothing is read as Markdown, a link or a command.
 *
 * A file this app exported itself ("Export notes", as Markdown or JSON) is read back as its notes: each note whole, with its own line
 * breaks, and without the export's headings, its "about" lines and its "who wrote this, and when" lines. Topics and dates don't come
 * with them: an import carries words alone. Who or what each note is about comes back from the JSON alone (`about`, beside the lines),
 * held to the protocol's checks (./subjects `readSubjects`): a list that fails them is left out, and the note comes in about nothing. The
 * Markdown says it for reading, and isn't read for it. Any other app's data file is refused whole, not cut into lines of punctuation: JSON that isn't this app's, text
 * that starts as a data file does but can't be read as one (cut short, or one object to a line), and any file the chooser handed over
 * as data that isn't this app's own.
 */
import { MAX_NOTE_TEXT } from "@sylo/protocol/client/frames";

import { KIND_WORD } from "../words";

import { EXPORT_FORMAT } from "./export";
import type { ImportReading, NotedSubject } from "./source";
import { readSubjects } from "./subjects";

/**
 * The most lines one import brings in: as many as Mepedia keeps at all (a store holds at least 2000 notes, `NOTES_BASE` of the loop's
 * store, and more as it ages), so a paste of any size that could fit comes in whole, as one import. It goes in many ops of the wire's own size (./live).
 */
export const IMPORT_LINES = 2000;
/** The longest a line may be, in characters as a person counts them: a note's own limit. */
export const IMPORT_LINE_TEXT = MAX_NOTE_TEXT;

export type ImportRead =
  | ({ kind: "lines" } & ImportReading)
  /** Nothing in the text is a line to keep. */
  | { kind: "nothing"; skipped: number }
  /** Another app's data file: not lines, and not a format this app reads. */
  | { kind: "other_data" };

const BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
/** The line ends this app's own Markdown export writes. Any other break in it is inside a note's words, and stays there. */
const OWN_BREAK = /\r\n|\r|\n/;
/**
 * A list's bullet (a hyphen, an asterisk, a plus, a dot, an en or em dash) or number, with the space after it. Up to three digits: a
 * longer number in front of a line is a year or an amount, part of what the line says.
 */
const BULLET = /^(?:[-*+•·–—]|\d{1,3}[.)])\s+/;
/** How a data file starts: an object or a list opening, then a key, a string or another opening. "[x] done" and "{curly}" don't. */
const DATA_START = /^(?:\{\s*["}]|\[\s*[{["])/;
const SPACE = /\s/u;
const SENTENCE_END = /[.!?;…。！？]/u;
const MARK = /\p{M}/u;
/** The most tag characters a flag is spelled with: its letters and the mark that ends it. */
const FLAG_TAGS = 8;
/** How far back a cut with no space near it looks for the end of a character. */
const CUT_BACK = 32;
/** A line of this app's Markdown export that says who wrote the note above it, and when. */
const OWN_META = /^_(?:Noted by your Sylo|You wrote this|Brought in(?: from [^_]+)?), [^_]+_$/;
const OWN_COUNT = /^\d+ notes?, exported .+\.$/;
/**
 * A line of this app's Markdown export, just above who wrote the note, that says who or what it is about, as ./export writes it: each
 * subject a name and one of the ten kinds' words in brackets. Nothing looser: a note's own last line ("_About time_") stays the note's.
 */
const KIND_WORDS = Object.values(KIND_WORD)
  .map((word) => word.toLowerCase())
  .join("|");
const OWN_ABOUT = new RegExp(`^_About .+? \\((?:${KIND_WORDS})\\)(?: · .+? \\((?:${KIND_WORDS})\\))*_$`);

/**
 * The text as plain words: no control character but the line breaks asked for, no byte-order mark, no half of a surrogate pair, no mark
 * that reorders what is drawn, and no tag character but those a flag is spelled with (a black flag, then its letters as tags).
 */
function plain(text: string, breaks: boolean): string {
  let out = "";
  // how many more tag characters belong to the flag being read; none outside one
  let flag = 0;
  for (const point of text) {
    const code = point.codePointAt(0) ?? 0;
    if (code >= 0xe0000 && code <= 0xe007f) {
      if (flag > 0) out += point;
      flag = code === 0xe007f ? 0 : Math.max(0, flag - 1);
      continue;
    }
    flag = code === 0x1f3f4 ? FLAG_TAGS : 0;
    if (code === 0xfeff) continue;
    if (code >= 0xd800 && code <= 0xdfff) out += "\ufffd";
    else if (point === "\t") out += " ";
    else if (point === "\n") out += breaks ? "\n" : " ";
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    else if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) continue;
    else out += point;
  }
  return out;
}

const points = (text: string): string[] => [...text];

const isRegional = (point: string | undefined): boolean => {
  const code = point?.codePointAt(0) ?? 0;
  return code >= 0x1f1e6 && code <= 0x1f1ff;
};

/**
 * Whether the code point at `i` belongs with the one before it, as one character to a reader: a mark set on a letter, a skin tone, a
 * part of a joined picture, a tag of a flag, or the second letter of a two-letter flag (counted in pairs from `from`, where a part starts).
 */
function joins(all: readonly string[], i: number, from: number): boolean {
  const here = all[i] ?? "";
  const code = here.codePointAt(0) ?? 0;
  if (MARK.test(here) || code === 0x200c || code === 0x200d || all[i - 1]?.codePointAt(0) === 0x200d) return true;
  if ((code >= 0x1f3fb && code <= 0x1f3ff) || (code >= 0xe0020 && code <= 0xe007f)) return true;
  if (!isRegional(here)) return false;
  let before = 0;
  for (let j = i - 1; j >= from && isRegional(all[j]); j--) before += 1;
  return before % 2 === 1;
}

/**
 * `line` in pieces no longer than a note: cut after the last sentence end in the second half of what fits, else at the last space there,
 * else where the piece is full, stepped back to the end of a character. One pass over the line, however long it is.
 */
export function splitLong(line: string, max = IMPORT_LINE_TEXT): string[] {
  const all = points(line.trim());
  const parts: string[] = [];
  let from = 0;
  while (all.length - from > max) {
    const end = from + max;
    const half = from + max / 2;
    let cut = -1;
    for (let i = end - 1; i >= half; i--) {
      if (SPACE.test(all[i] as string) && SENTENCE_END.test(all[i - 1] ?? "")) {
        cut = i;
        break;
      }
    }
    if (cut < 0) {
      for (let i = end - 1; i >= half; i--) {
        if (SPACE.test(all[i] as string)) {
          cut = i;
          break;
        }
      }
    }
    if (cut < 0) {
      cut = end;
      while (cut > end - CUT_BACK && cut - 1 > from && joins(all, cut, from)) cut -= 1;
      // nothing but marks all the way back: it is cut where it is full, since no part may be longer than a note
      if (cut === end - CUT_BACK) cut = end;
    }
    const part = all.slice(from, cut).join("").trim();
    if (part !== "") parts.push(part);
    from = cut;
    // the space the cut was made at belongs to neither part
    while (from < all.length && SPACE.test(all[from] as string)) from += 1;
  }
  const last = all.slice(from).join("").trim();
  if (last !== "") parts.push(last);
  return parts;
}

/**
 * Whether a line is the text's structure and not something about the person: a heading (a line ending in a colon, a Markdown "# …"),
 * a line with no letter or digit in it, or a list's number with nothing after it. Nothing else is left out, however short.
 */
function isFraming(line: string): boolean {
  if (line.endsWith(":") || line.endsWith("：") || /^#{1,6}\s/.test(line)) return true;
  return !/[\p{L}\p{N}]/u.test(line) || /^\d+[.)]$/.test(line);
}

/**
 * The notes of a JSON file this app exported, with how many of its entries held no words; or why the text isn't one: not data at all,
 * or another app's. `data` says the chooser handed the text over as a data file: then it is this app's own or it is another's, and
 * never lines.
 */
type Subjects = NotedSubject[] | undefined;

function ownJson(text: string, data: boolean): { notes: string[]; about: Subjects[]; unread: number; blank: number } | "not_json" | "other" {
  const trimmed = text.trim();
  if (!data && !trimmed.startsWith("{") && !trimmed.startsWith("[")) return "not_json";
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // not data this device can read whole (cut short, or one object to a line), but data all the same where it starts as data does
    return data || DATA_START.test(trimmed) ? "other" : "not_json";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "other";
  const file = parsed as { format?: unknown; notes?: unknown };
  if (file.format !== EXPORT_FORMAT || !Array.isArray(file.notes)) return "other";
  const notes: string[] = [];
  const about: Subjects[] = [];
  // the notes that say who or what they are about in a way the protocol wouldn't take: they come in about nothing, and are counted
  let unread = 0;
  let blank = 0;
  for (const note of file.notes as unknown[]) {
    const entry = typeof note === "object" && note !== null ? (note as { text?: unknown; about?: unknown }) : {};
    const words = entry.text;
    const kept = typeof words === "string" ? plain(words.replace(/\r\n?/g, "\n"), true).trim() : "";
    if (kept === "") blank += 1;
    else {
      notes.push(kept);
      const subjects = readSubjects(entry.about);
      about.push(subjects);
      // an empty list, like none, names nobody: only a list that names someone wrongly is one Mepedia couldn't read
      if (subjects === undefined && entry.about !== undefined && !(Array.isArray(entry.about) && entry.about.length === 0)) unread += 1;
    }
  }
  return { notes, about, unread, blank };
}

/** The notes of a Markdown file this app exported, or undefined when the text isn't one. */
function ownMarkdown(rows: readonly string[]): string[] | undefined {
  const title = rows.findIndex((row) => row.trim() !== "");
  const count = rows.findIndex((row, i) => i > title && row.trim() !== "");
  if (title < 0 || count < 0 || rows[title]?.trim() !== "# Mepedia notes" || !OWN_COUNT.test(rows[count]?.trim() ?? "")) return undefined;
  const notes: string[][] = [];
  let open: string[] | undefined;
  for (const row of rows.slice(count + 1)) {
    if (row.startsWith("- ")) {
      open = [row.slice(2)];
      notes.push(open);
    } else if (row.startsWith("  ")) open?.push(row.slice(2));
    // an empty line inside a note is the note's own; after its last line it is trimmed away below
    else if (row.trim() === "") open?.push("");
    // a topic's heading: the file's own framing, and the end of the note above it
    else open = undefined;
  }
  return notes.map((note) => {
    while (note.length > 0 && note[note.length - 1] === "") note.pop();
    const last = note[note.length - 1] ?? "";
    if (!OWN_META.test(last.trim())) return note.join("\n");
    // who or what it is about sits just above who wrote it, and is the export's, not the note's
    const words = note.slice(0, -1);
    return (OWN_ABOUT.test(words[words.length - 1]?.trim() ?? "") ? words.slice(0, -1) : words).join("\n");
  });
}

/**
 * Cuts what is too long, and keeps to the most one import takes. `about` is who or what each candidate is about, where a file said so:
 * a line cut in pieces gives each piece the subjects of the whole.
 */
function within(candidates: readonly string[], skipped: number, own?: "markdown" | "json", about?: readonly Subjects[], unread = 0): ImportRead {
  const lines: string[] = [];
  const subjects: Subjects[] = [];
  let split = 0;
  for (const [i, candidate] of candidates.entries()) {
    const pieces = points(candidate).length <= IMPORT_LINE_TEXT ? [candidate] : splitLong(candidate);
    if (pieces.length > 1) split += 1;
    lines.push(...pieces);
    subjects.push(...pieces.map(() => about?.[i]));
  }
  if (lines.length === 0) return { kind: "nothing", skipped };
  const over = Math.max(0, lines.length - IMPORT_LINES);
  const kept = subjects.slice(0, IMPORT_LINES);
  return {
    kind: "lines",
    lines: lines.slice(0, IMPORT_LINES),
    skipped,
    split,
    over,
    ...(own === undefined ? {} : { own }),
    ...(kept.some((each) => each !== undefined) ? { about: kept } : {}),
    ...(unread > 0 ? { aboutUnread: unread } : {}),
  };
}

/** What `text` holds to bring in. `data`: the chooser handed it over as a data file (JSON by its name or type), not as text. */
export function readImport(text: string, { data = false }: { data?: boolean } = {}): ImportRead {
  const json = ownJson(text, data);
  if (json === "other") return { kind: "other_data" };
  if (json !== "not_json") return within(json.notes, json.blank, "json", json.about, json.unread);
  const exported = ownMarkdown(text.split(OWN_BREAK).map((row) => plain(row, false)));
  if (exported !== undefined) {
    return within(
      exported.map((note) => note.trim()).filter((note) => note !== ""),
      0,
      "markdown",
    );
  }
  const rows = text.split(BREAK).map((row) => plain(row, false).trim().replace(BULLET, "").trim());
  const labels = recurringLabels(rows);
  const candidates: string[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const line of rows) {
    if (line === "") continue;
    if (isFraming(line)) {
      skipped += 1;
      continue;
    }
    for (const fact of factsOf(line, labels)) {
      if (fact === "" || isFraming(fact) || isJunk(fact)) {
        skipped += 1;
        continue;
      }
      const key = sameKey(fact);
      if (seen.has(key)) {
        skipped += 1;
        continue;
      }
      seen.add(key);
      candidates.push(fact);
    }
  }
  return within(candidates, skipped);
}

// ───────────────────────────────────────── one fact a note

/**
 * The longest a fact stays whole, in characters: a longer one is cut at the ends of its sentences. A few sentences' worth, so a note
 * says one thing and filing finds its subjects in it alone.
 */
export const FACT_TEXT = 280;
/** A sentence shorter than this is kept with the one beside it when a long fact is cut: "She is 3." says little alone. */
const SHORT_SENTENCE = 40;

/** The labels another assistant's export starts a fact with, and which are taken off it. A person's and an event's keep what follows. */
const KNOWN_LABELS = new Set([
  "fact",
  "person",
  "event",
  "preference",
  "project",
  "goal",
  "place",
  "note",
  "memory",
  "commitment",
  "interest",
  "habit",
  "plan",
  "belief",
  "value",
  "skill",
  "instruction",
]);
/** A label as it starts a fact: a word or up to three (the first with a capital, or any known one), a colon, then a space. */
const LABEL_AT = /^(\p{L}[\p{L}'’-]*(?: [\p{L}'’-]+){0,2}):\s+/u;
/** Where a sentence ends: its mark (or marks), anything that closes after it, then space. */
const SENTENCE_BREAK = /[.!?…;。！？]+["'”’)\]]*\s+/gu;
/** Words a full stop ends without ending the sentence. */
const ABBREVIATIONS = new Set(
  (
    "mr mrs ms mx dr prof sr jr st mt ft vs etc approx appt apt dept est fig vol no nos inc ltd co corp llc gov sen rep gen col lt sgt " +
    "capt cmdr rev hon jan feb mar apr jun jul aug sep sept oct nov dec mon tue tues wed thu thur thurs fri sat sun ave blvd rd hwy " +
    "min max cf al ca"
  ).split(" "),
);
/** The words a description can start with after a person's name that read on lower case: "Mira: my wife". Never a name. */
const LOWER_AFTER_NAME = new Set(["my", "our", "your", "his", "her", "their", "she", "he", "they", "the", "a", "an", "someone", "somebody", "one"]);
/** A name or date a fact starts with, carried onto each piece of it when it is cut. */
const LEAD = /^([^:.!?;]{1,40}):\s+/u;

const isKnown = (label: string): boolean => KNOWN_LABELS.has(label.toLowerCase().replace(/s$/u, ""));
/** A label this app doesn't know must start with a capital: "Interests:" is one, "then:" is a sentence's. */
const looksLabel = (label: string): boolean => isKnown(label) || /^\p{Lu}/u.test(label);

/**
 * Whether the mark at `at` (the first of a run) ends a sentence: not a full stop after an abbreviation, an initial ("J. Smith") or a
 * spelled one ("e.g.", "a.m.", "U.S."). A decimal, an amount or a web address has no space after its dot, so is never asked about.
 */
function endsSentence(text: string, at: number): boolean {
  if (text[at] !== ".") return true;
  let from = at;
  while (from > 0 && !SPACE.test(text[from - 1] as string)) from -= 1;
  const word = text
    .slice(from, at)
    .replace(/^["'“‘([]+/u, "")
    .toLowerCase();
  if (word === "") return true;
  if (ABBREVIATIONS.has(word)) return false;
  if ([...word].length === 1 && /\p{L}/u.test(word)) return false;
  return !/^(?:\p{L}\.)+\p{L}$/u.test(word);
}

/** Where each sentence after the first starts in `text`, as the index of its first character. */
function sentenceStarts(text: string): number[] {
  const starts: number[] = [];
  SENTENCE_BREAK.lastIndex = 0;
  for (let found = SENTENCE_BREAK.exec(text); found !== null; found = SENTENCE_BREAK.exec(text)) {
    const start = found.index + found[0].length;
    if (start < text.length && endsSentence(text, found.index)) starts.push(start);
  }
  return starts;
}

/**
 * The labels this text starts facts with that this app doesn't know: a capitalised word or up to three before a colon, starting facts
 * (after the end of a sentence) twice or more over the whole text. A name said twice that way would count too, and is harmless: an
 * unknown label is cut at and kept, never taken off.
 */
function recurringLabels(rows: readonly string[]): Set<string> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row === "") continue;
    for (const start of [0, ...sentenceStarts(row)]) {
      const label = LABEL_AT.exec(row.slice(start, start + 48))?.[1];
      if (label !== undefined && looksLabel(label) && !isKnown(label)) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
  }
  return new Set([...counts].filter(([, n]) => n >= 2).map(([label]) => label));
}

const labelOf = (text: string, labels: ReadonlySet<string>): string | undefined => {
  const label = LABEL_AT.exec(text.slice(0, 48))?.[1];
  return label !== undefined && (isKnown(label) || labels.has(label)) ? label : undefined;
};

/** A bullet set inside a line, where it starts a fact: "• " anywhere, a hyphen, an asterisk or a list's number only after a sentence. */
const INLINE_BULLET = /\s+[•·]\s+|([.!?…;]["'”’)\]]*)\s+(?:[-*\u2013\u2014]|\d{1,3}[.)])\s+/gu;
/** Where a fact is cut: a control character, which the plain words (`plain`) never hold. */
const CUT = "\u0000";

/** The line cut at every label that starts a fact, where the line itself starts with one. */
function atLabels(line: string, labels: ReadonlySet<string>): string[] {
  if (labelOf(line, labels) === undefined) return [line];
  const cuts = sentenceStarts(line).filter((start) => labelOf(line.slice(start, start + 48), labels) !== undefined);
  return [0, ...cuts].map((start, i) => line.slice(start, cuts[i] ?? line.length).trim());
}

/** A fact without the known label it starts with, its person's name first and its event's date kept. */
function unlabelled(fact: string, labels: ReadonlySet<string>): string {
  const label = labelOf(fact, labels);
  if (label === undefined || !isKnown(label)) return fact;
  const rest = fact.slice((LABEL_AT.exec(fact)?.[0] ?? "").length).trim();
  if (label.toLowerCase().replace(/s$/u, "") !== "person") return rest;
  const named = LEAD.exec(rest);
  if (named === null) return rest;
  const said = rest.slice(named[0].length);
  const first = /^\p{L}+/u.exec(said)?.[0] ?? "";
  // "She supports …" reads "Mira: she supports …"; a name or "I" keeps its capital
  const lower = LOWER_AFTER_NAME.has(first.toLowerCase()) && first !== "I";
  return `${named[1]?.trim()}: ${lower ? said.charAt(0).toLowerCase() + said.slice(1) : said}`;
}

/** A long fact cut at the ends of its sentences, short sentences kept with their neighbour, each piece no longer than `FACT_TEXT` where it can be. */
function bySentence(fact: string): string[] {
  if (points(fact).length <= FACT_TEXT) return [fact];
  const starts = sentenceStarts(fact).filter((start) => !/^\p{Ll}/u.test(fact.slice(start, start + 1)));
  if (starts.length === 0) return [fact];
  const sentences = [0, ...starts].map((start, i) => fact.slice(start, starts[i] ?? fact.length).trim());
  const pieces: string[] = [];
  let open = "";
  for (const sentence of sentences) {
    const short = points(open).length < SHORT_SENTENCE || points(sentence).length < SHORT_SENTENCE;
    if (open === "") open = sentence;
    else if (short && points(open).length + 1 + points(sentence).length <= FACT_TEXT) open = `${open} ${sentence}`;
    else {
      pieces.push(open);
      open = sentence;
    }
  }
  if (open !== "") pieces.push(open);
  // the name or date it started with goes with every piece, so each still says whom or when it is about
  const lead = LEAD.exec(fact)?.[1]?.trim();
  if (lead === undefined) return pieces;
  return pieces.map((piece, i) => (i === 0 || piece.startsWith(`${lead}:`) ? piece : `${lead}: ${piece}`));
}

/** The facts of one line: cut at its inline bullets and its labels, the known labels taken off, long ones cut by sentence. */
function factsOf(line: string, labels: ReadonlySet<string>): string[] {
  const facts: string[] = [];
  const parts = line.replace(INLINE_BULLET, (_, end: string | undefined) => `${end ?? ""}${CUT}`).split(CUT);
  for (const part of parts) {
    const bare = part.trim();
    if (bare === "") continue;
    for (const labelled of atLabels(bare, labels)) {
      const fact = unlabelled(labelled, labels).replace(/\s+/gu, " ").trim();
      facts.push(...(fact === "" ? [""] : bySentence(fact)));
    }
  }
  return facts;
}

/** Whether a fact is no fact by its shape: no letter in it (a code, a bare number), one lone character, or a code of letters and digits. A word is never judged. */
function isJunk(fact: string): boolean {
  if (!/\p{L}/u.test(fact)) return true;
  if (SPACE.test(fact)) return false;
  if (points(fact).length <= 1) return true;
  const bare = fact.replace(/[\p{P}]+$/u, "").toLowerCase();
  return /^[a-z0-9]{5,}$/u.test(bare) && /\d/u.test(bare);
}

/** What two facts said the same way share: no case, one space for each run, no full stop at the end. */
const sameKey = (fact: string): string =>
  fact
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .replace(/[.!?…。]+$/u, "")
    .trim();
