// The key page's relay of Locked writes for its app tab (spec 2.3.8, "The key page protocol"): a browser's passkey statement is accepted only on the connection that proved the
// device, which is this page's `vault` connection, so the app tab hands the page one frame as wire text and the page sends it here, and hands back only the answer to it.
//
// This is the one place that decides what is relayed and what is forwarded (the edge's codec is the second line, not this one):
// - Relayed: `file_put` with `locked` (and the later parts of an upload it began), `items_move` with `locked` or `opens`, `locked_make`. Nothing else, whatever
//   the edge's vault codec would take: no set-up, no delete, no sign-in answer, no `vault_lock`, and no `locked_update`: a rename takes no statement, so a script in the app tab could
//   overwrite every record inside Locked through it. A browser reads, adds, moves and makes folders; renaming inside Locked is a phone's or a computer's.
// - Forwarded: a `files_result` for an op id this page relayed and has not yet seen answered, or an `error` naming one (by its `clientMessageId`, or, naming none, while exactly one op waits). Every other frame the
//   connection hears (`signin`, `autonomy`, `lock_open_request`, `lock_put_request`, any other) is never handed to the app tab.
// Pending ids are dropped at the lock and when the connection they were sent on closes.

import { decodeClientFrame, encodeClientFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import type { Code } from "./protocol.ts";

/** The most op ids waiting for an answer at once: the app tab's own uploads are few, and a page that never hears back keeps no more than this. */
export const MOST_PENDING = 64;

export interface RelayDeps {
  /** Sends one frame's wire text on the vault connection; false where it isn't open and unlocked. */
  readonly send: (wire: string) => boolean;
  /** Hands the app tab one answer's wire text. */
  readonly forward: (wire: string) => void;
}

/** The op id of a frame the relay may send, or undefined for any other frame. `begun` is the ids of uploads already relayed with `locked`, whose later parts carry none. */
function relayable(frame: ClientFrame, begun: ReadonlySet<string>): string | undefined {
  switch (frame.type) {
    case "file_put":
      return frame.locked !== undefined || (frame.part > 1 && begun.has(frame.opId)) ? frame.opId : undefined;
    case "items_move":
      return frame.locked === true || frame.opens !== undefined ? frame.opId : undefined;
    case "locked_make":
      return frame.opId;
    default:
      return undefined;
  }
}

export class LockedRelay {
  readonly #deps: RelayDeps;
  readonly #pending = new Set<string>();
  /** The ids of uploads relayed with `locked`: only their later parts are taken, never a part for an id some other frame began. */
  readonly #begun = new Set<string>();

  constructor(deps: RelayDeps) {
    this.#deps = deps;
  }

  /** Sends `wire` when it is one of the three write frames: `ok`; `bad_request` and nothing sent for anything else; `locked` and nothing sent where the connection isn't open. */
  relay(wire: unknown): "ok" | Extract<Code, "bad_request" | "locked" | "busy"> {
    if (typeof wire !== "string") {
      return "bad_request";
    }
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      return "bad_request";
    }
    const opId = relayable(decoded.frame, this.#begun);
    if (opId === undefined) {
      return "bad_request";
    }
    if (!this.#pending.has(opId) && this.#pending.size >= MOST_PENDING) {
      return "busy";
    }
    // what was sent is what was checked: the frame re-encoded from the decoded one, never the text as given
    if (!this.#deps.send(encodeClientFrame(decoded.frame))) {
      return "locked";
    }
    this.#pending.add(opId);
    if (decoded.frame.type === "file_put" && decoded.frame.locked !== undefined) {
      this.#begun.add(opId);
    }
    return "ok";
  }

  /** Forwards `wire`, the text `frame` was decoded from, when it answers a relayed op that has not been answered; one answer for one id. */
  answer(frame: ServerFrame, wire: string): void {
    const id = this.#answeredId(frame);
    if (id === undefined || !this.#pending.delete(id)) {
      return;
    }
    this.#begun.delete(id);
    this.#deps.forward(wire);
  }

  /** The op id a server frame answers: a `files_result`'s `opId`, or the `clientMessageId` an `error` names. An `error` names none (the edge's carry no op id), so with exactly one op waiting it is that op's. */
  #answeredId(frame: ServerFrame): string | undefined {
    if (frame.type === "files_result") {
      return frame.opId;
    }
    if (frame.type !== "error") {
      return undefined;
    }
    return frame.clientMessageId ?? (this.#pending.size === 1 ? [...this.#pending][0] : undefined);
  }

  /** The lock: nothing relayed before it is answered after it. */
  clear(): void {
    this.#pending.clear();
    this.#begun.clear();
  }
}
