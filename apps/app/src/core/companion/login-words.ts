// What a browser's sign-in page says of the login that just ended there, written on this browser from how it ended (core/companion), never
// from text a server sent. A log-out the person made here says nothing: they know.
import { t } from "@lingui/core/macro";
import type { CompanionEnd } from "./companion-core.ts";

/** The sentence for a login that ended as `end` says, or none for the person's own log-out. */
export function loginEndLine(end: CompanionEnd | undefined): string | undefined {
  switch (end?.reason) {
    case undefined:
    case "signed_out":
      return undefined;
    case "ended":
      return t`You were logged out from another of your devices. To come back, log in again.`;
    case "expired":
      return t`This login's time ran out. Log in again to go on.`;
    case "removed":
      // a rotation ends every browser's login the same way (backend API spec, rule 198), and a browser holds no key to tell the two apart
      return t`You were logged out: the device that let this browser in was removed, or “Remove and lock out” was used on your account. Log in again from a device that's on your account.`;
    case "refused":
      return t`This login stopped working, so you were logged out. Log in again.`;
    case "lost":
      return t`This browser dropped its login, as it does when its disk is full or its site data is cleared. Log in again.`;
  }
}
