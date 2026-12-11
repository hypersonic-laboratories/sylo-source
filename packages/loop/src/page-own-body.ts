// The person's own page, told once by construction: each fact handed goes to exactly one writing unit unless code leaves it out for a reason (the lead tells it, another
// fact holds it whole, it is a dated errand), no call writes a summary, and `ownComplete` refuses a write on whose stored words a fact is not told. Nothing here removes a
// sentence for resembling another: a note is identified by where it was handed to the writer.

import { sentenceSpans, withoutCitations } from "@sylo/mepedia/sentences";
import type { ArticleInput, ArticleNote } from "./page-articles.ts";
import { BUSINESS_VENTURES, CAREER, ownSectionTitles, ownTitle, ownVentures, PERSONAL_LIFE, personalNoteIds } from "./page-lead.ts";
import type { Outline } from "./page-writer.ts";

/** A page of at most this many facts is refused when any is untold; a longer one only when a kept box row cites the untold note. */
export const OWN_STRICT_NOTES = 40;

/** Added to a unit's system prompt: the unit owns its notes, tells each once, and never sums up. */
export const OWN_UNIT_LINE = `Every note in <notes> was chosen for this section and is told nowhere else on the page: say what each one states, once. Write no sentence that opens or closes the section by summing it up. <lead> is the page's first sentence, already written: do not say again what it says. Never mention a note or its number in the text. Notes that state the same fact are all cited by the one sentence that tells it, however many they are: this overrides the three refs above, as a note left uncited is a fact the page does not tell. Under "${BUSINESS_VENTURES}", give each venture a paragraph of its own that opens by naming it (linked from <pages> where it is there), told only from the notes in <notes> about it, each sentence cited by the notes it says.`;

/** The editor's `omit` line on the own page: nothing is left out by the editor, and code leaves out only what has a reason. */
export const OWN_OUTLINE_LINE = "On the owner's page every ref goes in a section; leave `omit` empty. This replaces what is said above of omitting a note.";

/** One writing unit: a section of the own page, the notes it tells and the outline's story for it. */
export interface OwnUnit {
  readonly title: string;
  readonly story: string;
  readonly refs: readonly number[];
}

/** Why a fact is in no unit: the lead tells it, another placed fact holds every word of it, it is a dated one-off; or, on a page past the strict size only, the editor omitted it. */
export type LeftWhy = "lead" | "repeat" | "errand" | "omit";

export interface OwnPlan {
  readonly units: readonly OwnUnit[];
  /** The notes the composed lead already tells whole: in no unit. */
  readonly leadNotes: readonly number[];
  /** Every fact handed that is in no unit, each with its reason. */
  readonly left: readonly { readonly id: number; readonly why: LeftWhy }[];
  /** The union of the units' refs. */
  readonly placed: ReadonlySet<number>;
}

interface Told {
  readonly text: string;
  readonly refs: readonly number[];
}

/** The part of the checked document `untold` reads. */
export interface OwnDoc {
  readonly sections: readonly { readonly paragraphs: readonly (readonly Told[])[] }[];
}

const STOP = new Set(
  "the and for with from that this these those into onto over under after before about than then also not was were are has have had his her their its they them she him who what which when where while been being is of to in on at by as an or but so if it be do does did can will would may might very much more most some any all one two our your you".split(
    " ",
  ),
);
// words that name the subject or the page, never a fact
const SUBJECT_WORDS = ["user", "sylo", "main", "person", "owner"];

/** A word cut to its stem so that "sailing" and "sail", "libraries" and "library" meet. */
function stem(word: string): string {
  if (word.length > 5) {
    return word.slice(0, word.length - 2);
  }
  return word.length > 4 ? word.slice(0, word.length - 1) : word;
}

const meets = (one: string, other: string): boolean =>
  one === other || (Math.min(one.length, other.length) >= 4 && (one.startsWith(other) || other.startsWith(one)));

function stripWords(input: Pick<ArticleInput, "names" | "title">): Set<string> {
  const names = [input.names?.person, input.names?.sylo, input.title].flatMap((each) => each?.toLowerCase().match(/\p{L}+/gu) ?? []);
  return new Set([...names, ...SUBJECT_WORDS]);
}

