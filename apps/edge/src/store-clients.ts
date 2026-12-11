// Which of an account's devices are store builds of the app (the commands spec, "Store builds"), and so which command line and which words a
// turn or a run is offered. A device says it in `hello.client` (a name that starts `sylo-app-store/`); this keeps three small facts in the object's own
// storage, none of them anything of the person's: that a store build has connected, that another client has, and where the latest message came from.
//
// The rule, for an account with devices of both kinds:
//  - A turn is a store turn when the message that started it came from a store build, decided when the message arrives and kept with the turn: a
//    message another device sends meanwhile, while the turn is queued or running, changes nothing of it. A turn several messages started by waiting
//    together is the first of them. A reaction is decided the same way: it records its own device, as a message does. Other work that is no message
//    (a card's approval, an import, a greeting) is a store turn when the latest such work came from a store build.
//  - Background work with no device behind it (a routine, a task, the alarm) is a store run only while the account is store-only: a store build
//    has connected and no other client ever has. Once any other client has, background work is offered the full command line, as that person's
//    other devices show everything it can do.
//  - A task a store turn starts is background work: it follows the account, not the turn that started it. It cannot start in a browser (`sylo task
//    start` has no `--browser`, `--open` or `--in` in a store turn), so what it can do beyond a store turn's is what the account's other clients show.
import type { KeptValues } from "@sylo/loop/reaction-turns";

const KEY = "storeClients";
const MESSAGES_KEY = "storeClientMessages";
/** How many of the latest work-starting inputs keep the device they came from: far more than can wait for a turn. */
const MESSAGES_KEPT = 64;

interface Seen {
  /** A store build has said hello. */
  readonly store: boolean;
  /** A client that is not a store build has said hello. */
  readonly other: boolean;
  /** The latest message that started work came from a store build. */
  readonly latestFromStore: boolean;
}

function readSeen(value: unknown): Seen {
  if (!Array.isArray(value)) {
    return { store: false, other: false, latestFromStore: false };
  }
  return { store: value[0] === true, other: value[1] === true, latestFromStore: value[2] === true };
}

/** The inputs' devices as they are kept: `[seq, fromStore]` pairs, oldest first; none when what is kept is anything else. */
function readMessages(value: unknown): [number, boolean][] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((pair): [number, boolean][] =>
    Array.isArray(pair) && typeof pair[0] === "number" && typeof pair[1] === "boolean" ? [[pair[0], pair[1]]] : [],
  );
}

export class StoreClients {
  readonly #kept: KeptValues;
  #seen: Seen;
  #messages: [number, boolean][];

  constructor(kept: KeptValues) {
    this.#kept = kept;
    this.#seen = readSeen(kept.get(KEY));
    this.#messages = readMessages(kept.get(MESSAGES_KEY));
  }

  /** A client said hello: a store build or another. Kept once, then only when it changes what is known. */
  hello(store: boolean): void {
    const next: Seen = store ? { ...this.#seen, store: true } : { ...this.#seen, other: true };
    this.#keep(next);
  }

  /**
   * Work that is no message of the person's (a card's approval, a greeting, an import, a reaction with no emoji to record) was started by a store build
   * or by another client: what a turn with no recorded input falls back to. A reaction with an emoji records its own device (`inputFrom`). Called once
   * the frame is known to be one that starts it.
   */
  startedBy(store: boolean): void {
    this.#keep({ ...this.#seen, latestFromStore: store });
  }

  /** The message `seq` (or another input's number) arrived from a store build or from another client: the device its turn follows. */
  inputFrom(seq: number, store: boolean): void {
    const kept = this.#messages.filter(([each]) => each !== seq);
    kept.push([seq, store]);
    this.#messages = kept.slice(-MESSAGES_KEPT);
    this.#kept.put(MESSAGES_KEY, this.#messages);
  }

  /**
   * Whether a turn whose inputs are `input` is a store build's: the device of the first of them whose device was kept, or with none, the fallback
   * for work that is no message. Asked once, as the turn begins.
   */
  turnOf(input: readonly number[]): boolean {
    for (const seq of input) {
      const found = this.#messages.find(([each]) => each === seq);
      if (found !== undefined) {
        return found[1];
      }
    }
    return this.turn();
  }

  /** A store build has connected and no other client ever has: background work is a store's. */
  storeOnly(): boolean {
    return this.#seen.store && !this.#seen.other;
  }

  /** Whether a turn with no message behind it is a store turn: the latest work of that kind came from a store build, or the account is store-only. */
  turn(): boolean {
    return this.#seen.latestFromStore || this.storeOnly();
  }

  /** Whether a store build has ever connected: work with no device behind it (a task, a routine) keeps what a store build was promised. */
  hasStore(): boolean {
    return this.#seen.store;
  }

  /** Whether background work is a store's. */
  background(): boolean {
    return this.storeOnly();
  }

  #keep(next: Seen): void {
    if (next.store === this.#seen.store && next.other === this.#seen.other && next.latestFromStore === this.#seen.latestFromStore) {
      return;
    }
    this.#seen = next;
    this.#kept.put(KEY, [next.store, next.other, next.latestFromStore]);
  }
}
