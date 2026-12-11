// The person's notes as a client holds them (docs/specs/client-protocol/v1.md, rules 137 to 153): the pages it listed, each change your Sylo
// sent applied in order, and the marker of the store their ids belong to. The session feeds it frames; a screen reads what it holds.
import {
  ID_PATTERN,
  keptNoteOf,
  type ListedNote,
  MAX_IMPORT_LINES,
  MAX_IMPORT_TOTAL,
  MAX_NOTE_TEXT,
  MAX_NOTE_TOPIC,
  MAX_PAGE_TEXT,
  MAX_TASK_BATCH,
  type NoteFrame,
  type NoteOrSourceOpFrame,
  type NotesFrame,
} from "./frames.ts";

/**
 * Where a client's list of notes stands. `idle`: no screen asked for it. `offline`: no connection is open. `unavailable`: the connection's
 * Sylo takes no notes, an older one's (rule 152). `locked`: your Sylo holds no keys, and the list comes once a device brings them (rule 149).
 * `busy`: your Sylo refused the list for now (rule 150). `loading`: the first page is on its way and nothing is held. `stale`: the notes held
 * may lack a change, and a fresh page is on its way (rule 139). `ready`: the notes held are current, as far as they are paged in.
 */
export type NotesStatus = "idle" | "offline" | "unavailable" | "locked" | "busy" | "loading" | "stale" | "ready";

/** An op a device sent that your Sylo hasn't answered: kept, and sent again on each new connection, until it does (rule 148). */
export interface PendingNoteOp {
  /** The op as it was sent, with the words it carries: a screen shows them while it waits. */
  readonly frame: NoteOrSourceOpFrame;
  /** `keys`: your Sylo answered that it holds no keys, and the op goes again once a device brings them (rule 149). */
  readonly waiting: "result" | "keys";
}

/** How long a note removed by its id can be put back, from its removal (rule 144): no client offers a way back, or keeps the words, longer. */
export const NOTE_PUT_BACK_MS = 10 * 60_000;

/** What a screen of the person's notes renders: read again after each `notes` event. */
export interface NotesView {
  readonly status: NotesStatus;
  /**
   * The marker of the store these notes and their ids belong to (rule 138): opaque, undefined until your Sylo names one. Whoever keeps a
   * note or its id from this view keeps this with it, and hands it back with the op that names the note.
   */
  readonly store: string | undefined;
  /** Newest first, as far as they are paged in. */
  readonly notes: readonly ListedNote[];
  /** Whether older notes are left to page in. */
  readonly more: boolean;
  /** The next page is on its way. */
  readonly loadingMore: boolean;
  /** How many notes your Sylo keeps, as it last said; undefined until it has. */
  readonly count: number | undefined;
  /** The ops sent and not yet answered, by `opId`, in the order they were made. */
  readonly ops: ReadonlyMap<string, PendingNoteOp>;
}

/** What a `notes` frame says was removed for good: the notes of an import, the notes up to an id (rule 145), or what rests on a source (rule 367). */
export type NotesRemoval = NonNullable<NotesFrame["removed"]>;
/** The first two of those, which a screen of notes tells the person of. */
export type RemovedNotes = Exclude<NotesRemoval, { readonly source: string }>;
/** The third: a source forgotten, and with it the facts that cited it alone. */
export type ForgottenSource = Extract<NotesRemoval, { readonly source: string }>;

/** The notes a client holds, under the marker of their store: the pages it listed and the changes it read since, newest first. */
export class HeldNotes {
  /** The marker of the store the notes and their ids are held under (rule 138); undefined until your Sylo says one. */
  store: string | undefined;
  /** The `changed` of the `notes` read last: what the notes held are current with (rule 139). */
  changed: number | undefined;
  count: number | undefined;
  /** Whether a first page was taken under `store`: until then nothing is held, and a change has nowhere to go. */
  listed: boolean = false;
  more: boolean = false;
  #notes: ListedNote[] = [];

  get notes(): readonly ListedNote[] {
    return this.#notes;
  }

  /** The lowest id held: what the next page is asked below. */
  get lowest(): number | undefined {
    return this.#notes.at(-1)?.note;
  }

  /** Drops every note held, to hold notes under `store` from now on: another store's ids name other notes (rule 138). */
  drop(store: string | undefined): void {
    this.clear();
    this.store = store;
    this.changed = undefined;
    this.count = undefined;
  }

  /** Lets go of the notes held, as when no screen shows them any more: the next list starts from the newest. */
  clear(): void {
    this.listed = false;
    this.more = false;
    this.#notes = [];
  }

  /** The newest page, in place of all that was held. */
  takeFirst(notes: readonly ListedNote[], more: boolean): void {
    this.#notes = [...notes];
    this.listed = true;
    this.more = more;
  }

  /** The page below `before`, when that is still the lowest id held; false, taking nothing, when the notes held moved on meanwhile. */
  takeNext(notes: readonly ListedNote[], more: boolean, before: number): boolean {
    if (!this.listed || this.lowest !== before) {
      return false;
    }
    this.#notes.push(...notes.filter((note) => note.note < before));
    this.more = more;
    return true;
  }