/** The name, number and content words of a text, stemmed, with the subject's own names and citations taken out. */
export function factWords(text: string, strips: ReadonlySet<string>): string[] {
  const plain = text
    .replace(/\[\^n\d+\]/gu, " ")
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/gu, "$1")
    .replace(/\{user(?:\.first)?\}|\{sylo\}/gu, " ")
    .toLowerCase();
  const found = plain.match(/\p{L}+|\d+/gu) ?? [];
  return [
    ...new Set(
      found
        .filter((word) => /^\d/u.test(word) || (word.length >= 3 && !STOP.has(word) && !strips.has(word)))
        .map((word) => (/^\d/u.test(word) ? word : stem(word))),
    ),
  ];
}

const shares = (one: readonly string[], other: readonly string[]): boolean => one.some((word) => other.some((each) => meets(word, each)));

const ACRONYM = /(?<!\p{L})\p{Lu}{2,6}(?!\p{L})/gu;

/** Whether a sentence spells out an acronym the clause writes, by the first letters of words in a row ("CEO" and "chief executive officer"). */
function spellsOut(sentence: string, clause: string): boolean {
  const acronyms = clause.match(ACRONYM) ?? [];
  if (acronyms.length === 0) {
    return false;
  }
  const initials = (withoutCitations(sentence).match(/\p{L}+/gu) ?? []).map((word) => word.charAt(0).toLowerCase()).join("");
  return acronyms.some((each) => initials.includes(each.toLowerCase()));
}
const holdsAll = (held: readonly string[], wanted: readonly string[]): boolean => wanted.every((word) => held.some((each) => meets(word, each)));

const noteWords = (note: ArticleNote, strips: ReadonlySet<string>): string[] => factWords(note.text, strips);

/** The kept box rows' items: the words of each and the notes it cites. An item with no citation of its own takes the next one's (a list cited once, at its end). */
function rowItems(rows: readonly string[], strips: ReadonlySet<string>): { readonly words: string[]; readonly refs: number[] }[] {
  const items: { words: string[]; refs: number[] }[] = [];
  for (const row of rows) {
    const value = row.match(/^\s*\[fact\s+[a-z][a-z0-9_]*\]:\s*<(.*)>\s*$/iu)?.[1];
    if (value === undefined) {
      continue;
    }
    const parts = value
      .split(/\s*[;,]\s*/u)
      .map((part) => ({ words: factWords(part, strips), refs: [...part.matchAll(/\[\^n(\d+)\]/gu)].map((match) => Number(match[1])) }));
    let next: number[] = [];
    for (const part of parts.reverse()) {
      next = part.refs.length > 0 ? part.refs : next;
      items.push({ words: part.words, refs: next });
    }
  }
  return items;
}

/** The facts of the own page: every note handed for it but the role note, which says whose Sylo the person uses and is told by the lead. The page answers for exactly these. */
export function ownFacts(input: Pick<ArticleInput, "notes" | "roleNote">): ArticleNote[] {
  return input.notes.filter((each) => each.id !== input.roleNote);
}

// biome-ignore lint/security/noSecrets: weekday names of a pattern
const WEEKDAY = "mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun";
const DATED = new RegExp(
  `\\b(?:(?:${WEEKDAY})(?:day)?|today|tonight|tomorrow|this week|next week|this weekend|next weekend|\\d{1,2}[/.-]\\d{1,2}(?:[/.-]\\d{2,4})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.? \\d{1,2})\\b`,
  "iu",
);
const OBLIGED = /\b(?:needs? to|has to|have to|must|should|is due|appointment|meeting|dinner|flight|deadline)\b/iu;
const HABIT = new RegExp(`\\b(?:every|each|weekly|daily|monthly|usually|always|(?:${WEEKDAY})days)\\b`, "iu");

/** A dated one-off: its text holds a weekday, a date or a near day together with an obligation or an appointment, and no word of habit. The list errs towards keeping a fact. */
export function isErrand(text: string): boolean {
  return DATED.test(text) && OBLIGED.test(text) && !HABIT.test(text);
}

