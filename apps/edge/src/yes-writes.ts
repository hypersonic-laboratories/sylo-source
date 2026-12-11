// The checked marks of each thread's last reply of Sylo's: the seqs of the messages its turn wrote (one card or quick-reply message under the text included) and whether every one was clean,
// content-free: the words are read back from the committed message when they are needed, never kept here.

interface Store {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

/** Sylo's last reply in a thread: the turn that wrote it, the seqs of its messages (the text, and a card or quick replies under it), and whether every one was clean when it landed. */
export interface LastReply {
  readonly thread: string;
  readonly turn: string;
  readonly seqs: readonly number[];
  readonly clean: boolean;
}

const LAST = "own.yes.last";
/** How many threads' last messages are kept. */
const KEPT = 16;

const isLast = (value: unknown): value is LastReply =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "thread") === "string" &&
  typeof Reflect.get(value, "turn") === "string" &&
  Array.isArray(Reflect.get(value, "seqs")) &&
  Reflect.get(value, "seqs").every((seq: unknown) => typeof seq === "number") &&
  typeof Reflect.get(value, "clean") === "boolean";

export class YesWrites {
  readonly #kv: Store;

  constructor(kv: Store) {
    this.#kv = kv;
  }

  /**
   * A message of Sylo's landed as `seq` of `thread`, written by turn `turn`: it is now the reply a yes would answer, clean or not. A later message of the same turn (a card under its text) joins
   * that reply, and the reply is clean only while every message of it is.
   */
  landed(thread: string, turn: string, seq: number, clean: boolean): void {
    const all = this.#all();
    const held = all.find((each) => each.thread === thread);
    const reply: LastReply =
      held !== undefined && held.turn === turn
        ? { thread, turn, seqs: [...held.seqs.filter((one: number) => one !== seq), seq], clean: held.clean && clean }
        : { thread, turn, seqs: [seq], clean };
    this.#kv.put(LAST, [...all.filter((each) => each.thread !== thread), reply].slice(-KEPT));
  }

  /** The newest reply of Sylo's in `thread`, as it landed. */
  last(thread: string): LastReply | undefined {
    return this.#all().find((each) => each.thread === thread);
  }

  #all(): LastReply[] {
    const held = this.#kv.get(LAST);
    return Array.isArray(held) ? held.filter(isLast) : [];
  }
}
