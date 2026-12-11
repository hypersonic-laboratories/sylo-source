/**
 * Which facts a page's prose and box cite, and so which are left for "Also noted": a fact shows once on a page, as a sentence (or a row of
 * the box) or as a line under it. Plain functions on what the article reads as, so each rule is checked here without a screen.
 *
 *   noteOf("n12")                         "12"; nothing for a message ("t3"), a web page ("w1") or anything that names no note
 *   sentencesOf(runs)                     the prose as sentences: the words up to the citations that close them, and the notes those cite
 *   inFootnoteOrder(ids, marks)           the ids as the footnotes number them, lowest first; one with no number after them, in the order given
 *   citedNotes(written, drawn)            the ids of the notes the drawn article's prose and rows cite
 *   alsoNoted(lines, cited)               the ids of the lines no sentence or row cites and that weigh more than a little, and every sensitive one
 */
import { citationsIn } from "@sylo/mepedia/sentences";

import { stepOf } from "../sources/weight";
import type { WrittenArticle } from "./source";
import type { WrittenRun } from "./written-view";

const NOTE_ID = /^[1-9][0-9]{0,14}$/;

/** The id of the note a citation (`n12`) names, if it names one. */
export function noteOf(ref: string): string | undefined {
  const id = ref.slice(1);
  return ref[0] === "n" && NOTE_ID.test(id) ? id : undefined;
}

/** A sentence of prose: the runs up to the citations that close it, and the notes those cite, in order, each once. */
export type Sentence = { runs: WrittenRun[]; facts: string[] };

/**
 * The runs as sentences. A sentence is its words and the citation marks after them; the next words begin another, so "vegetarian,[3] and
 * likes the back room.[1]" is two, each opening its own fact. Words with no citation after them are a sentence that opens nothing.
 */
export function sentencesOf(runs: readonly WrittenRun[]): Sentence[] {
  const out: Sentence[] = [];
  let closed = true;
  for (const run of runs) {
    const cites = run.cite !== undefined;
    if (closed && !cites) out.push({ runs: [], facts: [] });
    // a citation with no words before it belongs to the sentence it follows
    if (out.length === 0) out.push({ runs: [], facts: [] });
    const here = out[out.length - 1] as Sentence;
    here.runs.push(run);
    closed = cites;
    for (const ref of run.refs ?? []) {
      const id = noteOf(ref);
      if (id !== undefined && !here.facts.includes(id)) here.facts.push(id);
    }
  }
  return out;
}

/** The facts a sentence cites as the footnotes number them: [2] before [3]. A fact with no number keeps its place after the numbered ones. */
export function inFootnoteOrder(ids: readonly string[], marks: Readonly<Record<string, number>> | undefined): string[] {
  const at = (id: string) => marks?.[id] ?? Number.POSITIVE_INFINITY;
  return ids
    .map((id, i) => ({ id, i }))
    .sort((a, b) => (at(a.id) === at(b.id) ? a.i - b.i : at(a.id) < at(b.id) ? -1 : 1))
    .map((each) => each.id);
}

/**
 * The notes the article cites in what is drawn: none where it isn't drawn, or where the source gives its prose no numbers (`citations`: a
 * sentence with no mark has no way to open its fact, so its facts stay listed). A row of the box cites a fact without saying it, so it counts
 * only beside prose that cites: an article of rows alone leaves every fact to be listed.
 */
export function citedNotes(written: Pick<WrittenArticle, "derived"> | undefined, drawn: boolean, citations: boolean): ReadonlySet<string> {
  if (written === undefined || !drawn || !citations) return new Set();
  const { lead, sections, citations: all } = written.derived;
  if (![lead, ...sections.map((section) => section.text)].some((text) => citationsIn(text).length > 0)) return new Set();
  return new Set(all.flatMap((ref) => noteOf(ref) ?? []));
}

/**
 * The lines left for "Also noted": those no sentence or row cites, and the sensitive ones, which are kept out of prose and wait to be tapped. A line that
 * weighs "a little" (a one-off ask, a how-to) is a fact and stays in the person's notes, but it is never a page's: it is not listed under one either.
 */
export function alsoNoted(
  lines: readonly { readonly id: string; readonly sensitive?: boolean; readonly importance?: number }[],
  cited: ReadonlySet<string>,
): string[] {
  const little = (line: { readonly importance?: number }) => line.importance !== undefined && stepOf(line.importance) === 0;
  return lines.filter((line) => line.sensitive === true || (!cited.has(line.id) && !little(line))).map((line) => line.id);
}
