/**
 * What the line above the composer says of an action held under a pre-approval (client protocol, rule 806), in this device's words from the
 * action object: while it waits, what goes out from which account and in how many seconds; then that it went out pre-approved, or that
 * nothing was sent. Nothing here reaches a network.
 *
 *   Sending email in 17 s                Cancel
 *   From ana@example.com
 *   Pre-approved: sent                   Change settings
 */
import { t } from "@lingui/core/macro";
import type { HeldView } from "@/core/chat/store";

/** How long a line stays once its action ended, by how it ended. */
export const SHOWN_MS = { sent: 12_000, ended: 6_000 } as const;

const doing = (kind: string): string => {
  switch (kind) {
    case "send":
      return t`Sending email`;
    case "event":
      return t`Adding an event`;
    case "delete":
      return t`Deleting`;
    case "share":
      return t({ message: "Sharing", context: "what your Sylo is doing" });
    case "purchase":
      return t`Paying`;
    case "call":
      return t`Calling`;
    default:
      return t`Acting`;
  }
};

const done = (kind: string, account: string | undefined): string => {
  switch (kind) {
    case "send":
      return account === undefined ? t`Pre-approved: sent` : t`Pre-approved: sent from ${account}`;
    case "event":
      return account === undefined ? t`Pre-approved: added` : t`Pre-approved: added from ${account}`;
    case "delete":
      return account === undefined ? t`Pre-approved: deleted` : t`Pre-approved: deleted from ${account}`;
    case "share":
      return account === undefined ? t`Pre-approved: shared` : t`Pre-approved: shared from ${account}`;
    case "purchase":
      return account === undefined ? t`Pre-approved: paid` : t`Pre-approved: paid from ${account}`;
    case "call":
      return account === undefined ? t`Pre-approved: placed` : t`Pre-approved: placed from ${account}`;
    default:
      return account === undefined ? t`Pre-approved: done` : t`Pre-approved: done from ${account}`;
  }
};

/** The seconds left before it goes, never below 0. */
export function secondsLeft(held: Pick<HeldView, "until">, now: number): number {
  return Math.max(0, Math.ceil((held.until - now) / 1000));
}

/** Which account it goes from, said under the line: an address is never broken across lines. */
export function heldFrom(held: HeldView): string | undefined {
  return held.words === undefined ? undefined : t`From ${{ account: held.words.account }}`;
}

/** The line's words for `held` at `now`, the account said apart (`heldFrom`). */
export function heldWords(held: HeldView, now: number): string {
  return wordsOf(held, now, undefined);
}

/** The whole line as one sentence, the account in it: what a screen reader hears. */
export function heldSaid(held: HeldView, now: number): string {
  return wordsOf(held, now, held.words?.account);
}

function wordsOf(held: HeldView, now: number, account: string | undefined): string {
  const kind = held.words?.kind ?? "app";
  switch (held.state) {
    case "holding": {
      const left = secondsLeft(held, now);
      const what = doing(kind);
      if (account === undefined) return left > 0 ? t`${what} in ${left} s` : t`${what} now`;
      return left > 0 ? t`${what} from ${account} in ${left} s` : t`${what} from ${account} now`;
    }
    case "sent":
      if (held.outcome === "failed")
        return account === undefined ? t`Pre-approved, but it didn’t go through` : t`Pre-approved, but it didn’t go through from ${account}`;
      if (held.outcome === "interrupted") {
        return account === undefined ? t`Pre-approved: it may not have gone through` : t`Pre-approved: it may not have gone through from ${account}`;
      }
      return done(kind, account);
    case "cancelled":
      return t`Cancelled: nothing was sent`;
    case "stopped":
      return t`Stopped: nothing was sent`;
  }
}
