// What stands under one of the person's own messages that your Sylo has not taken yet: Sending…, Waiting for connection, Still sending or Not sent, and the one thing to press. Apart from the screen so
// the tests hold them. A message is never dropped: it stays in the thread until it is sent, and says what can be done about it.

import { t } from "@lingui/core/macro";
import { isAway, type LinkState } from "../../core/chat/link-state.ts";

/** How long a message may stay on its way before the row says "Sending…" (or "Checking"): a fast send shows no status until Delivered. One value for the chat and Code. */
export const SENDING_SHOWN_MS = 2_000;
/** How long a message may stay on its way before the row says so and offers another try. */
export const STILL_SENDING_MS = 15_000;
/** How long a Remote message may go unconfirmed before the row says "Not sent" with Retry and Delete: a send that works is confirmed well within it, and a person won't wait longer on "Checking". */
export const NOT_SENT_AFTER_MS = 5_000;
/** How long "Trying now." stays after a press of Try now, whatever the answer is: long enough to be seen and heard. */
export const TRYING_MS = 2_500;

/** Where a press of Try now stands: not pressed, just pressed (the connection is being asked), or asked and answered. */
export type Tried = "none" | "trying" | "done";

export type SendFoot =
  /** On its way, and the connection is up: "Sending…", with nothing to press. */
  | { readonly kind: "sending"; readonly words: string }
  /** The phone has no connection to your Sylo (offline, or your Sylo isn't answering): it waits here and goes by itself when it is back. */
  | { readonly kind: "waiting"; readonly words: string; readonly action: string; readonly hint: string }
  /** Not sent (refused, or not confirmed in time): "Not sent · Retry · Delete"; Retry sends the same words again (same request id), Delete takes the row away. */
  | { readonly kind: "again"; readonly words: string; readonly action: string; readonly hint: string; readonly drop: string; readonly dropHint: string }
  /** Still on its way: pressing asks the connection to reach your Sylo now, which sends it again. */
  | { readonly kind: "reach"; readonly words: string; readonly action: string; readonly hint: string }
  /** Try now was just pressed: the answer is on its way, and there is nothing to press until it is. */
  | { readonly kind: "trying"; readonly words: string }
  /** In a Remote thread, the computer is being asked whether it has the words: nothing to press, it settles by itself. */
  | { readonly kind: "checking"; readonly words: string }
  /** Written signed out: nothing sends it from here (./signed-out.ts). */
  | { readonly kind: "signed_out" }
  /**
   * Your Sylo lives on your computer, which is away: the relay holds the message for it (`waiting`), or refused it and it waits on this
   * device for the next channel (`kept`). Nothing to press: it goes by itself (./home-chat.ts says the words).
   */
  | { readonly kind: "home"; readonly mark: "waiting" | "kept" };

export const NOT_SENT_WORDS = (): string => t`Not sent`;
export const SEND_AGAIN = (): string => t`Retry`;
export const SEND_AGAIN_HINT = (): string => t`Sends the same words again`;
const notSent = () => ({
  kind: "again" as const,
  words: NOT_SENT_WORDS(),
  action: SEND_AGAIN(),
  hint: SEND_AGAIN_HINT(),
  drop: DELETE_UNSENT(),
  dropHint: DELETE_UNSENT_HINT(),
});
/** Words that may have gone: Sylo asks the computer, and nothing is sent again. */
export const checkingWords = (host: string | undefined): string => (host === undefined ? t`Checking with your computer.` : t`Checking with ${host}.`);
export const DELETE_UNSENT = (): string => t`Delete`;
export const DELETE_UNSENT_HINT = (): string => t`Removes this message from here`;
export const SENDING_WORDS = (): string => t`Sending…`;
export const WAITING_WORDS = (): string => t`Waiting for connection`;
export const STILL_SENDING_WORDS = (): string => t`Still sending.`;
export const TRY_AGAIN = (): string => t`Try now`;
export const TRY_AGAIN_HINT = (): string => t`Asks for a connection to your Sylo now`;
export const TRYING_WORDS = (): string => t`Trying now.`;
/** After a try that found the connection open: it is there, and your Sylo has not taken the message yet. */
export const CONNECTED_WORDS = (): string => t`Connected. Waiting for your Sylo.`;
/** After a try that found no connection. */
export const NOT_CONNECTED_WORDS = (): string => t`Can't reach your Sylo yet.`;

/**
 * The foot of a person's row: none while a message goes through at once, one for each way it can be stuck. `sendingFor` is how long a message on
 * its way has been (milliseconds, from the time it was sent and not before the app came back to the front: ./still-sending.ts). `tried` and
 * `connected` say what a press of Try now found, so a press is always answered. `home` is what became of it at the relay of a Sylo on the
 * person's computer: said at once, in place of "Still sending.", since a press would reach no one sooner.
 */
