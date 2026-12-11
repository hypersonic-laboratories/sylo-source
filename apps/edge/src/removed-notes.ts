// The turns a note the person removed was said in, so that removing a note takes the fact out of every read of their history and not only out of their
// notes. Before this, `sylo note remove` (or a removal in the app) took the note's words out of the store, while the chat messages it came from stayed
// searchable: in a new chat `sylo note search` found "remember I'm thinking of proposing to Ines in December" and your Sylo said it back (a staging bench,
// three trials of three).
//
// What is kept: for each note removed on the person's word, its id, when, and the turns it was said in, each by the seq of the person's message that began it
// and the thread it is in: the message the turn that kept it answered (`Note.seq`), the messages its sources point at (`Source.anchor`), and, for a removal in
// the person's own turn, that turn, whose reply may say the fact back ("Done, the note about Ines is out"). Numbers and thread ids only, never a word, in one
// sealed record of the store's checkpoints (`REMOVED_NOTES_KEY`), so no backend copy or backup holds which messages they were. A put-back in its ten minutes
// (`note_restore`) takes its note's turns off again.
//
// What a read leaves out (`Unsaid`): each turn's message and the replies of your Sylo's that follow it in its thread until the person's next message there,
// read off the transcript (`around`), so a reply written after the removal (the removing turn's own) is left out too. A turn whose thread has no later message
// of the person's is read again only once the transcript has moved on. The chat search, the Journal's reads, the memory sweep, the planner of the feed and
// every turn's history of that chat read it (`TurnsHost.unsaid`): the person's chat still shows the messages, and they can delete them there.
import type { ItemRead } from "@sylo/loop/journal-items-store";
import type { CheckpointStore, TranscriptStore } from "@sylo/loop/store";

/** The key of the one record, among the store's sealed checkpoints. */
export const REMOVED_NOTES_KEY = "removed-notes";
/** The key of the record of notes a newer one replaced (lab): the turns that said the old value, left out of a read of the history unless the person asks about the past. */
export const REPLACED_NOTES_KEY = "replaced-notes";
/** The most removed notes whose turns are kept: past it, the oldest removals go first. */
export const MAX_REMOVED_NOTES = 400;
/** The most turns one removed note is read as said in: the message that kept it, its sources (eight at most), and the turn that removed it. */
export const MAX_NOTE_TURNS = 10;
/** The most messages after a turn's own that are looked at for its replies. */
export const REPLIES_LOOKED_AT = 12;

/** A turn of the conversation, by the seq of the message that began it and the side thread it is in (absent for the main thread). */
export interface SaidTurn {
  readonly seq: number;
  readonly thread?: string;
}

/** A note removed on the person's word, and the turns it was said in. */
interface RemovedNote {
  readonly note: number;
  readonly at: number;
  readonly turns: readonly SaidTurn[];
}

interface Kept {
  readonly v: 1;
  readonly notes: readonly RemovedNote[];
}

const encoder = new TextEncoder();

function isTurn(value: unknown): value is SaidTurn {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const turn = value as { seq?: unknown; thread?: unknown };
  return Number.isSafeInteger(turn.seq) && (turn.seq as number) > 0 && (turn.thread === undefined || typeof turn.thread === "string");
}

/** The record as kept, or none for one never written; one that isn't of its shape is read as none, never a throw at a read of their history. */
function readKept(bytes: Uint8Array | undefined): Kept {
  if (bytes === undefined) {
    return { v: 1, notes: [] };
  }
  try {
    const raw = JSON.parse(new TextDecoder().decode(bytes)) as { notes?: unknown };
    const notes = Array.isArray(raw.notes) ? raw.notes : [];
    return {
      v: 1,
      notes: notes.flatMap((each: unknown): RemovedNote[] => {
        const note = each as { note?: unknown; at?: unknown; turns?: unknown };
        return Number.isSafeInteger(note.note) && Number.isSafeInteger(note.at) && Array.isArray(note.turns)
          ? [{ note: note.note as number, at: note.at as number, turns: note.turns.filter(isTurn).slice(0, MAX_NOTE_TURNS) }]
          : [];
      }),
    };
  } catch {
    return { v: 1, notes: [] };
  }
}

/**
 * The messages a removed note was said in, as a read of the person's history meets them: each turn's own message and your Sylo's replies to it. `none` when no
 * note was removed so, and every read is as it was.
 */
export class Unsaid {
  readonly #seqs: ReadonlyMap<number, string | undefined>;

  constructor(seqs: ReadonlyMap<number, string | undefined>) {
    this.#seqs = seqs;
  }

  get none(): boolean {
    return this.#seqs.size === 0;
  }

  /** Whether the message at `seq` is one a removed note was said in, or a reply to one. */
  has(seq: number): boolean {
    return this.#seqs.has(seq);
  }

