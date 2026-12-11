// The index of who and what the person's notes are about, in the prompt's MEMORY.md slot: up to 30 subjects, those whose page the person marked "a lot" first and
// then freshest first, each with its
// kind, roughly how many notes name it, and what kinds of thing are held about it. Keys only: never a value and never a note's words, so nothing said about one subject can be
// read as said about another. It is made from the notes' subjects, times and counts, and from each subject's page the kinds of fact its
// article states, read through `indexKey`, which shows a key only when it names a kind. The person's Leave out keeps any subject whose name
// holds a left-out topic out of it, and any key that matches one.
//
// One exception, for a person (a subject of kind `person`) whose page there is: the page's first sentence, one line saying who they are, stands
// beside the name (`personLines`), so the model knows who is who without a search. It stands only when every note the sentence cites is still
// the person's own words (`fromThePerson`), not sensitive, not archived and not changed since the page was written, when it cites nothing else (no
// web page, no message), and when it passes what Lately holds a line to (no sensitive wording, no order, no link or address, no left-out topic).
// Any other sentence is left out, and the person's line stays as it was.
//
// A sensitive note is read by no one here: it adds no subject, no count and no weight, whatever it says or names. Nor does a faded one. A
// note's weight is its freshness times what it matters (importance against the 0.5 a note without one counts as) and how often it was said
// again, so a fact the person pinned as unimportant ranks its subject lower and notes without importance rank as they always did.
//
// Pure: the host makes it again only when the notes or the setting change, and every score falls at the same rate, so time alone never
// reorders it.
import { deriveArticle } from "@sylo/mepedia/article";
import { indexKey } from "@sylo/mepedia/fact-keys";
import { citationsIn, plainSentence, sentenceSpans } from "@sylo/mepedia/sentences";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { estimateTokens } from "@sylo/protocol/tokens";
import { HOME_FILES } from "./home.ts";
import { fromThePerson, longWordsOf } from "./lately.ts";
import { type MatteredPage, mattersBySubject } from "./page-matters.ts";
import { BOOST_MAX_REPEATS, BOOST_PER_REPEAT, DEFAULT_IMPORTANCE } from "./salience.ts";
import { type Note, type NoteSubjectKind, type Page, subjectKey, subjectsNamed, YOU_PAGE_ADDRESS } from "./store.ts";

/** The most subjects the index lists. */
export const INDEX_SUBJECTS = 30;
/** The most kinds of thing a subject's line says are held about it. */
export const INDEX_FACT_KINDS = 12;
/** A note counts for half as much every sixty days: the globe's own half-life. */
export const INDEX_HALF_LIFE_MS = 60 * 86_400_000;

const SLOT = HOME_FILES.find((spec) => spec.key === "memory");
/** The most the index may take in its slot, in estimated tokens. */
export const INDEX_MAX_TOKENS = SLOT?.maxTokens ?? 0;

/** What the index is made from: of a note, its subjects and when it was written. Nothing else of it is read. */
export type IndexedNote = Pick<Note, "id" | "at" | "changed" | "about" | "sensitive" | "faded" | "importance" | "seen" | "lastSeen" | "by" | "said">;

/** Of a page, who it is about and its article, read only for the predicates of the facts it states. */
export type IndexedPage = Pick<Page, "address" | "title" | "article" | "at"> & Partial<Pick<MatteredPage, "importance" | "importanceBy">>;

/** One subject as the index lists it. Content: `name`, which is a key. `holds` holds fixed words and counts, never a note's words. */
export interface IndexedSubject {
  readonly name: string;
  readonly kind: NoteSubjectKind;
  /**
   * What is held about it, at most `INDEX_FACT_KINDS`: how many notes name it, then, when it has a page, `page` and the kinds of fact the
   * page states, each a key and never a value.
   */
  readonly holds: readonly string[];
  /** For a person with a page whose first sentence may stand (`personLines`): that sentence as one line. Content: the person's words. */
  readonly summary?: string;
}

/** The longest a person's line is, in code points: past it the line is cut at a word. */
export const INDEX_SUMMARY_POINTS = 110;

/**
 * The subjects of `notes`, those whose page the person marked "a lot" first (`pageMatters`), then the rest freshest first, none whose name holds one of `leaveOut`: each note counts for 1 as it is written (`lastSeen ??
 * changed ?? at`) and half every `INDEX_HALF_LIFE_MS` after, times what it matters and how often it was said (see `weightOf`), summed over the
 * notes that name the subject; two of one score go by their key. Scores
 * are taken against the newest note's time, so the order is the one any later clock would give. Spelling and kind are the store's.
 */
