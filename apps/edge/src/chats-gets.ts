// The `chats_get`s a person's Sylo takes (client protocol, rule 1106, capability `chats`): at most `CHATS_GETS_A_MINUTE` from one connection in any
// minute; past that one waits, the connection's only one, until its minute lets one more through, and any other that comes meanwhile is dropped
// unanswered. Those that come without keys or before the backfill are held, the newest `MAX_HELD_CHATS_GETS`, until both are there. A connection's
// waiting and held ones go with it when it closes, so a page is never read for a device that left.

import type { ChatsGetFrame } from "@sylo/protocol/client/frames";
import { Allowance } from "./notes.ts";

/**
 * The most `chats_get`s one connection is answered in any minute (rule 1106). A device asks the next page only once the last has come, so one past
 * this waits for the minute to let it through rather than being dropped, and such a device reads every entry, 120 pages of 200 (24,000) a minute.
 * A connection gets one waiting at a time: one asking again while its one waits is dropped, so a device asking over and over costs at most 120
 * answers, one waiting `chats_get` and its timer a minute.
 */
export const CHATS_GETS_A_MINUTE = 120;

/** The most `chats_get`s held for keys and the backfill (rule 1106): a device asks one at a time, so a few are plenty. */
export const MAX_HELD_CHATS_GETS = 16;

/** A minute: a dropped `chats_get` is written to the log at most once in one, for each connection. */
const DROPS_LOGGED_EVERY_MS = 60_000;

/** A `chats_get` held, with the connection it came on. */
export interface HeldChatsGet {
  readonly socket: WebSocket;
  readonly frame: ChatsGetFrame;
}

/**
 * What became of a `chats_get` as it came: `answer` it now; `waiting`, the connection's one past its minute, and `again` runs when the minute lets
 * one more through; or `dropped`, past its minute while another waits, and `logged` says whether this drop is the one its minute writes to the log.
 */
export type ChatsGetTaken = { readonly kind: "answer" } | { readonly kind: "waiting" } | { readonly kind: "dropped"; readonly logged: boolean };

/** The minute's `chats_get`s for each connection, kept beside its socket so they go with it, the one each may have waiting, and those held for keys. */
export class ChatsGets {
  readonly #minutes = new WeakMap<WebSocket, Allowance>();
  /** Each connection's one waiting `chats_get`, by its timer, cleared when the connection closes. */
  readonly #waiting = new Map<WebSocket, ReturnType<typeof setTimeout>>();
  /** When each connection's last drop was written to the log. */
  readonly #dropsLogged = new WeakMap<WebSocket, number>();
  #held: HeldChatsGet[] = [];

  /**
   * Takes one from the connection now: answered while its minute allows; past it, the connection's one waiting `chats_get`, `again` run once the
   * minute lets one more through (and taken anew then), unless the connection closes first; or dropped while another of its own waits.
   */
  take(socket: WebSocket, now: number, again: () => void): ChatsGetTaken {
    let allowance = this.#minutes.get(socket);
    if (allowance === undefined) {
      allowance = new Allowance(CHATS_GETS_A_MINUTE);
      this.#minutes.set(socket, allowance);
    }
    if (allowance.take(now)) {
      return { kind: "answer" };
    }
    if (!this.#waiting.has(socket)) {
      const timer = setTimeout(
        () => {
          this.#waiting.delete(socket);
          again();
        },
        Math.max(0, allowance.freeAt(now) - now),
      );
      this.#waiting.set(socket, timer);
      return { kind: "waiting" };
    }
    const loggedAt = this.#dropsLogged.get(socket);
    const logged = loggedAt === undefined || now - loggedAt >= DROPS_LOGGED_EVERY_MS;
    if (logged) {
      this.#dropsLogged.set(socket, now);
    }
    return { kind: "dropped", logged };
  }

  /** How many connections have one waiting for their minute. */
  get waiting(): number {
    return this.#waiting.size;
  }

  /** Holds one until keys and the backfill are there, letting go of the oldest past `MAX_HELD_CHATS_GETS`. */
  hold(socket: WebSocket, frame: ChatsGetFrame): void {
    this.#held.push({ socket, frame });
    if (this.#held.length > MAX_HELD_CHATS_GETS) {
      this.#held.shift();
    }
  }

  /** How many are held. */
  get holding(): number {
    return this.#held.length;
  }

  /** Every one held, in the order they came, holding none after. */
  takeHeld(): readonly HeldChatsGet[] {
    const held = this.#held;
    this.#held = [];
    return held;
  }

  /** A connection closed: the one it had waiting is never run, and the ones it left held go, so none is answered to a socket that is gone. */
  closed(socket: WebSocket): void {
    const waiting = this.#waiting.get(socket);
    if (waiting !== undefined) {
      clearTimeout(waiting);
      this.#waiting.delete(socket);
    }
    this.#held = this.#held.filter((held) => held.socket !== socket);
  }
}
