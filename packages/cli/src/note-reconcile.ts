import type { Note, NoteStore, NoteSubject } from "./context.ts";
import { type SlotNote, sameSlot, slotNoteOf, slotOf, slotQuery } from "./profile-slots.ts";

/** How many candidates the subject path reads from the words search, and how many the meaning path asks for. */
const SEARCHED = 20;
const NEAR = 5;
/** The most of the old note's words the result quotes: enough to know it, never the whole note. */
const EXCERPT = 70;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WORD = /[\p{L}\p{N}]+/gu;

function key(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

/** The words of four letters or more a text holds, folded: what two notes about one thing share besides who they are about. */
function contentWords(text: string, leaveOut: ReadonlySet<string>): Set<string> {
  const words = new Set<string>();
  for (const match of text.normalize("NFKC").toLowerCase().matchAll(WORD)) {
    if (Array.from(match[0]).length >= 4 && !leaveOut.has(match[0])) {
      words.add(match[0]);
    }
  }
  return words;
}

function subjectWords(about: readonly NoteSubject[]): Set<string> {
  return new Set(about.flatMap((subject) => key(subject.name).split(" ")));
}

/**
 * Whether `old` is a live note about the same thing as the new words, by structure alone: it names one of the same subjects, sits under the same topic (or both under
 * none) and shares a content word that is no subject's name. Read by code over what the note holds, never by a list of words that say a fact changed.
 */
function sameKey(old: Note, about: readonly NoteSubject[], topic: string | undefined, text: string): boolean {
  const names = new Set(about.map((subject) => key(subject.name)));
  if (names.size === 0 || !(old.about ?? []).some((subject) => names.has(key(subject.name)))) {
    return false;
  }
  if ((old.topic === undefined ? undefined : key(old.topic)) !== (topic === undefined ? undefined : key(topic))) {
    return false;
  }
  const leaveOut = subjectWords([...about, ...(old.about ?? [])]);
  const theirs = contentWords(old.text, leaveOut);
  return [...contentWords(text, leaveOut)].some((word) => theirs.has(word));
}

/**
 * Whether `old` is a live note with no subject that says most of what the new words say, apart from the value: a note about the person's own locker or seat names nobody,
 * so only its words can tie the two (two shared content words, and half of the shorter note's or an id such as a locker's).
 */
function sameWords(old: Note, text: string): boolean {
  if ((old.about ?? []).length > 0) {
    return false;
  }
  const ours = contentWords(text, new Set());
  const theirs = contentWords(old.text, new Set());
  const shared = [...ours].filter((word) => theirs.has(word));
  return shared.length >= 2 && (shared.length * 2 >= Math.min(ours.size, theirs.size) || shared.some((word) => /\p{N}/u.test(word)));
}

/** A note's words folded as `sylo note add` compares them: the same words are the store's to refuse, never a change. */
function foldedText(text: string): string {
  return Array.from(text.normalize("NFKC").toLowerCase().matchAll(WORD), (match) => match[0]).join(" ");
}

/**
 * The live note a new fact most likely replaces, if one holds a different value of it: one on the same subject and topic that shares a content word (with no subject, one with mostly the same words), or else the
 * newest within the restated-fact cosine band in meaning. Never a note the person may not be shown, an archived one or one that says the same words. A search that fails
 * names none: the note is kept as it always was.
 */
export async function replacedLooking(
  input: {
    readonly text: string;
    readonly about: readonly NoteSubject[];
    readonly topic: string | undefined;
    readonly notes: NoteStore;
    readonly near: ((text: string, limit: number, signal: AbortSignal) => Promise<readonly Note[]>) | undefined;
    readonly readable: (found: readonly Note[]) => readonly Note[];
  },
  signal: AbortSignal,
): Promise<Note | undefined> {
  const mine = foldedText(input.text);
  const usable = (found: readonly Note[]): Note[] => input.readable(found).filter((note) => note.faded !== true && foldedText(note.text) !== mine);
  const newest = (found: readonly Note[]): Note | undefined => [...found].sort((a, b) => b.at - a.at || b.id - a.id)[0];
  try {
    if (input.about.length > 0) {
      const found = usable(await input.notes.search(input.text, SEARCHED)).filter((note) => sameKey(note, input.about, input.topic, input.text));
      const keyed = newest(found);
      if (keyed !== undefined) {
        return keyed;
      }
    }
    if (input.about.length === 0) {
      const worded = newest(usable(await input.notes.search(input.text, SEARCHED)).filter((note) => sameWords(note, input.text)));
      if (worded !== undefined) {
        return worded;
      }
    }
    return input.near === undefined ? undefined : newest(usable(await input.near(input.text, NEAR, signal)));
  } catch {
    return undefined;
  }
}

/** What a note being kept says about when it holds, for `supersededBy`. */
export interface Keeping {
  readonly text: string;
  readonly about: readonly NoteSubject[];
  readonly horizon?: "short" | undefined;
  readonly until?: string | undefined;
  /** The open attribute the note carries, when one was given (`sameSlot` compares by it); the kind of claim, when typed. */
  readonly key?: string | undefined;
  readonly claim?: SlotNote["claim"];
}

/**
 * The live note a new one replaces by what they say, not by who they are about (`supersedesInCode`): the notes in the same slot and scope (`sameSlot`), whoever
 * wrote them. `one` when exactly one, which the add replaces in the same step; `many` when several, with the newest, which the add refuses for the model to choose; none otherwise.
 * A search that fails names none.
 */
export async function supersededBy(input: {
  readonly keeping: Keeping;
  readonly notes: NoteStore;
  readonly readable: (found: readonly Note[]) => readonly Note[];
}): Promise<{ readonly kind: "one"; readonly old: Note } | { readonly kind: "many"; readonly old: Note } | undefined> {
  const { keeping } = input;
  const mine = foldedText(keeping.text);
  const next: SlotNote = {
    text: keeping.text,
    horizon: keeping.horizon,
    until: keeping.until,
    key: keeping.key,
    claim: keeping.claim,
    about: keeping.about.map((subject) => subject.name),
  };
  const slot = slotOf(keeping.text);
  try {
    const found = new Map<number, Note>();
    for (const query of [
      keeping.text,
      ...(slot === undefined ? [] : [slotQuery(slot.slot)]),
      ...(keeping.key === undefined ? [] : [keeping.key.replaceAll("_", " ")]),
    ]) {
      for (const note of input.readable(await input.notes.search(query, SEARCHED))) {
        found.set(note.id, note);
      }
    }
    const same = [...found.values()].filter((note) => note.faded !== true && foldedText(note.text) !== mine && sameSlot(slotNoteOf(note), next));
    const [only] = same;
    if (same.length === 0 || only === undefined) {
      return undefined;
    }
    return same.length === 1 ? { kind: "one", old: only } : { kind: "many", old: [...same].sort((a, b) => b.at - a.at || b.id - a.id)[0] ?? only };
  } catch {
    return undefined;
  }
}

/** The old note as the result names it: its number, the start of its words and the day it was kept. */
export function replacedLine(old: Note): string {
  const [, month, day] = (old.day ?? new Date(old.at).toISOString().slice(0, 10)).split("-");
  const flat = old.text.replace(/\s+/gu, " ").trim();
  const words = Array.from(flat);
  const excerpt = words.length > EXCERPT ? `${words.slice(0, EXCERPT - 1).join("")}…` : flat;
  return `#${old.id} (${JSON.stringify(excerpt)}, ${Number(day)} ${MONTHS[Number(month) - 1] ?? ""})`;
}
