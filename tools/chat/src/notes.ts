// The words of the notes this terminal saw removed (the client protocol, rules 142 and 144): what `/note restore` puts back, with the
// subjects each was about (rule 182). They are the person's own content, held in memory only, each for the ten minutes its note can be
// put back, under the marker of the store it was in.
import type { ListedNote, NoteSubject } from "@sylo/protocol/client/frames";
import { NOTE_PUT_BACK_MS } from "@sylo/protocol/client/notes";
import type { ChatEvent } from "@sylo/protocol/client/session";

/** A removed note's words, with the marker of the store its id belongs to (rule 138) and when this client came to hold them. */
export interface HeldWords {
  readonly store: string;
  readonly text: string;
  readonly topic?: string;
  readonly about?: readonly NoteSubject[];
}

/**
 * The words of notes this client saw removed: what `/note restore` puts back (rule 144). Each is kept for as long as its note can be put
 * back and no longer (rule 142), and only under the store it was removed from: an id means another note in another store (rule 138).
 */
export class RemovedWords {
  readonly #words = new Map<number, HeldWords & { readonly at: number }>();
  readonly #now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.#now = now;
  }

  /** Before this client removes notes it holds under `store`: the words of those it names. */
  holding(store: string, notes: readonly ListedNote[], ids: readonly number[]): void {
    for (const note of notes) {
      if (ids.includes(note.note)) {
        this.#keep(store, note.note, note);
      }
    }
  }

  /** Your Sylo's own removal carries the words before, live (rule 142): kept for a put-back, as the ones this client removed are. */
  noticed(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "note" && event.store !== undefined && event.note.gone !== undefined && event.note.was !== undefined) {
        this.#keep(event.store, event.note.note, event.note.was);
      }
    }
  }

  /** The words held for `note`, with the store they belong to; none once the ten minutes have passed. */
  of(note: number): HeldWords | undefined {
    this.#expire();
    const held = this.#words.get(note);
    if (held === undefined) {
      return undefined;
    }
    const { at: _, ...words } = held;
    return words;
  }

  /**
   * When the words held for `note` are let go: what a put-back sent with them names as the time to give it up, so the session holds
   * them no longer than this does (rule 174). None when no words are held.
   */
  until(note: number): number | undefined {
    this.#expire();
    const held = this.#words.get(note);
    return held === undefined ? undefined : held.at + NOTE_PUT_BACK_MS;
  }

  #keep(store: string, note: number, words: { readonly text: string; readonly topic?: string; readonly about?: readonly NoteSubject[] }): void {
    const { text, topic, about } = words;
    this.#expire();
    this.#words.set(note, { store, text, ...(topic === undefined ? {} : { topic }), ...(about === undefined ? {} : { about }), at: this.#now() });
  }

  #expire(): void {
    const now = this.#now();
    for (const [note, held] of this.#words) {
      if (now - held.at >= NOTE_PUT_BACK_MS) {
        this.#words.delete(note);
      }
    }
  }
}