export function indexSubjects(
  all: readonly IndexedNote[],
  leaveOut: readonly string[],
  pages: readonly IndexedPage[] = [],
  alsoStands?: (note: IndexedNote) => boolean,
): IndexedSubject[] {
  const notes = all.filter((note) => note.sensitive !== true && note.faded !== true);
  const kept = pageKeys(pages, leaveOut);
  const named = subjectsNamed(notes);
  const lines = personLines(pages, all, leaveOut, alsoStands);
  const lots = new Set([...mattersBySubject(pages)].flatMap(([key, matters]) => (matters === "lot" ? [key] : [])));
  const newest = notes.reduce((latest, note) => Math.max(latest, seenAt(note)), 0);
  const scores = new Map<string, number>();
  for (const note of notes) {
    const weight = weightOf(note, newest);
    for (const key of new Set((note.about ?? []).map((subject) => subjectKey(subject.name)))) {
      scores.set(key, (scores.get(key) ?? 0) + weight);
    }
  }
  return [...named]
    .filter(([, subject]) => !leftOutBy(leaveOut, [subject.name]))
    .sort(
      ([oneKey], [otherKey]) =>
        Number(lots.has(otherKey)) - Number(lots.has(oneKey)) ||
        (scores.get(otherKey) ?? 0) - (scores.get(oneKey) ?? 0) ||
        (oneKey < otherKey ? -1 : Number(oneKey > otherKey)),
    )
    .map(([key, subject]) => ({
      name: subject.name,
      kind: subject.kind,
      holds: [notesHeld(subject.notes), ...(kept.get(key) ?? [])].slice(0, INDEX_FACT_KINDS),
      ...summaryOf(subject.kind, lines.get(key)),
    }));
}

/**
 * How many notes name a subject, as the index says it: "1 note", "a few notes" (2 to 4) or "many notes". In steps, not the count: the index
 * is in the system prompt, and a count that moved with every note kept would change the prompt, and lose its cache, for the whole history.
 */
export function notesHeld(count: number): string {
  if (count <= 1) {
    return "1 note";
  }
  return count < 5 ? "a few notes" : "many notes";
}

/** When a note was last said, changed or kept, whichever is latest known: what its freshness runs from. */
function seenAt(note: IndexedNote): number {
  return note.lastSeen ?? note.changed ?? note.at;
}

/** A note's weight against `newest`: 1 as fresh as the newest, halving every `INDEX_HALF_LIFE_MS`, scaled by importance and by repeats. */
function weightOf(note: IndexedNote, newest: number): number {
  const fresh = 0.5 ** ((newest - seenAt(note)) / INDEX_HALF_LIFE_MS);
  const matters = (note.importance ?? DEFAULT_IMPORTANCE) / DEFAULT_IMPORTANCE;
  const boost = 1 + BOOST_PER_REPEAT * Math.min(Math.max(0, (note.seen ?? 1) - 1), BOOST_MAX_REPEATS);
  return fresh * matters * boost;
}

/**
 * For each subject with a page, by its key: `page`, then the kinds of fact its article states, in the article's order, each once. A predicate
 * `indexKey` won't show (one that names its value, `lives_in_lisbon`) is left out, and so is a key that matches a left-out topic. The
 * person's own page is no subject's.
 */
function pageKeys(pages: readonly IndexedPage[], leaveOut: readonly string[]): Map<string, string[]> {
  const keys = new Map<string, string[]>();
  for (const page of pages) {
    if (page.address === YOU_PAGE_ADDRESS) {
      continue;
    }
    const shown = deriveArticle(page.article).facts.flatMap((fact) => {
      const key = indexKey(fact.predicate);
      return key === undefined || leftOutBy(leaveOut, [key.replaceAll("_", " ")]) ? [] : [key];
    });
    keys.set(subjectKey(page.title), ["page", ...new Set(shown)]);
  }
  return keys;
}

/**
 * For each person with a page, by the subject's key: the page's first sentence as one line, when it may stand. The sentence must cite notes
 * alone (`[^n12]`), each still kept, not archived, not sensitive, the person's own words and not changed since the page was written; it must pass
 * the wording checks of Lately's lines and match no topic they leave out. A sentence that opens with the person's own name loses it, as the line
 * already starts with it.
 */
