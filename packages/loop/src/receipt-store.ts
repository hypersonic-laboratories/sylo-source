// Where the receipts your Sylo left in the conversation are kept (client protocol, rules 860 to 866): one sealed record for each card a turn left
// under its reply, a pointer and no words: what kind of thing it is about (a note, a page), which one, what your Sylo did, the version that left,
// the turn's name and where in the conversation it stood. A sync reads each target as it stands then, so a fact the person forgot for good leaves
// nothing of its words here. The one exception is the cards of a to-do or a reminder (client protocol, rule 1011): they keep what they showed, sealed
// like the rest, so the card under a reply reads the same after the app is reopened. Every store implements it, the sealed one for an account and the plaintext one for local development. A store keeps
// a receipt for `RECEIPT_DAYS` days and at most `MAX_RECEIPTS_KEPT` of them, the oldest dropped first. What a store keeps in the clear is
// content-free: a number and a time.

/** How long a receipt is kept, in milliseconds. A card older than the messages a sync replays has no reply to stand under. */
export const RECEIPT_AGE_MS = 30 * 24 * 60 * 60_000;

/** The most code units of the card a receipt keeps (`KeptReceipt.shown`, as JSON): a list of every row of To Do fits, and nothing else is kept this large. */
export const MAX_SHOWN_BYTES = 40_000;

/** The most receipts kept. */
export const MAX_RECEIPTS_KEPT = 200;

/** How many of the newest receipts a correction that only filed a note looks through for its turn's card: a turn makes a handful, never this many. */
export const MOVE_ON_LOOKS = 50;

/** One receipt as it is kept. No word of any note, page or detail is in it. */
export interface KeptReceipt {
  /** What it is about: `note` or `page` here, and the kinds a later minor adds. */
  readonly kind: string;
  /** Which one: a note's number as text, a page's id. */
  readonly target: string;
  /** What your Sylo did: the kind's own word (`added`, `changed`, `forgot`; `made`, `written`, `forgotten`). */
  readonly change: string;
  /** The version the change left (a removal's, for a removal). */
  readonly version?: number;
  /** When the change was made, in epoch milliseconds. */
  readonly at: number;
  /** The turn that made it, by the name its messages carry. */
  readonly turn: string;
  /** The side thread the turn was in; none in the main thread. */
  readonly thread?: string;
  /** The person's message the turn answered, where there was one. */
  readonly seq?: number;
  /** How many places the person's pins held a page's write. */
  readonly held?: number;
  /** What the card showed, for the kinds that keep it (a to-do's, a reminder's and the list's, rule 1011): the frame's `shown` as it was told. Sealed like the rest. */
  readonly shown?: Readonly<Record<string, unknown>>;
}

export interface ReceiptStore {
  /**
   * Keeps a receipt as the newest, and drops what is past its age or the cap. Needs the key. With `replacing`, the same kind's, target's, change's and turn's
   * receipt among the newest `MOVE_ON_LOOKS` is dropped first, so a card a turn tells again (the list's, as each change moves it) keeps one pointer, the last.
   */
  keep(receipt: KeptReceipt, now: number, how?: { readonly replacing: true }): Promise<void>;
  /**
   * Moves the newest receipt of `kind` for `target` in `turn` whose change is `change` on to `version`, as a change that only filed what the turn
   * made does (rule 863): the card stays one. False when the turn left no such receipt, or one already at that version or a later one; nothing
   * changes then. Needs the key.
   */
  moveOn(kind: string, target: string, turn: string, change: string, version: number): Promise<boolean>;
  /** Lets go of the receipts made before `before`: the age a receipt is kept to (rule 863), at a sync as well as at a keeping. Needs no key. */
  expire(before: number): Promise<void>;
  /** The newest `limit` receipts kept at `since` or after, oldest first. Needs the key. */
  latest(limit: number, since: number): Promise<readonly KeptReceipt[]>;
  /** Lets go of the receipts of a side thread that was erased (client protocol, rule 63). Needs the key. */
  erasedThread(thread: string): Promise<void>;
  /** How many receipts are kept. */
  count(): Promise<number>;
}

/** The receipt as a store keeps it, or undefined for a row of another version or one that is not a receipt: such a row is never sent. */
export function receiptOf(value: unknown): KeptReceipt | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { kind, target, change, version, at, turn, thread, seq, held, shown } = value as Record<string, unknown>;
  const text = (each: unknown): each is string => typeof each === "string" && each.length > 0 && each.length <= 64;
  const whole = (each: unknown, least: number): each is number => typeof each === "number" && Number.isSafeInteger(each) && each >= least;
  if (!text(kind) || !text(target) || !text(change) || !text(turn) || !whole(at, 0)) {
    return undefined;
  }
  if (
    (version !== undefined && !whole(version, 1)) ||
    (thread !== undefined && !text(thread)) ||
    (seq !== undefined && !whole(seq, 1)) ||
    (held !== undefined && !whole(held, 1))
  ) {
    return undefined;
  }
  if (shown !== undefined && !shownOf(shown)) {
    return undefined;
  }
  const kept = Object.fromEntries(Object.entries({ version, thread, seq, held, shown }).filter(([, each]) => each !== undefined)) as Pick<
    KeptReceipt,
    "version" | "thread" | "seq" | "held" | "shown"
  >;
  return { kind, target, change, at, turn, ...kept };
}

/** Whether `value` is a card's kept `shown`: a plain object that is not larger than `MAX_SHOWN_BYTES` as JSON. */
function shownOf(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value) && JSON.stringify(value).length <= MAX_SHOWN_BYTES;
}
