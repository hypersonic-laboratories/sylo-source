/**
 * What the person has marked on their sessions: a name of their own, put away (archived), deleted. Kept per session, on this device first and sealed in the
 * app's cache (./marksKept.ts), one slot, the newest 1000. Sending a mark to your Sylo and receiving the others' is not here: this is the one place the
 * screens read and write marks, so what carries them between devices sits beneath this API and nothing above it changes.
 *
 * A put-away session leaves the list and waits in the list's Archived fold, where it can be brought back; Sylo RS gives a few seconds to take it back
 * and Remote does the same (./ArchiveUndo.tsx). A deleted session is never shown again. Neither tells the program anything. A session that waits on the
 * person is never put away (`partition`).
 */
import { t } from "@lingui/core/macro";
import { create } from "zustand";

import { partitionArchived, type Session } from "./model";

/** The cache slot the marks lie in. */
export const MARKS_SLOT = "code-marks";
/** The slot Remote's put-away sessions lay in before names and deletes existed: read once into the marks, then dropped (./marksKept.ts). */
export const ARCHIVE_SLOT = "remote-archive";
const VERSION = 1;
/** The most kept, newest change first. */
export const KEEP_MARKS = 1000;
/** The longest a name of the person's own is (as a side chat's). */
export const NAME_MAX = 80;

export interface Mark {
  /** The person's own name for the session. */
  readonly name?: string;
  /** When it was put away (ms). */
  readonly archived?: number;
  /** When it was deleted (ms). */
  readonly deleted?: number;
  /** When the mark last changed (ms): what the bound keeps the newest by. */
  readonly at: number;
}

export interface KeptMarks {
  readonly v: 1;
  readonly marks: Readonly<Record<string, Mark>>;
}

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function isMark(value: unknown): value is Mark {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const mark = value as { name?: unknown; archived?: unknown; deleted?: unknown; at?: unknown };
  return (
    isTime(mark.at) &&
    (mark.name === undefined || typeof mark.name === "string") &&
    (mark.archived === undefined || isTime(mark.archived)) &&
    (mark.deleted === undefined || isTime(mark.deleted))
  );
}

export function isKeptMarks(value: unknown): value is KeptMarks {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const kept = value as { v?: unknown; marks?: unknown };
  if (kept.v !== VERSION || typeof kept.marks !== "object" || kept.marks === null || Array.isArray(kept.marks)) return false;
  return Object.values(kept.marks).every(isMark);
}

/** The old archive's shape: a session's key to when it was put away. */
export interface KeptArchive {
  readonly v: 1;
  readonly at: Readonly<Record<string, number>>;
}

export function isKeptArchive(value: unknown): value is KeptArchive {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const kept = value as { v?: unknown; at?: unknown };
  if (kept.v !== VERSION || typeof kept.at !== "object" || kept.at === null || Array.isArray(kept.at)) return false;
  return Object.values(kept.at).every(isTime);
}

/** The newest `KEEP_MARKS` changes. */
export function bounded(marks: Readonly<Record<string, Mark>>): Record<string, Mark> {
  const entries = Object.entries(marks);
  if (entries.length <= KEEP_MARKS) return { ...marks };
  return Object.fromEntries(entries.sort(([, a], [, b]) => b.at - a.at).slice(0, KEEP_MARKS));
}

/** What an old archive's keys become: put away, as they were. A mark already made since (a name, a delete) stays as it is. */
export function fromArchive(old: KeptArchive, marks: Readonly<Record<string, Mark>>): Record<string, Mark> {
  const out: Record<string, Mark> = { ...marks };
  for (const [key, when] of Object.entries(old.at)) {
    if (key === "") continue;
    const was = out[key];
    out[key] = was === undefined ? { archived: when, at: when } : was.archived === undefined && was.deleted === undefined ? { ...was, archived: when } : was;
  }
  return bounded(out);
}

/** A name the person typed, as it is kept: one line, no longer than `NAME_MAX`; blank is none. */
export function cleanName(typed: string): string | undefined {
  // one line: white space becomes one space, and a bidirectional override or isolate (which would turn the words around the name) goes
  const words = typed
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NAME_MAX)
    .trim();
  return words === "" ? undefined : words;
}