  /** The seqs of such messages in `thread` (absent for the main thread), for a turn's read of that chat. */
  in(thread: string | undefined): number[] {
    return [...this.#seqs].flatMap(([seq, held]) => (held === thread ? [seq] : []));
  }

  /** The messages of both: this one's and `other`'s. */
  plus(other: Unsaid): Unsaid {
    return other.none ? this : new Unsaid(new Map([...this.#seqs, ...other.#seqs]));
  }

  /** Whether an item of the Journal was read from such a message: one of its reads holds one in its range, in its thread. */
  restsOn(reads: readonly ItemRead[] | undefined): boolean {
    if (this.none || reads === undefined) {
      return false;
    }
    return reads.some(
      (read) =>
        read.lo !== undefined &&
        read.hi !== undefined &&
        [...this.#seqs].some(([seq, thread]) => thread === (read.thread ?? undefined) && seq >= (read.lo ?? 0) && seq <= (read.hi ?? 0)),
    );
  }
}

/** What the record is read and written with: the store's sealed checkpoints, and the transcript the turns are read off. */
export interface RemovedNotesHost {
  readonly checkpoints: CheckpointStore;
  readonly transcript: Pick<TranscriptStore, "bySeqs" | "around" | "latestSeq">;
}

/** A turn read off the transcript: its messages, and whether the person has spoken in its thread since, so it can't grow. */
interface Resolved {
  readonly seqs: readonly number[];
  readonly closed: boolean;
}

/**
 * The turns the notes the person removed were said in, kept sealed, and the messages a read of their history leaves out for them (`unsaid`). What was read
 * is held in memory while the keys are, and dropped with them (`forget`); a turn that is closed is never read again.
 */
export class RemovedNotes {
  readonly #host: RemovedNotesHost;
  readonly #key: string;
  #kept: Kept | undefined;
  readonly #resolved = new Map<number, Resolved>();
  #open: { readonly latest: number; readonly unsaid: Unsaid } | undefined;

  constructor(host: RemovedNotesHost, key: string = REMOVED_NOTES_KEY) {
    this.#host = host;
    this.#key = key;
  }

  /** Drops what was read, as the keys go. */
  forget(): void {
    this.#kept = undefined;
    this.#resolved.clear();
    this.#open = undefined;
  }

  /**
   * Keeps the turns each note was said in (`seqs`: the seqs of the person's messages, any order), each with the thread the transcript holds it in: a seq of no
   * message kept now is passed over. Answers whether any turn was kept. Needs the keys, as the read of the threads does.
   */
  async removed(notes: readonly { readonly id: number; readonly seqs: readonly number[] }[], at: number): Promise<boolean> {
    const wanted = [...new Set(notes.flatMap((note) => note.seqs))].filter((seq) => Number.isSafeInteger(seq) && seq > 0);
    if (wanted.length === 0) {
      return false;
    }
    const threads = new Map((await this.#host.transcript.bySeqs(wanted)).map((message) => [message.seq, message.thread]));
    const made = notes.flatMap((note): RemovedNote[] => {
      const turns = [...new Set(note.seqs)]
        .filter((seq) => threads.has(seq))
        .slice(0, MAX_NOTE_TURNS)
        .map((seq): SaidTurn => {
          const thread = threads.get(seq);
          return thread === undefined ? { seq } : { seq, thread };
        });
      return turns.length === 0 ? [] : [{ note: note.id, at, turns }];
    });
    if (made.length === 0) {
      return false;
    }
    const kept = await this.#read();
    const ids = new Set(made.map((note) => note.note));
    await this.#write({ v: 1, notes: [...kept.notes.filter((note) => !ids.has(note.note)), ...made].slice(-MAX_REMOVED_NOTES) });
    return true;
  }

  /** A note put back in its ten minutes: its turns are read again as they were. */
  async putBack(id: number): Promise<void> {
    const kept = await this.#read();
    if (kept.notes.some((note) => note.note === id)) {
      await this.#write({ v: 1, notes: kept.notes.filter((note) => note.note !== id) });
    }
  }

  /** The messages the removed notes were said in, and the replies to them. Throws what the store throws (`SealedStoreLocked` without keys). */
  async unsaid(): Promise<Unsaid> {
    const kept = await this.#read();
    if (kept.notes.length === 0) {
      return new Unsaid(new Map());
    }
    const latest = await this.#host.transcript.latestSeq();
    if (this.#open?.latest === latest) {
      return this.#open.unsaid;
    }
    const seqs = new Map<number, string | undefined>();
    const turns = new Map(kept.notes.flatMap((note) => note.turns.map((turn) => [turn.seq, turn] as const)));
    for (const turn of turns.values()) {
      for (const seq of (await this.#resolve(turn)).seqs) {
        seqs.set(seq, turn.thread);
      }
    }
    const unsaid = new Unsaid(seqs);
    this.#open = { latest, unsaid };
    return unsaid;
  }

  /** A turn's own message and your Sylo's messages after it in its thread, until the person's next one there. */
  async #resolve(turn: SaidTurn): Promise<Resolved> {
    const held = this.#resolved.get(turn.seq);
    if (held?.closed === true) {
      return held;
    }
    const around = await this.#host.transcript.around(turn.seq, turn.thread, 0, REPLIES_LOOKED_AT);
    const seqs: number[] = [];
    let closed = !around.held;
    for (const message of around.held ? around.messages : []) {
      if (message.seq < turn.seq) {
        continue;
      }
      if (message.seq > turn.seq && message.from === "person") {
        closed = true;
        break;
      }
      seqs.push(message.seq);
    }
    // Past the messages looked at, the turn is read as far as it was: a turn of more replies than that is no turn a person's message began.
    const resolved = { seqs, closed: closed || (around.moreAfter && seqs.length > REPLIES_LOOKED_AT) };
    this.#resolved.set(turn.seq, resolved);
    return resolved;
  }

  async #read(): Promise<Kept> {
    this.#kept ??= readKept(await this.#host.checkpoints.get(this.#key));
    return this.#kept;
  }

  async #write(kept: Kept): Promise<void> {
    if (kept.notes.length === 0) {
      await this.#host.checkpoints.delete(this.#key);
    } else {
      await this.#host.checkpoints.put(this.#key, encoder.encode(JSON.stringify(kept)));
    }
    this.#kept = kept;
    this.#open = undefined;
  }
}