/**
 * The units of the own page, from the editor's outline: one per section, every fact in at most one. On a page of at most `OWN_STRICT_NOTES` facts the editor's `omit` is
 * read by nobody: a fact is left out only for a reason code, `lead` (the lead tells it whole), `repeat` (one other placed fact holds every word of it: the longer text wins, then the
 * lower id) or `errand`; everything else is placed in the section the outline names, else by code (Personal life when it is about private life, else Career). A longer page keeps
 * the editor's omit, as before, unless a kept box row cites the fact.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one plan, its reasons in order (lead, errand, repeat, placement), each a short branch
export function ownPlan(
  outline: Pick<Outline, "sections" | "omit">,
  input: ArticleInput,
  rows: readonly string[],
  lead: { readonly text: string; readonly refs: readonly number[] },
): OwnPlan {
  const strips = stripWords(input);
  const titles = ownSectionTitles(input, rows);
  const ventures = ownVentures(input, rows);
  const personal = personalNoteIds(input, rows);
  const facts = ownFacts(input);
  const strict = facts.length <= OWN_STRICT_NOTES;
  const byId = new Map(input.notes.map((note) => [note.id, note]));
  const leadWords = factWords(lead.text, strips);
  const leadNotes = new Set(
    lead.refs.filter((id) => {
      const note = byId.get(id);
      return note !== undefined && holdsAll(leadWords, noteWords(note, strips));
    }),
  );
  const left = new Map<number, LeftWhy>();
  for (const fact of facts) {
    // a fact with no word of its own (the person's name) is what the lead's first words say
    if (leadNotes.has(fact.id) || noteWords(fact, strips).length === 0) {
      left.set(fact.id, "lead");
    }
  }
  if (strict) {
    const kept: ArticleNote[] = [];
    const candidates = facts
      .filter((fact) => !left.has(fact.id) && !isErrand(fact.text))
      .sort((one, other) => other.text.length - one.text.length || one.id - other.id);
    for (const fact of facts) {
      if (!left.has(fact.id) && isErrand(fact.text)) {
        left.set(fact.id, "errand");
      }
    }
    for (const fact of candidates) {
      const words = noteWords(fact, strips);
      if (kept.some((other) => holdsAll(noteWords(other, strips), words))) {
        left.set(fact.id, "repeat");
      } else {
        kept.push(fact);
      }
    }
  }
  const omitted = new Set(strict ? [] : outline.omit.map((ref) => Number(ref.slice(1))));
  const boxed = new Set(rowItems(rows, strips).flatMap((item) => item.refs));
  const units = new Map<string, { story: string; refs: number[] }>();
  const claimed = new Set<number>();
  const place = (title: string, story: string, id: number): void => {
    if (claimed.has(id) || leadNotes.has(id) || left.has(id) || id === input.roleNote || !byId.has(id)) {
      return;
    }
    claimed.add(id);
    const unit = units.get(title) ?? { story, refs: [] };
    // several outline sections (one per venture) may meet in one unit: each keeps its story
    if (story !== "" && !unit.story.includes(story)) {
      unit.story = unit.story === "" ? story : `${unit.story} ${story}`;
    }
    unit.refs.push(id);
    units.set(title, unit);
  };
  for (const section of outline.sections) {
    for (const ref of section.refs) {
      place(ownTitle(section.title, titles, ventures) ?? CAREER, section.story, Number(ref.slice(1)));
    }
  }
  for (const fact of facts) {
    if (!claimed.has(fact.id) && !left.has(fact.id)) {
      if (omitted.has(fact.id) && !boxed.has(fact.id)) {
        left.set(fact.id, "omit");
      } else {
        place(personal.has(fact.id) ? PERSONAL_LIFE : CAREER, "", fact.id);
      }
    }
  }
  const ordered = titles.flatMap((title) => (units.has(title) ? [{ title, story: units.get(title)?.story ?? "", refs: units.get(title)?.refs ?? [] }] : []));
  return {
    units: ordered,
    leadNotes: [...leadNotes],
    left: facts.filter((fact) => left.has(fact.id)).map((fact) => ({ id: fact.id, why: left.get(fact.id) as LeftWhy })),
    placed: new Set(ordered.flatMap((unit) => unit.refs)),
  };
}

/**
 * The refs of a unit's sentence made honest: cut to the unit's notes, a ref whose note shares no name, number or content word with the sentence dropped while one
 * remains, and a sentence left with none given what `fallback` finds in the unit's notes. After this "cites n" means "written from n and says something of n".
 */
export function ownRefs(
  sentence: Told,
  unit: readonly ArticleNote[],
  input: ArticleInput,
  fallback: (text: string, notes: readonly ArticleNote[]) => number[] | undefined,
): number[] {
  const strips = stripWords(input);
  const own = new Map(unit.map((note) => [note.id, note]));
  const words = factWords(sentence.text, strips);
  let refs = [...new Set(sentence.refs)].filter((ref) => own.has(ref));
  for (const ref of [...refs]) {
    const note = own.get(ref);
    if (refs.length > 1 && note !== undefined && !shares(words, noteWords(note, strips))) {
      refs = refs.filter((each) => each !== ref);
    }
  }
  return refs.length > 0 ? refs : (fallback(sentence.text, unit) ?? []);
}

