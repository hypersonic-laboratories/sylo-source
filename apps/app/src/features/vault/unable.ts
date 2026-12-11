import { t } from "@lingui/core/macro";
/**
 * What a device that can't confirm it's the person (no screen lock or passcode set, a browser with no passkey) says about it: what it
 * means, and the next step, in the words of its own kind of lock. One place, so the chat's request card and the Vault's forms agree.
 */
export type Platform3 = "ios" | "android" | "web" | "desktop";

/** The next step: what to set up on this device, or where else to do it. `again` is the form that was open: "try again" for "ask again". */
export function unableNext(os: Platform3 | undefined, again = false): string {
  switch (os) {
    case "ios":
      return again ? t`Set a passcode in Settings and try again, or use another device.` : t`Set a passcode in Settings and ask again, or use another device.`;
    case "android":
      return again
        ? t`Set a screen lock in Settings and try again, or use another device.`
        : t`Set a screen lock in Settings and ask again, or use another device.`;
    case "desktop":
      return again
        ? t`Set up Touch ID, Windows Hello or a password on this computer and try again, or use another device.`
        : t`Set up Touch ID, Windows Hello or a password on this computer and ask again, or use another device.`;
    default:
      return again
        ? t`Use a browser with a passkey or screen lock set up and try again, or use another device.`
        : t`Use a browser with a passkey or screen lock set up and ask again, or use another device.`;
  }
}

/** The same for a form that was open: "ask again" is "try again". */
export function unableToSave(os: Platform3 | undefined): string {
  const next = unableNext(os, true);
  return t`This device can’t confirm it’s you, so nothing was saved. ${next}`;
}

/** The words for a device check that did not pass, so a save never ends in silence: what happened, and that nothing was kept or lost. */
export function checkNotice(result: "failed" | "cancelled" | "unable", os: Platform3 | undefined): string {
  switch (result) {
    case "cancelled":
      return t`Not saved. The check was cancelled or timed out. Your details are still here.`;
    case "failed":
      return t`Couldn’t check that it’s you, so nothing was saved. Try again.`;
    case "unable":
      return unableToSave(os);
  }
}
