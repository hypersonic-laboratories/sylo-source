// Where a login typed on this phone goes, in the words of this phone's own check of the request's key (never of text the server sent): the card's
// title begins with it, so the first thing a person reads is where the login would go.
import { t } from "@lingui/core/macro";
import type { SignInSource } from "./signin-source.ts";

/** Direction marks and other invisible formatting (Cf), and line characters, which would reorder or break the line around a name. */
const UNSHOWN = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

/** The computer's name as one plain line. */
function plain(text: string): string {
  return text.replaceAll(UNSHOWN, " ").trim().replaceAll(/\s+/g, " ");
}

/**
 * "In your Chrome on <the grant's name>" for a request whose signed key this phone checked, "In Sylo’s browser in the cloud" for a plain key, and
 * nothing for a request this phone refused: it claims no destination it could not check.
 */
export function whereLead(where: SignInSource["where"], refused: SignInSource["refused"]): string | undefined {
  if (where === undefined || refused !== undefined) {
    return undefined;
  }
  if (where.kind === "cloud") {
    return t`In Sylo’s browser in the cloud`;
  }
  const label = where.label === null ? "" : plain(where.label);
  return label === "" ? t`In your Chrome` : t`In your Chrome on ${label}`;
}

/** The card's title: the destination first, then the ask in lower case after it. */
export function signInTitle(ask: string, where: SignInSource["where"], refused: SignInSource["refused"]): string {
  const lead = whereLead(where, refused);
  return lead === undefined ? ask : `${lead}: ${ask.charAt(0).toLowerCase()}${ask.slice(1)}`;
}