/** The fact clauses of a note's text (cut at sentence ends, `;`, commas and "and"), with a word of fact each: a clause with none is no fact. */
export function noteClauses(text: string, strips: ReadonlySet<string>): { readonly clause: string; readonly words: string[] }[] {
  return text
    .split(/[.!?;,\n]+|\s+and\s+/iu)
    .map((clause) => clause.trim())
    .map((clause) => ({ clause, words: factWords(clause, strips) }))
    .filter((each) => each.words.length > 0);
}

/**
 * The placed notes the page does not tell, and of them those a kept box row cites. A note is told when every fact clause of its text is told by a kept sentence
 * that cites it and shares a word with the clause (a note of several facts is not told by one of them), and, for every item of a kept box
 * row that cites it, a sentence citing it holds a word of that item (an item with no word is skipped): the box is the page's facts of record.
 */
export function untold(
  doc: OwnDoc,
  plan: OwnPlan,
  input: ArticleInput,
  rows: readonly string[],
  lead?: Told,
): { readonly left: number[]; readonly boxed: number[]; readonly gaps: ReadonlyMap<number, readonly string[]> } {
  const strips = stripWords(input);
  const sentences = doc.sections.flatMap((section) => section.paragraphs.flat());
  const items = rowItems(rows, strips);
  const left: number[] = [];
  const gaps = new Map<number, string[]>();
  const byId = new Map(input.notes.map((note) => [note.id, note]));
  // the composed lead tells what it says of the notes it cites, for a box item's words (the note itself must still be told by the body)
  const wordsCiting = (ids: readonly number[]): string[][] =>
    [...sentences, ...(lead === undefined ? [] : [lead])]
      .filter((each) => each.refs.some((ref) => ids.includes(ref)))
      .map((each) => factWords(each.text, strips));
  // an item cited by several notes ("sailing club; chess [^n6][^n9]") is told by a sentence that cites any of them and holds a word of it
  const itemTold = (item: { readonly words: string[]; readonly refs: number[] }): boolean =>
    item.words.length === 0 || wordsCiting(item.refs).some((words) => shares(words, item.words));
  for (const id of plan.placed) {
    const citingSentences = sentences.filter((each) => each.refs.includes(id));
    const citing = citingSentences.map((each) => factWords(each.text, strips));
    // a clause is told by a citing sentence that shares a word with it, or that writes out an acronym it uses
    const clauses = noteClauses(byId.get(id)?.text ?? "", strips).filter(
      (each) => !citing.some((words) => shares(words, each.words)) && !citingSentences.some((sentence) => spellsOut(sentence.text, each.clause)),
    );
    const told = citing.length > 0 && clauses.length === 0 && items.filter((item) => item.refs.includes(id)).every(itemTold);
    if (!told) {
      left.push(id);
      gaps.set(
        id,
        clauses.map((each) => each.clause),
      );
    }
  }
  const cited = new Set(items.flatMap((item) => item.refs));
  return { left, boxed: left.filter((id) => cited.has(id)), gaps };
}

const ROW_VALUE = /^(\s*\[fact\s+[a-z][a-z0-9_]*\]:\s*<)(.*)(>\s*)$/iu;
const ROW_REF = /\s*\[\^n(\d+)\]/gu;

/** A row's items' own refs, and the refs each is cited by: its own, else the next item's (a list cited once, at its end). Items of one list share one array. */
function itemRefs(items: readonly string[]): { readonly own: number[][]; readonly shared: number[][] } {
  const own = items.map((item) => [...item.matchAll(ROW_REF)].map((each) => Number(each[1])));
  const shared: number[][] = [];
  let next: number[] = [];
  for (let at = items.length - 1; at >= 0; at -= 1) {
    next = (own[at] ?? []).length > 0 ? (own[at] ?? []) : next;
    shared[at] = next;
  }
  return { own, shared };
}

/**
 * The box rows cut to what the page tells, as `untold` reads them: a ref to a note the page leaves untold comes out of its row, an item no sentence citing
 * its other refs holds a word of goes, and a row left with no item is no row. The box is the page's facts of record, so it says nothing the page does not.
 */