/** The session's name: the person's own when they gave one, else the computer's title. */
export function nameOf(session: Pick<Session, "key" | "title">, marks: Readonly<Record<string, Mark>> = useMarks.getState().marks): string {
  return marks[session.key]?.name ?? session.title;
}

/** The sessions as the list shows them: what is put away apart, what is deleted gone, a session that waits on the person kept in the list. */
export function partition(
  sessions: readonly Session[],
  marks: Readonly<Record<string, Mark>> = useMarks.getState().marks,
): { readonly listed: Session[]; readonly archived: Session[] } {
  const away: Record<string, number> = {};
  for (const [key, mark] of Object.entries(marks)) if (mark.archived !== undefined) away[key] = mark.archived;
  return partitionArchived(
    sessions.filter((s) => marks[s.key]?.deleted === undefined),
    away,
  );
}

/** A title short enough for the Undo's words to stay on two lines in the phone sidebar's width. */
export function archivedWords(title: string): string {
  const words = title.replace(/\s+/g, " ").trim();
  const short = words.length > 24 ? `${words.slice(0, 23).trimEnd()}…` : words;
  return short === "" ? t`Archived a session` : t`Archived “${short}”`;
}

interface MarksState {
  /** A session's key to what the person marked on it. */
  readonly marks: Readonly<Record<string, Mark>>;
  /** The Archived fold is open. */
  readonly showing: boolean;
  /** The session put away last, for as long as Undo is on offer (./ArchiveUndo.tsx draws it). */
  readonly last: { readonly id: number; readonly key: string; readonly words: string } | undefined;
  /** Gives a session a name of its own; `undefined` (or blank) takes it back to the computer's title. */
  rename: (key: string, name: string | undefined) => void;
  /** Puts a session away and offers to take it back for a few seconds. */
  archive: (session: Pick<Session, "key" | "title">) => void;
  unarchive: (key: string) => void;
  /** Deletes a session: it is never shown again, and there is no way back. */
  remove: (key: string) => void;
  /** Takes back what was put away last. */
  undo: () => void;
  /** The offer has run out: the session stays away. */
  settle: () => void;
  setShowing: (showing: boolean) => void;
  clear: () => void;
}

let offers = 0;

/** Tells that the person changed `key`'s mark on this device, with it before and after (`undefined`: none). Not told of a change that came from elsewhere (`applyMarks`) or a wipe (`clear`). */
export type MarkChanged = (key: string, before: Mark | undefined, after: Mark | undefined) => void;
const listening = new Set<MarkChanged>();

/** Listens to the person's own changes to marks: what carries them to their Sylo (./marksSync.ts) hears them here and nothing above this API does. */
export function onMarkChanged(listener: MarkChanged): () => void {
  listening.add(listener);
  return () => listening.delete(listener);
}

function told(key: string, before: Mark | undefined): void {
  const after = useMarks.getState().marks[key];
  if (after === before) return;
  for (const listener of [...listening]) listener(key, before, after);
}

/** Marks that came from the person's Sylo, in place of what is kept for the sessions they name; a mark with nothing in it takes the session's mark away. Not told to `onMarkChanged`. */
export function applyMarks(incoming: Readonly<Record<string, Mark | undefined>>): void {
  useMarks.setState((s) => {
    const next: Record<string, Mark> = { ...s.marks };
    for (const [key, mark] of Object.entries(incoming)) {
      if (key === "") continue;
      if (mark === undefined) delete next[key];
      else next[key] = mark;
    }
    return { marks: bounded(next) };
  });
}

/** `key`'s mark changed by `change`, stamped now; a mark left with nothing in it is gone. */
function marked(
  marks: Readonly<Record<string, Mark>>,
  key: string,
  change: (was: Mark | undefined) => Omit<Mark, "at">,
  now: number,
): Readonly<Record<string, Mark>> {
  const next = change(marks[key]);
  const { [key]: _was, ...rest } = marks;
  if (next.name === undefined && next.archived === undefined && next.deleted === undefined) return rest;
  return bounded({ ...rest, [key]: { ...next, at: now } });
}