  /**
   * Lets go of every quote held in a citation (rule 369), as when a side thread was erased: whose words they are is not known here, and the
   * list that follows brings back the quotes that still stand; or, given `of`, of the citations of that source alone, as when a source was deleted
   * (rule 463). Whether any was held.
   */
  dropQuotes(of?: string): boolean {
    let dropped = false;
    this.#notes = this.#notes.map((note) => {
      if (note.sources?.every((ref) => ref.quote === undefined || (of !== undefined && ref.source !== of)) !== false) {
        return note;
      }
      dropped = true;
      return { ...note, sources: note.sources?.map((ref) => (of === undefined || ref.source === of ? { source: ref.source } : ref)) };
    });
    return dropped;
  }

  /** Applies a `note` frame to the notes held (rule 141); whether anything held changed. */
  apply(frame: NoteFrame): boolean {
    if (!this.listed) {
      return false;
    }
    const at = this.#notes.findIndex((each) => each.note === frame.note);
    const held = this.#notes[at];
    const kept = keptNoteOf(frame);
    if (kept === undefined) {
      if (held !== undefined) {
        this.#notes.splice(at, 1);
      }
      return held !== undefined;
    }
    if (held !== undefined) {
      // An older version is one this client has read past already.
      if (kept.version < held.version) {
        return false;
      }
      this.#notes[at] = kept;
      return true;
    }
    const lowest = this.lowest;
    // Below the last page while notes are left to list: it comes with its page.
    if (this.more && lowest !== undefined && kept.note < lowest) {
      return false;
    }
    const after = this.#notes.findIndex((each) => each.note < kept.note);
    this.#notes.splice(after < 0 ? this.#notes.length : after, 0, kept);
    return true;
  }

  /**
   * Drops what a removal for good took (rules 145 and 367); whether anything held went or changed. A source's takes the notes that cite it
   * alone, and cuts its citation from the others, which are one version more as the server has them: no frame tells each of them.
   */
  remove(removed: NotesRemoval): boolean {
    const before = this.#notes;
    if ("source" in removed) {
      const cut = removed.source;
      this.#notes = before.flatMap((note) => {
        const rest = note.sources?.filter((ref) => ref.source !== cut);
        if (rest === undefined || rest.length === note.sources?.length) {
          return [note];
        }
        return rest.length === 0 ? [] : [{ ...note, sources: rest, version: note.version + 1 }];
      });
      return this.#notes.some((note, at) => note !== before[at]) || this.#notes.length !== before.length;
    }
    this.#notes = before.filter((note) => ("batch" in removed ? note.batch !== removed.batch : note.note > removed.through));
    return this.#notes.length !== before.length;
  }
}

/** Whether an op names a note, and so belongs to the store its `store` marks: one kept across a new store is dropped, never sent (rule 138). */
export function namesNote(frame: NoteOrSourceOpFrame): frame is Exclude<NoteOrSourceOpFrame, { type: "note_add" | "notes_import" | "source_import" }> {
  return frame.type !== "note_add" && frame.type !== "notes_import" && frame.type !== "source_import";
}

/** Why a text can't be a note's words, if it can't (rule 144): 1 to 2000 code points, and not white space alone. */
export function noteTextProblem(text: string): "empty" | "too_long" | "malformed" | undefined {
  if (text.trim() === "") {
    return "empty";
  }
  if (!text.isWellFormed()) {
    return "malformed";
  }
  return [...text].length > MAX_NOTE_TEXT ? "too_long" : undefined;
}

/** An import that is a task (rule 297): how many lines it brings in, in all its ops. */
export interface ImportTask {
  readonly total: number;
}

/** Why an import can't be a task, if it can't (rule 297): a whole number of lines from those it holds to the most a store keeps, and a batch id that makes a run id. */
export function importTaskProblem(batch: string, lines: readonly string[], task: ImportTask | undefined): "malformed" | undefined {
  if (task === undefined) {
    return undefined;
  }
  const fits = Number.isInteger(task.total) && task.total >= lines.length && task.total <= MAX_IMPORT_TOTAL && batch.length <= MAX_TASK_BATCH;
  return fits ? undefined : "malformed";
}

/**
 * Why a text can't be a note's topic, if it can't (the `note_add` frame's rule): one line of at most 48 code points, with no line break of
 * any kind, no other control character and no space at either end.
 */
export function noteTopicProblem(topic: string): "empty" | "too_long" | "malformed" | undefined {
  if (topic === "") {
    return "empty";
  }
  if (!topic.isWellFormed() || /[\p{Cc}\u2028\u2029]/u.test(topic) || topic.trim() !== topic) {
    return "malformed";
  }
  return [...topic].length > MAX_NOTE_TOPIC ? "too_long" : undefined;
}

/** Whether `id` is an id of the client protocol's Terms: what an `opId`, a batch or a store marker is. */
export function isNoteId(id: string): boolean {
  return ID_PATTERN.test(id);
}

/**
 * An import's lines in the chunks `notes_import` takes (rule 146): at most 50 lines and 16000 code points each, in the lines' order. Each
 * chunk goes as an op of its own, under one batch. A line longer than a note's words makes a chunk your Sylo would refuse: check each first.
 */
export function importChunks(lines: readonly string[]): string[][] {
  const chunks: string[][] = [];
  let chunk: string[] = [];
  let length = 0;
  for (const line of lines) {
    const points = [...line].length;
    if (chunk.length > 0 && (chunk.length === MAX_IMPORT_LINES || length + points > MAX_PAGE_TEXT)) {
      chunks.push(chunk);
      chunk = [];
      length = 0;
    }
    chunk.push(line);
    length += points;
  }
  if (chunk.length > 0) {
    chunks.push(chunk);
  }
  return chunks;
}
