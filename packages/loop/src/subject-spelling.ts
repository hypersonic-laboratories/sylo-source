// One rule for "the same subject in another spelling", shared by every place that gives a fact a subject: the sweep's check (`extract.ts`), the night
// filing step (`page-refile.ts`) and the cards dreaming files (`apps/edge/src/dreaming-desk.ts`). A name the person says aloud or types fast ("Silo" for
// "Sylo") must never open a second subject beside the held one, whichever pass writes it.
import { type Note, type NoteSubject, subjectKey } from "./store.ts";

// The kinds a spelling is folded for: things a person says aloud or types fast. Two people or pets who are one letter apart ("Sara" and "Sana") are
// two, so a name of one of those kinds is never moved onto another.
export const SPELLED_KINDS: ReadonlySet<string> = new Set(["project", "org", "place", "event", "work", "decision", "interest", "concept"]);
export const MIN_SPELLED_LETTERS = 4;

/** How many letters and digits `text` holds. */
export function letters(text: string): number {
  return [...text].filter((char) => /[\p{L}\p{N}]/u.test(char)).length;
}

/** Whether `a` and `b` are one edit apart: one code point inserted, deleted or replaced, or two neighbours swapped. */
export function oneEdit(a: string, b: string): boolean {
  const x = [...a];
  const y = [...b];
  // a number is never a misspelling: "Sylo 3" and "Sylo 4", "Quoll 2" and "Quoll 3", "GPT-4" and "GPT-5" are different things
  if (Math.abs(x.length - y.length) > 1 || a === b || a.replace(/\P{N}/gu, "") !== b.replace(/\P{N}/gu, "")) {
    return false;
  }
  let at = 0;
  while (at < x.length && at < y.length && x[at] === y[at]) {
    at += 1;
  }
  const rest = (chars: readonly string[], from: number): string => chars.slice(from).join("");
  if (x.length === y.length) {
    return rest(x, at + 1) === rest(y, at + 1) || (x[at] === y[at + 1] && x[at + 1] === y[at] && rest(x, at + 2) === rest(y, at + 2));
  }
  return x.length > y.length ? rest(x, at + 1) === rest(y, at) : rest(x, at) === rest(y, at + 1);
}

/** How many times `key` (a subject key) is written as whole words in `lines`. */
export function typedCount(key: string, lines: readonly string[]): number {
  const width = key.split(" ").length;
  let count = 0;
  for (const line of lines) {
    const words = subjectKey(line)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word !== "");
    for (let at = 0; at + width <= words.length; at += 1) {
      count += words.slice(at, at + width).join(" ") === key ? 1 : 0;
    }
  }
  return count;
}

/** The person's own words behind the notes' facts (their quotes): how often each spelling of a name has been typed. */
export function typedQuotes(notes: readonly Pick<Note, "sources">[]): string[] {
  return notes.flatMap((note) => (note.sources ?? []).flatMap((source) => (source.quote === undefined ? [] : [source.quote])));
}

/** What says which spelling the person types most: the quotes the store holds, and the words they write now (a sweep's quote and conversation). */
export interface SpellingHistory {
  readonly typed: readonly string[];
  readonly lines: readonly string[];
}

/**
 * The held subject `subject` is another spelling of, or undefined. Only when no held subject is `subject`'s own (a person who holds both "Silo" and
 * "Sylo" holds them as different), when exactly one held subject of the same kind is one edit away (an insert, a delete, a substitution or a swap of
 * neighbours), when both names are at least four letters, and when the kind is one a spelling is folded for. The held subject is returned as held, in
 * its spelling and kind; the caller puts it through whatever check its own subjects go through.
 *
 * The spelling the person types most stands, not the one filed first: with a `history`, the held subject takes `subject` only when it has been typed more
 * often (counting the words written now); a tie keeps `subject`. A held subject no quote writes has no history to be outvoted by. Without a history the
 * held subject takes it, as for a caller with no quotes to count.
 */
export function heldSpelling(subject: NoteSubject, held: readonly NoteSubject[], history?: SpellingHistory): NoteSubject | undefined {
  const key = subjectKey(subject.name);
  if (!SPELLED_KINDS.has(subject.kind) || letters(key) < MIN_SPELLED_LETTERS || held.some((each) => subjectKey(each.name) === key)) {
    return undefined;
  }
  const near = held.filter(
    (each) => each.kind === subject.kind && letters(subjectKey(each.name)) >= MIN_SPELLED_LETTERS && oneEdit(key, subjectKey(each.name)),
  );
  // the same subject listed twice (once as the call was told of it, once as a fact of the call filed it) is one held name, not two
  const only = new Set(near.map((each) => subjectKey(each.name))).size === 1 ? near[0] : undefined;
  if (only !== undefined && history !== undefined) {
    const heldKey = subjectKey(only.name);
    const words = [...history.typed, ...history.lines];
    if (typedCount(heldKey, history.typed) > 0 && typedCount(key, words) >= typedCount(heldKey, words)) {
      return undefined;
    }
  }
  // the subject alone, whatever else the caller's records of it carry (a count of notes)
  return only === undefined ? undefined : { name: only.name, kind: only.kind };
}
