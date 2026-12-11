// What a person reads when this phone can't reach their Sylo yet for how it was set up: every line here, for the screens to set as they like.
import { t } from "@lingui/core/macro";
import type { NoCredentialsReason } from "../chat/connection.ts";

/** On the sign-in screen the app sent the person back to: this phone has its keys now, and one more sign-in starts the account on it. */
export const signInAgainLine = (): string => t`This phone is ready now. Sign in once more to finish setting it up.`;

/** Why the chat can't reach your Sylo, for a reason the person can see or act on. */
export function setupLine(reason: NoCredentialsReason): string {
  switch (reason) {
    case "signed_out":
      return t`You're signed out.`;
    case "no_account":
      return t`This device isn't set up for your Sylo yet.`;
    case "sign_in_again":
      return t`Sign in once more to finish setting up this phone.`;
    case "no_screen_lock":
      return t`Set a screen lock on this phone (a passcode, PIN or pattern), then open the app again to finish setting it up.`;
    case "no_secure_hardware":
      return t`This phone can't keep Sylo's keys in secure hardware. Sylo needs a phone with Android 12 or later.`;
    case "no_keys":
      return t`This device couldn't make the keys that keep your Sylo private, so it can't be set up yet.`;
  }
}