export function sendFoot(row: {
  readonly delivery: "sending" | "not_sent" | undefined;
  /** In a Remote thread, whether the words went is not known (./store.ts `UserItem.doubt`): the row does not say they did not. */
  readonly doubt?: { readonly how: "checking" | "manual" | "late"; readonly host?: string | undefined; readonly since?: number | undefined } | undefined;
  /** The thread settles its own sends (./thread-scope.ts `passive`): a message on its way is only ever "Sending…" or "Still sending.", with nothing to press. */
  readonly passive?: boolean | undefined;
  readonly signedOut: boolean;
  readonly sendingFor: number;
  readonly tried?: Tried;
  readonly connected?: boolean;
  readonly home?: "waiting" | "kept" | null;
  /** Whether the phone reaches its Sylo (core/chat/link-state.ts): away says "Waiting for connection" at once, since a message can't be taken. */
  readonly link?: LinkState;
}): SendFoot | null {
  // words in doubt for a computer that is away wait for it like the rest: nothing is being checked until it is back
  if (row.passive === true && row.doubt?.how === "checking" && row.link !== undefined && isAway(row.link)) return { kind: "sending", words: WAITING_WORDS() };
  // words that may have gone are never left "Checking": past NOT_SENT_AFTER_MS the row says "Not sent" and the person decides. Retry keeps the row's request id, so a
  // computer that did get them answers from its record, and a check that later proves they went still turns the row to sent.
  if (row.doubt?.how === "late" || row.doubt?.how === "manual") return notSent();
  // a thread that settles its own sends (passive) says Not sent only on a verdict (data/useThread.ts), never on a clock: words in doubt stay "Checking" until answered
  if (row.doubt?.how === "checking")
    return row.passive !== true && row.sendingFor >= NOT_SENT_AFTER_MS ? notSent() : { kind: "checking", words: checkingWords(row.doubt.host) };
  if (row.delivery === "not_sent") return notSent();
  if (row.delivery !== "sending") return null;
  if (row.signedOut) return { kind: "signed_out" };
  if (row.home === "waiting" || row.home === "kept") return { kind: "home", mark: row.home };
  if (row.passive === true) {
    // a thread that settles its own sends has no press for a missing connection, but its words still say they wait for one, at once
    if (row.link !== undefined && isAway(row.link)) return { kind: "sending", words: WAITING_WORDS() };
    // a send in such a thread is on its way until the computer answers (taken, held for Allow, refused) or the ask gives up and the words are in doubt: it never says Not sent
    // on a clock of its own, since the computer's answer to a held message comes after NOT_SENT_AFTER_MS
    if (row.sendingFor < SENDING_SHOWN_MS) return null;
    return { kind: "sending", words: row.sendingFor < STILL_SENDING_MS ? SENDING_WORDS() : STILL_SENDING_WORDS() };
  }
  const tried = row.tried ?? "none";
  if (tried === "trying") return { kind: "trying", words: TRYING_WORDS() };
  // no connection: said at once, not after a wait, and a press asks for one now
  if (row.link !== undefined && isAway(row.link)) {
    return { kind: "waiting", words: tried === "none" ? WAITING_WORDS() : NOT_CONNECTED_WORDS(), action: TRY_AGAIN(), hint: TRY_AGAIN_HINT() };
  }
  if (row.sendingFor < SENDING_SHOWN_MS) return null;
  if (row.sendingFor < STILL_SENDING_MS) return { kind: "sending", words: SENDING_WORDS() };
  const words = tried === "none" ? STILL_SENDING_WORDS() : row.connected === true ? CONNECTED_WORDS() : NOT_CONNECTED_WORDS();
  return { kind: "reach", words, action: TRY_AGAIN(), hint: TRY_AGAIN_HINT() };
}

/**
 * What a press under one of the person's messages does: in a thread of another kind (a coding session) it acts on that thread's own send (`resend`), for Retry and
 * for Try now alike; in Chat, Retry sends the message again and Try now asks the chat's connection to reach your Sylo. A press under a coding session's message
 * never touches the main chat's connection.
 */
export function pressFor(
  scope: { readonly resend?: ((id: string) => void) | undefined },
  chat: { readonly resend: (id: string) => unknown; readonly reach: () => unknown },
  press: "retry" | "try_now",
  id: string,
): void {
  if (scope.resend !== undefined) scope.resend(id);
  else if (press === "retry") chat.resend(id);
  else chat.reach();
}

/** What Delete under a message that was not sent does: it takes the row out of the thread, in a thread of another kind through its own `discard`, in Chat through the chat's. */
export function dropFor(
  scope: { readonly discard?: ((id: string) => void) | undefined },
  chat: { readonly discard: (id: string) => unknown },
  id: string,
): void {
  if (scope.discard !== undefined) scope.discard(id);
  else chat.discard(id);
}