export function personLines(
  pages: readonly IndexedPage[],
  notes: readonly IndexedNote[],
  leaveOut: readonly string[],
  /** A further check every cited note must pass (lab: `renderable`); the default mode's index passes none. */
  alsoStands: (note: IndexedNote) => boolean = () => true,
): Map<string, string> {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const lines = new Map<string, string>();
  for (const page of pages) {
    if (page.address === YOU_PAGE_ADDRESS || !page.address.startsWith("person/")) {
      continue;
    }
    const lead = deriveArticle(page.article).lead;
    const span = sentenceSpans(lead)[0];
    if (span === undefined) {
      continue;
    }
    const sentence = lead.slice(span.start, span.end);
    const refs = citationsIn(sentence);
    if (
      refs.length === 0 ||
      !refs.every((ref) => /^n[1-9][0-9]*$/.test(ref)) ||
      !refs.every((ref) => standsFor(byId.get(Number(ref.slice(1))), page.at, alsoStands))
    ) {
      continue;
    }
    const plain = plainSentence(sentence);
    const bare = withoutName(plain, page.title);
    const words = longWordsOf(bare, leaveOut, INDEX_SUMMARY_POINTS)?.replace(/[.\s]+$/u, "");
    if (words !== undefined && words !== "") {
      lines.set(subjectKey(page.title), words);
    }
  }
  return lines;
}

// The sentence without the person's name, in full or first name alone, that it opens with, and the "is" or "was" after it ("Ana Mendes teaches ..." and
// "Ana is a nurse" read "teaches ..." and "a nurse"): the line already starts with the name.
function withoutName(sentence: string, title: string): string {
  const first = title.split(/\s+/u)[0] ?? title;
  for (const name of [title, first]) {
    if (name !== "" && sentence.toLowerCase().startsWith(`${name.toLowerCase()} `)) {
      const rest = sentence
        .slice(name.length)
        .trim()
        .replace(/^(?:is|was) /iu, "");
      return rest === "" ? sentence : rest;
    }
  }
  return sentence;
}

function summaryOf(kind: string, line: string | undefined): { summary?: string } {
  return kind === "person" && line !== undefined ? { summary: line } : {};
}

// Whether a cited note still holds what the page says of it: kept, the person's own words, not sensitive or archived, and not changed since the page was written.
function standsFor(note: IndexedNote | undefined, writtenAt: number, alsoStands: (note: IndexedNote) => boolean): boolean {
  return (
    note !== undefined && note.sensitive !== true && note.faded !== true && fromThePerson(note) && (note.changed ?? note.at) <= writtenAt && alsoStands(note)
  );
}

const FRAMING =
  "# MEMORY.md\nWho and what their notes are about, freshest first: names and kinds, and for a person one line from their page, never more of what the notes say. Read a note, or its page, before you rely on it.";

function subjectLine(subject: IndexedSubject): string {
  const holds = subject.holds.slice(0, INDEX_FACT_KINDS).join(", ");
  return subject.summary === undefined
    ? `- ${subject.kind}/${subject.name} — holds: ${holds}`
    : `- ${subject.kind}/${subject.name} — ${subject.summary} (holds: ${holds})`;
}

function moreLine(more: number): string {
  return `(${more} more: sylo note subjects lists them all.)`;
}

/**
 * The index as the MEMORY.md slot holds it, byte for byte the same for the same subjects: the first `INDEX_SUBJECTS`, as many whole lines as
 * fit `maxTokens` with a last line saying how many were left out. Undefined with no subject, so the slot holds its seed as before.
 */
export function renderIndex(subjects: readonly IndexedSubject[], maxTokens: number = INDEX_MAX_TOKENS): string | undefined {
  if (subjects.length === 0) {
    return undefined;
  }
  const lines = [FRAMING];
  for (const [at, subject] of subjects.slice(0, INDEX_SUBJECTS).entries()) {
    const after = subjects.length - at - 1;
    const tried = [...lines, subjectLine(subject), ...(after > 0 ? [moreLine(after)] : [])];
    if (estimateTokens(tried.join("\n")) > maxTokens) {
      break;
    }
    lines.push(subjectLine(subject));
  }
  const listed = lines.length - 1;
  if (listed === 0) {
    return undefined;
  }
  return [...lines, ...(listed < subjects.length ? [moreLine(subjects.length - listed)] : [])].join("\n");
}
