/**
 * Who or what a receipt's note is about, as the receipt carries it: the subjects themselves, what a change of subjects alone did, and
 * where a subject's page is. Pure: the holder (./live) and the words (./words) work from these, and the tests read every case.
 *
 *   filingOf(was, now)              a change that only filed or refiled a note: the subjects it came to name, and the ones it was taken off
 *   isFilingOnly(was, now)          whether a change your Sylo made only filed or refiled the note: added, took off, or changed the main one
 *   pageStands(listed, note, name)  whether a note this device holds, other than `note`, names that subject: its page stands
 *   subjectHref(name, idOf)         the route of a subject's page: `/mepedia/<id>`, the id the pages source gives that subject
 *
 * A subject is told apart from another by its name as names are compared (the protocol's `subjectKey`: NFKC, no case, one space), as the
 * store and the pages tell them apart: "Ana" and "ana" are one subject and one page. A route carries the page's id alone, never a name
 * (../../mepedia/pages/derive).
 */
import { personNames } from "@sylo/mepedia/person-voice";
import { subjectKey } from "@sylo/protocol/client/keeping";
import type { NotedSubject } from "@/features/mepedia/noted/source";

/** A change of subjects alone: who or what the note came to be about (in its order), and what it was taken off. */
export type Filing = { added: readonly NotedSubject[]; taken: readonly NotedSubject[] };

const keysOf = (about: readonly NotedSubject[] | undefined): Set<string> => new Set((about ?? []).map((subject) => subjectKey(subject.name)));

/** Whether two lists of subjects are the same, in the same order (the first is the main one): spelling and kind as kept. */
export function sameSubjects(a: readonly NotedSubject[] | undefined, b: readonly NotedSubject[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((subject, i) => subject.name === right[i]?.name && subject.kind === right[i]?.kind);
}

/** What a change from `was` to `now` did to a note's subjects: the ones it names now and didn't, and the ones it named and doesn't. */
export function filingOf(was: readonly NotedSubject[] | undefined, now: readonly NotedSubject[] | undefined): Filing {
  const before = keysOf(was);
  const after = keysOf(now);
  return {
    added: (now ?? []).filter((subject) => !before.has(subjectKey(subject.name))),
    taken: (was ?? []).filter((subject) => !after.has(subjectKey(subject.name))),
  };
}

/** Words as a change carries them: the note's text, its topic, and who or what it is about. */
type Read = { text: string; topic?: string; about?: readonly NotedSubject[] };

/**
 * Whether a change your Sylo made filed or refiled the note and did nothing else: the same words and topic, and a subject added, one
 * taken off, or another made the main one (as names are compared). The others' order alone, or a subject's spelling or kind, is no
 * filing to say: its title would name a main subject the note already had. Such a change is a plain "Changed", with its Undo.
 */
export function isFilingOnly(was: Read, now: Read): boolean {
  if (was.text !== now.text || (was.topic ?? "") !== (now.topic ?? "") || sameSubjects(was.about, now.about)) return false;
  const { added, taken } = filingOf(was.about, now.about);
  const main = (about: readonly NotedSubject[] | undefined) => (about?.[0] === undefined ? undefined : subjectKey(about[0].name));
  return added.length > 0 || taken.length > 0 || main(was.about) !== main(now.about);
}

/** A note as this device holds it in its list: its id and who or what it is about. */
type Listed = { readonly note: number; readonly about?: readonly NotedSubject[] };

/**
 * Whether a subject's page stands, as far as this device can tell: a note it holds, other than `note` (the one a receipt is about),
 * names it. Nothing held that names it says nothing either way, and is taken as no page: a receipt never links to a page it can't show
 * is there.
 */
export function pageStands(listed: readonly Listed[], note: number, name: string): boolean {
  const key = subjectKey(name);
  return listed.some((each) => each.note !== note && (each.about ?? []).some((subject) => subjectKey(subject.name) === key));
}

/** Whether a subject is the person themselves (their name or its first word): a note about them is filed on their own page, never on a page of their name. */
export function isOwnName(name: string, person: string | null | undefined): boolean {
  const key = subjectKey(name);
  return personNames([person ?? undefined]).some((own) => subjectKey(own) === key);
}

/** The person's own page: where a chip with their name opens. */
export const YOU_HREF = "/mepedia/you";

/** The route of a subject's page: the id the pages source gives the subject's compared name (../../mepedia/noted/live-link `livePageId`). */
export function subjectHref(name: string, idOf: (key: string) => string, person?: string | null): `/mepedia/${string}` {
  return isOwnName(name, person) ? YOU_HREF : `/mepedia/${idOf(subjectKey(name))}`;
}

/**
 * Whether a subject's chip may open a page: the person's own name opens their page, any other subject only a page that is in the pages
 * list (`ids`, the ids of the pages derived now). A subject no page is made for (a place named once, say) is not tappable, so it never
 * lands on "This page isn't here anymore".
 */
export function subjectOpens(name: string, ids: ReadonlySet<string> | undefined, idOf: (key: string) => string, person?: string | null): boolean {
  if (isOwnName(name, person)) return true;
  return ids !== undefined && ids.has(idOf(subjectKey(name)));
}
