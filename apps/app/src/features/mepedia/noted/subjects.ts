/**
 * Who or what a note is about, as the list shows and filters it, and as an import files it: plain functions, so every rule can be read
 * here and checked without a screen (client protocol, rules 179 to 185).
 *
 *   subjectsInUse(lines)                       // the subjects the listed notes name, most named first: what the list filters by
 *   aboutProblem(about)                        // why a note's subjects can't be sent, by the frame's own schema and the store's rule
 *
 * WHAT THE CHECKS ARE. A subject is a name and one of the ten kinds. The name is held to a topic's rule (one line, no space at either end,
 * at most 48 characters, well formed): the protocol's `noteTopicProblem`, and for the whole list the frame's own schema
 * (`listedNoteSchema.shape.about`), so nothing is sent that a frame refuses. What the server answers with its own codes is checked here
 * too, by the protocol's own comparison (`subjectKey`): a name that is nothing once compared (`about_name_empty`), one that names the
 * person (`about_you`), and the same subject twice (`about_twice`). The server still checks each, and its answer is what the list shows.
 */
import { listedNoteSchema, MAX_NOTE_SUBJECTS, MAX_SUBJECT_NAME, type NoteSubjectKind } from "@sylo/protocol/client/frames";
import { subjectKey } from "@sylo/protocol/client/keeping";
import { noteTopicProblem } from "@sylo/protocol/client/notes";

import type { NotedLine, NotedSubject } from "./source";

/** The most subjects a note names: the protocol's. */
const MAX_SUBJECTS = MAX_NOTE_SUBJECTS;

/** The names no subject has (rule 179): the person, whom every note is about already. Compared as `subjectKey` writes a name. */
const THE_PERSON: readonly string[] = ["you", "me"];

/** Why a subject can't be on a note as written, or why a note's subjects can't be sent. */
export type SubjectProblem = "about_too_many" | "about_name_too_long" | "about_name_malformed" | "about_name_empty" | "about_you" | "about_twice";

/**
 * Why `name` can't be a subject's name, if it can't, before it is compared with any other: in the store's own order (nothing once
 * compared, too long, not one line of text, the person), then the frame's refusal of white space at either end, which the store trims.
 */
export function nameProblem(name: string): Exclude<SubjectProblem, "about_too_many" | "about_twice"> | undefined {
  const trimmed = name.trim();
  const key = subjectKey(trimmed);
  if (key === "") return "about_name_empty";
  if ([...trimmed].length > MAX_SUBJECT_NAME) return "about_name_too_long";
  if (noteTopicProblem(trimmed) !== undefined) return "about_name_malformed";
  if (THE_PERSON.includes(key)) return "about_you";
  return trimmed === name ? undefined : "about_name_malformed";
}

/**
 * Why `about` can't be sent as a note's subjects, if it can't: at most three; each a name a subject may have; none the same subject as an
 * earlier one; and the whole list as the frame's own schema takes it. Empty is fine: it takes a note's subjects away.
 */
export function aboutProblem(about: readonly NotedSubject[]): SubjectProblem | undefined {
  if (about.length > MAX_SUBJECTS) return "about_too_many";
  const keys = new Set<string>();
  for (const subject of about) {
    const problem = nameProblem(subject.name);
    if (problem !== undefined) return problem;
    const key = subjectKey(subject.name);
    if (keys.has(key)) return "about_twice";
    keys.add(key);
  }
  // the frame's own word on it, whatever the checks above missed (a kind that isn't one of the ten, a member too many)
  if (about.length > 0 && !listedNoteSchema.shape.about.safeParse(about.map(({ name, kind }) => ({ name, kind }))).success) return "about_name_malformed";
  return undefined;
}

/**
 * A note's subjects read from anything (an exported file), as the protocol takes them, or undefined: a list of one to three, each a name
 * and one of the ten kinds, passing every check above. Nothing of a value that fails is kept: a file is not the person's word on it.
 */
export function readSubjects(value: unknown): NotedSubject[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const parsed = listedNoteSchema.shape.about.safeParse(value);
  if (!parsed.success || parsed.data === undefined) return undefined;
  const about = parsed.data.map(({ name, kind }) => ({ name, kind }));
  return aboutProblem(about) === undefined ? about : undefined;
}

/** Whether two lists name the same subjects in the same order, each spelled and of the kind the same. */
export function sameAbout(a: readonly NotedSubject[] | undefined, b: readonly NotedSubject[] | undefined): boolean {
  const one = a ?? [];
  const other = b ?? [];
  return one.length === other.length && one.every((subject, i) => subject.name === other[i]?.name && subject.kind === other[i]?.kind);
}

/** A subject the listed notes name: its spelling and kind as kept, and how many of the notes listed name it. */
export type InUse = { readonly key: string; readonly name: string; readonly kind: NoteSubjectKind; readonly count: number };

/**
 * The subjects the notes listed name, most named first, then by name: what the list filters by. Only the notes loaded so far are read,
 * so a subject named only by older notes isn't among them. Where two notes spell one subject differently (an older store's, before one
 * spelling was kept), the oldest listed note's spelling and kind are the ones shown: the store keeps the lowest-numbered note's
 * (packages/loop), and the list goes newest first.
 */
export function subjectsInUse(lines: readonly NotedLine[]): InUse[] {
  const found = new Map<string, { name: string; kind: NoteSubjectKind; count: number }>();
  for (const line of lines) {
    for (const subject of line.about ?? []) {
      const key = subjectKey(subject.name);
      const known = found.get(key);
      if (known === undefined) found.set(key, { name: subject.name, kind: subject.kind, count: 1 });
      else Object.assign(known, { name: subject.name, kind: subject.kind, count: known.count + 1 });
    }
  }
  return [...found.entries()]
    .map(([key, each]) => ({ key, ...each }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
