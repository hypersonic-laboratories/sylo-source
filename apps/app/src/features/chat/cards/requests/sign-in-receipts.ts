/**
 * What a sign-in card leaves once it is answered: its mark and its words, together (the file's one table, so a failure is never a dash and a
 * success never has "Couldn’t" in it). A lock is a secret handled, a dash is nothing done, the red mark is a fill that did not take.
 */

import { t } from "@lingui/core/macro";
import type { ReceiptSpec } from "../CardShell";

export type SignInOutcome =
  | "saved"
  | "seed"
  | "savedAuto"
  | "seedAuto"
  | "new"
  | "typed"
  | "opened"
  | "yourself"
  | "declined"
  | "held"
  | "failed"
  | "moved"
  | "elsewhere"
  | "ended"
  | "expired";

export function signInReceipts({
  site,
  name,
  field,
  link,
  account,
  another,
}: {
  site: string;
  name: string;
  field: "password" | "code" | "username";
  link?: boolean;
  /** Which login a sign-in made by itself used (its account, masked), known on this device alone: never from the chat's record. */
  account?: string;
  /** "Use another login", where the person has another login at the site to use for next time. */
  another?: () => void;
}): Record<SignInOutcome, ReceiptSpec> {
  const code = field === "code" && link !== true;
  return {
    // the link their mail held, opened in the browser: what was done, not that they are signed in
    opened: { mark: "lock", text: t`Opened the link ${site} emailed you` },
    // what was done, never what the site made of it: a fill types an entry and submits nothing, so none of these says the person is signed in
    saved: { mark: "lock", text: t`Filled your saved login on ${site}` },
    seed: { mark: "lock", text: t`Filled your authenticator code on ${site}` },
    // at Transcendence the person's own device answered with no tap, which they are told after (client protocol, rule 593)
    // it names the account and offers the way to change it for good, so a login picked for the person is never silent
    savedAuto: {
      mark: "lock",
      text:
        account === undefined
          ? t`Filled your saved login on ${site}, as your level allows`
          : t`Filled your saved login for ${account} on ${site}, as your level allows`,
      ...(another === undefined
        ? {}
        : { actions: [{ label: t`Use another login`, hint: t`Chooses which login ${name} uses next time on ${site}`, onPress: another }] }),
    },
    seedAuto: { mark: "lock", text: t`Filled your authenticator code on ${site}, as your level allows` },
    new: { mark: "lock", text: t`Saved your ${site} login to your Vault and filled it in` },
    typed: { mark: "lock", text: code ? t`Entered your code on ${site}` : t`Filled in your login on ${site}` },
    // the person took the browser over, in the live browser or by the time their device's fill arrived
    yourself: { mark: "lock", text: t`You took over on ${site}` },
    declined: { mark: "neutral", text: t`You said not now. ${name} didn’t sign in.` },
    // a "Not now" given with no connection: it stands, and goes through when the connection is back (never the words of an answer waiting)
    held: { mark: "neutral", text: t`Not now. ${name} stops when you’re back online.` },
    failed: {
      mark: "failed",
      text:
        link === true
          ? t`The link from ${site} didn’t open. Sign in yourself.`
          : code
            ? t`The code didn’t fill on ${site}. Enter it yourself.`
            : t`Your login didn’t fill on ${site}. Sign in yourself.`,
    },
    // the box's `changed` before every value went in, or `not_found`: the page went first, so nothing went in (a page that took the whole entry and
    // moved on is `typed`, the box having said so)
    moved: {
      mark: "failed",
      text:
        link === true
          ? t`The page on ${site} moved on before the link opened. Sign in yourself.`
          : code
            ? t`The page on ${site} moved on before your code went in. Enter it yourself.`
            : t`The page on ${site} moved on before your login went in. Sign in yourself.`,
    },
    elsewhere: { mark: "neutral", text: t`Answered on another of your devices` },
    ended: { mark: "neutral", text: t`This sign-in to ${site} ended` },
    expired: { mark: "neutral", text: t`This sign-in to ${site} ran out` },
  };
}

/** A code field with no saved authenticator code: an invitation to type it (never a failure), whichever way the site gave it. */
export const noCodeWords = (site: string) => t`No saved code for ${site}. Type the one from your authenticator app or a text.`;
