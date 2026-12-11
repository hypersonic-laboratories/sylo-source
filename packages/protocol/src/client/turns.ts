// Which of your Sylo's messages a change to a note is shown with (docs/specs/client-protocol/v1.md, rules 172 and 173). Your Sylo names
// the turn that made a change, and each message and delta of that turn carries the same name, so a client finds the turn's own reply by
// that name alone: never by which reply happens to be on its way when the change arrives. Nothing here reads a word of a message or a note.

/** One of the conversation's messages as a client holds it: its own key for it, and what your Sylo said of where it belongs. */
export interface HeldMessage {
  /** The client's own key for the message: what `replyOf` answers with. */
  readonly id: string;
  readonly from: "person" | "sylo";
  /** The side thread it is in; absent for the main thread (rule 53). */
  readonly thread?: string;
  /** The turn that wrote it, where your Sylo said (rule 172). */
  readonly turn?: string;
  /** The run that wrote it (rule 172). */
  readonly runId?: string;
  /** Committed whole. False while your Sylo is still writing it: it has no place in the transcript yet (rule 20). */
  readonly whole: boolean;
}

/** A change your Sylo made in a turn, as its `note` frame names it (rules 141 and 172). */
export interface TurnChange {
  readonly turn: string;
  /** The side thread the turn wrote in when it made the change; absent for the main thread. */
  readonly thread?: string;
}

/**
 * Where a turn's change shows (rule 173). `under`: with that message, the turn's own; `whole` says whether it is committed. `alone`: the
 * turn is over and wrote nothing in that thread, so the change stands by itself after the message `after`, or first in its thread without
 * one. `waiting`: the turn may still write its reply, so nothing shows yet.
 */
export type ReplyPlace =
  | { readonly place: "waiting" }
  | { readonly place: "under"; readonly id: string; readonly whole: boolean }
  | { readonly place: "alone"; readonly after?: string };

/**
 * Where `change` shows among `messages`, which are the messages the client holds in the order it shows them, those being written last
 * (rule 173). `heard` are the turns' names in the order the client first heard each, in any frame; turns run one at a time, so a name
 * heard after this one's says this turn is over. `settled` is the client's own word that no turn is running: its connection has caught up
 * and your Sylo is neither thinking nor writing, or it has lost its Sylo for good.
 *
 * Only a message of the same turn, in the thread the change names, is ever answered: not another turn's, not a run's, and not one that
 * names neither, whatever is being written when the change arrives.
 */
export function replyOf(change: TurnChange, messages: readonly HeldMessage[], heard: readonly string[], settled: boolean): ReplyPlace {
  const inThread = messages.filter((message) => message.thread === change.thread);
  const own = inThread.filter((message) => message.from === "sylo" && message.turn === change.turn);
  const writing = own.find((message) => !message.whole);
  if (writing !== undefined) {
    return { place: "under", id: writing.id, whole: false };
  }
  const at = heard.indexOf(change.turn);
  const later = new Set(at < 0 ? [] : heard.slice(at + 1));
  if (!settled && later.size === 0) {
    return { place: "waiting" };
  }
  const last = own.at(-1);
  if (last !== undefined) {
    return { place: "under", id: last.id, whole: true };
  }
  // Where its reply would have been: after all the thread held before a later turn's first words there.
  let after: string | undefined;
  for (const message of inThread) {
    if (message.from === "sylo" && message.turn !== undefined && later.has(message.turn)) {
      break;
    }
    if (message.whole) {
      after = message.id;
    }
  }
  return after === undefined ? { place: "alone" } : { place: "alone", after };
}
