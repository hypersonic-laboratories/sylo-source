/**
 * Whether the notes that name a subject make it a page. "A fact is not a page": the edge writes a subject's article only once its notes make
 * one (`isPageWorthy`, packages/loop/src/page-articles.ts), and the pages drawn from the notes on this device say the same, so a subject
 * named once in passing (a city in a trip, a restaurant) stays a fact on the person's page and is no row of its own that looks like a page.
 * Only a note that ties the subject to the person's own life counts (`touchesPerson`): an investor, a rival or a city that a note of researched
 * background names is a fact on the company's page, not a page.
 *
 *   person, pet                              one note
 *   place, project, event, decision          two notes, or one that matters
 *   org, work, interest, concept             three notes
 *   whatever the person wrote themselves     enough: writing it is asking for it
 *   a taste (a favourite beer)               never
 *
 * A subject that already has an article, the person's own page, their Sylo's and the two reference articles are pages whatever their notes.
 * The numbers are the edge's (a test holds them to it); what counts as a taste is the note's `claim` where the writer states one, and no word of a note
 * stands in for it.
 */

import { readAsSaidTo } from "@sylo/mepedia/person-voice";
import { SYLO_SUBJECT } from "@sylo/mepedia/seed";
import { isContextOf, isEntityOf, READ_NOTES, touchesPerson } from "@sylo/mepedia/touch";
import { subjectKey } from "@sylo/protocol/client/keeping";

import { isGuide } from "../guides";
import type { Kind } from "../types";

import type { AboutNote } from "./derive";

/** How many notes a subject of each kind needs before it is a page. */
export const NOTES_FOR_PAGE: Readonly<Record<Kind, number>> = {
  person: 1,
  pet: 1,
  place: 2,
  project: 2,
  event: 2,
  decision: 2,
  org: 3,
  work: 3,
  interest: 3,
  concept: 3,
};

/** A single note at least this important (0 to 100; 50 when a note has none) is enough for a kind that needs two: where "A lot" starts, so a note shown as Some never makes a page. */
export const WEIGHTY = 65;

/** Whether a note only says what the person likes: the writer filed it as a preference (`claim`). Its words are never read for one. */
export function isTaste(note: Pick<AboutNote, "claim">): boolean {
  return note.claim === "preference";
}

/** A subject, as far as it is told what its notes make of it. */
export type Subject = { readonly name: string; readonly kind: Kind; readonly notes: readonly AboutNote[] };

/** The reference articles and your Sylo's page: made on purpose with every account, so never dropped. */
export function isOwnSubject(subject: Pick<Subject, "name" | "kind">): boolean {
  return subject.kind === "concept" && (subject.name === SYLO_SUBJECT.name || isGuide(subject));
}

/**
 * Whether the notes naming `subject` make a page that is already kept: the rule before a page needed the person's life to touch its subject, which
 * the edge's pass still retires by (`isPageKept`). A page that exists is never lost to the stricter rule for a new one (`makesPage`).
 */
export function hadPage(subject: Subject, person?: string): boolean {
  if (isOwnSubject(subject)) return true;
  const kinds = new Set<Kind>([subject.kind]);
  for (const note of subject.notes) for (const named of note.about ?? []) if (subjectKey(named.name) === subjectKey(subject.name)) kinds.add(named.kind);
  const needed = Math.min(...[...kinds].map((kind) => NOTES_FOR_PAGE[kind]));
  if (subject.notes.length < 1) return false;
  if (needed <= 1) return true;
  if (subject.notes.every(isTaste)) return false;
  return (
    subject.notes.length >= needed ||
    (needed === 2 && subject.notes.some((note) => (note.importance ?? 50) >= WEIGHTY)) ||
    readAsSaidTo(subject.notes, person).some((note) => note.by === "you" && !isContextOf(note, subject))
  );
}

/** Whether the notes naming `subject` make a new page (as the most lenient kind any of them files it under). `owned` is `ownedOrgs` of every note. */
export function makesPage(subject: Subject, owned: ReadonlySet<string> = new Set(), person?: string): boolean {
  if (isOwnSubject(subject)) return true;
  // what a note says of the person is read as said to them, whichever voice it is kept in (`person` is their name)
  const read = readAsSaidTo(subject.notes, person);
  if (subject.kind === "org" && isEntityOf(subject.name, owned, read)) return false;
  // the notes the person wrote, and among the first `READ_NOTES` of the rest those that tie the subject to the person: the note itself is asked, so
  // an answer is kept from one subject to the next
  const mine = [
    // what the person wrote is asking for a page, but not for one of an organisation a note names only as context (`isContextOf`)
    ...read.filter((note) => note.by === "you" && !isContextOf(note, subject)),
    ...read
      .filter((note) => note.by !== "you")
      .slice(0, READ_NOTES)
      .filter((note) => touchesPerson(note, subject, owned)),
  ];
  const kinds = new Set<Kind>([subject.kind]);
  for (const note of subject.notes) for (const named of note.about ?? []) if (subjectKey(named.name) === subjectKey(subject.name)) kinds.add(named.kind);
  const needed = Math.min(...[...kinds].map((kind) => NOTES_FOR_PAGE[kind]));
  if (mine.length < 1) return false;
  if (needed <= 1) return true;
  if (mine.every(isTaste)) return false;
  // a note that matters a lot: enough for a kind that needs two, and for the company the person runs or works at
  const weighty = mine.some((note) => (note.importance ?? 50) >= WEIGHTY && !isTaste(note));
  const theirOrg = owned.has(subjectKey(subject.name)) && kinds.has("org");
  return mine.length >= needed || (weighty && (needed === 2 || theirOrg)) || mine.some((note) => note.by === "you");
}
