// The name of the turn that wrote each of your Sylo's messages (client protocol, rule 172), kept so that a sync's replay and a page read on the way
// back name a message as it was named live: a client draws the messages one turn wrote as one reply, and shows what a turn did to a note with that
// turn's own reply, also when the reply reaches it in a replay or a page. Content-free: a message's seq, the id of its side thread, and the turn's
// name, which is random. It sits in this object's own storage beside the transcript and is no part of the store that seals the person's data: the
// transcript keeps a message as it always did.
//
// One entry for each message, `turnName:<seq>`, written once when the message is committed and read only for the seqs a sync or a page returns, so
// the cost of a commit and of a read does not grow with the history. It is let go with the message it names (`dropped`) and with its thread (`erased`).
// Before this a single value held the latest 200 names (`turnNames`); it is read once, moved into entries, and deleted.

/** The latest name an old build kept for a message is read from here once: a list of the latest 200 `[seq, turn, thread?]`. */
const LEGACY_KEY = "turnNames";
const PREFIX = "turnName:";

/** The part of the object's key-value storage this reads and writes. */
export interface KeptValues {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

/** What the names need of the storage beyond `KeptValues`: to let one go and to read the entries by their prefix. */
export interface NameStorage extends KeptValues {
  delete(key: string): unknown;
  list(options: { readonly prefix: string }): Iterable<[string, unknown]>;
}

/**
 * One message's name as it is kept: the turn that wrote it, its side thread when it is in one, and for a run's message the message that opened the reply the
 * run was started in (the run's `opener`, client protocol rule 172). A third element is written only with an opener, the thread then `null` when it has none;
 * entries of one or two elements are read as they always were.
 */
type Named = readonly [turn: string, thread?: string | null, opener?: string];

const keyOf = (seq: number): string => `${PREFIX}${seq}`;

function isNamed(each: unknown): each is Named {
  if (!Array.isArray(each) || each.length < 1 || each.length > 3) {
    return false;
  }
  const [turn, thread, opener]: unknown[] = each;
  return (
    typeof turn === "string" && (thread === undefined || thread === null || typeof thread === "string") && (opener === undefined || typeof opener === "string")
  );
}

/** A name's entry as it is kept: the turn alone, with the side thread when there is one, and with the opener (a null thread holds the place) when there is one. */
function entryOf(turn: string, thread: string | undefined, opener: string | undefined): Named {
  if (opener !== undefined) {
    return [turn, thread ?? null, opener];
  }
  return thread === undefined ? [turn] : [turn, thread];
}

export class TurnNames {
  readonly #kept: NameStorage;
  #moved: boolean = false;

  constructor(kept: NameStorage) {
    this.#kept = kept;
  }

  // The single value an old build kept, moved into entries the first time anything is asked of the names; anything else it holds reads as none.
  #move(): void {
    if (this.#moved) {
      return;
    }
    this.#moved = true;
    const old: unknown = this.#kept.get(LEGACY_KEY);
    if (old === undefined) {
      return;
    }
    for (const each of Array.isArray(old) ? old : []) {
      if (!Array.isArray(each) || each.length < 2 || each.length > 3 || !Number.isSafeInteger(each[0])) {
        continue;
      }
      const [seq, turn, thread]: unknown[] = each;
      if (typeof turn === "string" && (thread === undefined || typeof thread === "string") && this.#kept.get(keyOf(seq as number)) === undefined) {
        this.#kept.put(keyOf(seq as number), thread === undefined ? [turn] : [turn, thread]);
      }
    }
    this.#kept.delete(LEGACY_KEY);
  }

  /**
   * Keeps `turn` as the name of the message at `seq`, in the side thread `thread` when it is in one, for as long as the message is kept; with `opener`, the
   * message a run's reply was started in (the run's own, fixed when it started).
   */
  keep(seq: number, turn: string, thread?: string, opener?: string): void {
    this.#move();
    this.#kept.put(keyOf(seq), entryOf(turn, thread, opener));
  }

  /** The turn that wrote each of the messages at `seqs` that is known for one. */
  named(seqs: Iterable<number>): ReadonlyMap<number, string> {
    this.#move();
    const names = new Map<number, string>();
    for (const seq of seqs) {
      const kept = this.#kept.get(keyOf(seq));
      if (isNamed(kept)) {
        names.set(seq, kept[0]);
      }
    }
    return names;
  }

  /** The message that opened the reply each of the run messages at `seqs` was started in, where that is known. */
  openers(seqs: Iterable<number>): ReadonlyMap<number, string> {
    this.#move();
    const names = new Map<number, string>();
    for (const seq of seqs) {
      const kept = this.#kept.get(keyOf(seq));
      if (isNamed(kept) && kept[2] !== undefined) {
        names.set(seq, kept[2]);
      }
    }
    return names;
  }

  /** The message at `seq` was deleted: its name goes with it. */
  dropped(seq: number): void {
    this.#move();
    this.#kept.delete(keyOf(seq));
  }

  /** A side thread was erased: the names of its messages go with them (rule 63). */
  erased(thread: string): void {
    this.#move();
    const gone = [...this.#kept.list({ prefix: PREFIX })].filter(([, kept]) => isNamed(kept) && kept[1] === thread);
    for (const [key] of gone) {
      this.#kept.delete(key);
    }
  }
}