/** A mark's parts without `name`, `archived` or `deleted` when they are none (exactOptionalPropertyTypes: a key holding undefined is not absent). */
function parts(was: Mark | undefined, set: { name?: string | undefined; archived?: number | undefined; deleted?: number | undefined }): Omit<Mark, "at"> {
  const merged = { name: was?.name, archived: was?.archived, deleted: was?.deleted, ...set };
  return {
    ...(merged.name === undefined ? {} : { name: merged.name }),
    ...(merged.archived === undefined ? {} : { archived: merged.archived }),
    ...(merged.deleted === undefined ? {} : { deleted: merged.deleted }),
  };
}

export const useMarks = create<MarksState>((set, get) => ({
  marks: {},
  showing: false,
  last: undefined,
  rename: (key, name) => {
    if (key === "") return;
    const clean = name === undefined ? undefined : cleanName(name);
    const before = get().marks[key];
    if ((before?.name ?? undefined) === clean) return;
    set((s) => ({ marks: marked(s.marks, key, (was) => parts(was, { name: clean }), Date.now()) }));
    told(key, before);
  },
  archive: (session) => {
    if (session.key === "") return;
    const now = Date.now();
    const before = get().marks[session.key];
    set((s) => ({
      marks: marked(s.marks, session.key, (was) => parts(was, { archived: now }), now),
      last: { id: ++offers, key: session.key, words: archivedWords(nameOf(session, s.marks)) },
    }));
    told(session.key, before);
  },
  unarchive: (key) => {
    const before = get().marks[key];
    if (before?.archived === undefined) return;
    set((s) => ({ marks: marked(s.marks, key, (was) => parts(was, { archived: undefined }), Date.now()) }));
    told(key, before);
  },
  remove: (key) => {
    if (key === "") return;
    const before = get().marks[key];
    set((s) => ({ marks: marked(s.marks, key, (was) => parts(was, { deleted: Date.now() }), Date.now()), last: s.last?.key === key ? undefined : s.last }));
    told(key, before);
  },
  undo: () => {
    const last = get().last;
    if (last) get().unarchive(last.key);
    set({ last: undefined });
  },
  settle: () => set({ last: undefined }),
  setShowing: (showing) => set({ showing }),
  clear: () => set({ marks: {}, showing: false, last: undefined }),
}));

/**
 * The person's own name for a session, from a screen: the one way a rename is made, so how it reaches the computer can change under it and no screen with it. The mark is
 * kept here and sent to their Sylo (./marksSync.ts), which hands the name to a computer that keeps names (`code_session_name`); `undefined` or blank takes it away.
 */
export function setName(key: string, name: string | undefined): void {
  useMarks.getState().rename(key, name);
}

/**
 * The sessions whose name of the person's own is now the computer's title too: the computer took the name, so the mark's name goes and the computer's name is the one
 * shown from then on (a rename at the computer then shows here). `sessions` are only those a list the computer answered names (not a kept list, not a computer away).
 */
export function namesTaken(marks: Readonly<Record<string, Mark>>, sessions: readonly Pick<Session, "key" | "title">[]): string[] {
  return sessions.filter((s) => s.key !== "" && marks[s.key]?.name !== undefined && marks[s.key]?.name === cleanName(s.title)).map((s) => s.key);
}

/** Takes the mark's name away from each session of `sessions` whose computer now lists it by that name (`namesTaken`). */
export function settleNames(sessions: readonly Pick<Session, "key" | "title">[]): void {
  for (const key of namesTaken(useMarks.getState().marks, sessions)) setName(key, undefined);
}

/** Forgets every mark: Remote turned off. */
export function clearMarks(): void {
  useMarks.getState().clear();
}

/** The name the person typed, kept: one equal to the computer's own title (or blank) goes back to that title rather than being stored as theirs. */
export function renameSession(session: Pick<Session, "key" | "title">, typed: string): void {
  const clean = cleanName(typed);
  setName(session.key, clean === undefined || clean === "" || clean === session.title ? undefined : typed);
}