export function toldRows(
  rows: readonly string[],
  sentences: readonly Told[],
  untoldIds: ReadonlySet<number>,
  input: Pick<ArticleInput, "names" | "title">,
): { readonly rows: string[]; readonly cut: number } {
  const strips = stripWords(input);
  const said = sentences.map((each) => ({ words: factWords(each.text, strips), refs: each.refs }));
  let cut = 0;
  const out: string[] = [];
  for (const row of rows) {
    const match = row.match(ROW_VALUE) ?? undefined;
    if (match === undefined) {
      out.push(row);
      continue;
    }
    // the value's items and the separators between them, in turn: an item with no ref of its own takes the next one's (a list cited once, at its end)
    const pieces = (match[2] ?? "").split(/(\s*[;,]\s*)/u);
    const items = pieces.filter((_, at) => at % 2 === 0);
    const { own, shared } = itemRefs(items);
    const keep = items.map((item, at) => {
      const words = factWords(item, strips);
      const refs = (shared[at] ?? []).filter((id) => !untoldIds.has(id));
      return words.length === 0 || said.some((each) => each.refs.some((ref) => refs.includes(ref)) && shares(each.words, words));
    });
    const kept = items.flatMap((_, at) => (keep[at] === true ? [at] : []));
    cut += items.length - kept.length;
    const value = kept
      .map((at, place) => {
        const mine = own[at] ?? [];
        const after = kept[place + 1];
        // an item keeps its own refs; the last kept item of a list cited once takes the list's refs when the item that carried them is gone
        const carries = mine.length === 0 && (after === undefined || shared[after] !== shared[at]);
        const refs = carries ? (shared[at] ?? []) : mine;
        cut += mine.filter((id) => untoldIds.has(id)).length;
        const cites = refs.filter((id) => !untoldIds.has(id)).map((id) => ` [^n${id}]`);
        const before = place === 0 ? "" : (pieces[2 * at - 1] ?? "; ");
        return `${before}${(items[at] ?? "").replace(ROW_REF, "").trim()}${cites.join("")}`;
      })
      .join("");
    if (value !== "") {
      out.push(`${match[1] ?? ""}${value}${match[3] ?? ""}`);
    }
  }
  return { rows: out, cut };
}

const CITATION_STRICT = /\[\^n[1-9]\d{0,14}\]/gu;
const WIKILINK_LABEL = /\[\[[^\]|]*\|([^\]]*)\]\]/gu;

/** The sentences of a canonical article's lead and sections (rows and headings are none), each without its citations and with the ids of the notes it cites: what an audit reads. */
export function articleSentences(article: string): { readonly text: string; readonly refs: number[] }[] {
  const out: { text: string; refs: number[] }[] = [];
  for (const line of article.split("\n")) {
    if (line.trim() === "" || /^\s{0,3}#/u.test(line) || /^\s*\[(?:fact|link|web)\b/iu.test(line)) {
      continue;
    }
    for (const span of sentenceSpans(line)) {
      const sentence = line.slice(span.start, span.end);
      const refs = [...sentence.matchAll(CITATION_STRICT)].map((match) => Number(match[0].slice(3, -1)));
      out.push({ text: withoutCitations(sentence), refs: [...new Set(refs)] });
    }
  }
  return out;
}

/**
 * The facts the stored own page does not tell, read on the exact words handed to the store: every fact of `ownFacts` but those code left out (`left`) must be told by a
 * sentence of the page that cites it (`untold`'s clause rule), whoever wrote, linked or cut the words. A page past `OWN_STRICT_NOTES` facts answers only for the facts a kept
 * box row cites. The page is stored only when this is empty.
 */
export function ownComplete(article: string, input: ArticleInput, left: ReadonlySet<number>): { readonly id: number; readonly clauses: readonly string[] }[] {
  const facts = ownFacts(input);
  // On a strict page the rule is the clause rule alone: the box rows the code adds after the writer (the family) are no sentence to be told. A longer page keeps the box rule.
  const strict = facts.length <= OWN_STRICT_NOTES;
  const rows = strict ? [] : article.split("\n").filter((line) => /^\s*\[fact\s/iu.test(line));
  const wanted = facts.filter((fact) => !left.has(fact.id));
  const sentences = articleSentences(article).map((each) => ({ text: each.text.replace(WIKILINK_LABEL, "$1"), refs: each.refs }));
  const found = untold(
    { sections: [{ paragraphs: [sentences] }] },
    { units: [], leadNotes: [], left: [], placed: new Set(wanted.map((fact) => fact.id)) },
    input,
    rows,
  );
  const refused = strict ? found.left : found.boxed;
  return refused.map((id) => ({ id, clauses: found.gaps.get(id) ?? [] }));
}
