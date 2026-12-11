// What a person reads when their recovery words couldn't be made or saved: every line here, for the screens to set as they like.

import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { RecoveryStatus, SaveProblem } from "./recovery.ts";

/** When this device couldn't make words. */
export const makeProblemLine = (): string => t`Couldn't make words on this device. Try again.`;

/** Where this device has no way to make words (no crypto core, no backend, or no account key here): where they can be made instead. */
export const unavailableLine = (): string =>
  t`You can make your recovery words on another device that's already on your account: open Settings there, then Recovery words.`;

/** Why the words on screen weren't saved, said truly: only a failure to reach the backend asks for the connection to be checked. */
export function saveProblemLine(problem: SaveProblem): string {
  switch (problem) {
    case "network":
      return t`Couldn't save them just now. Check your connection and try again.`;
    case "refused":
      return t`These words weren't saved to your account, so they won't work. Cross them out; you can make new ones later in Settings, then Recovery words.`;
  }
}

/** Asked on new words when an Emergency Kit is saved on this phone: whether the saved Kit takes the new words. */
export const replaceKitLabel = (): string => t`Replace the Emergency Kit saved on this phone with these words`;

/**
 * What happens to the saved Kit when it isn't replaced: once the new words are saved it is removed, since its old words stop working and would only
 * fail as out of date at sign-in, and nothing replaces it (so these words are the only way in until a Kit is saved again).
 */
export function unreplacedKitLine(platform: string): string {
  return platform === "ios"
    ? t`Not replaced: the saved Emergency Kit is removed from this phone and your other Apple devices once these words are saved, because its old words stop working.`
    : t`Not replaced: the saved Emergency Kit is removed from this phone and your Google account's backup once these words are saved, because its old words stop working.`;
}

/** Said when the store couldn't be read, so nobody knows whether a Kit is saved: nothing is asked and nothing is written, and any saved one goes. */
export const unknownKitLine = (): string =>
  t`Couldn't check for an Emergency Kit saved on this phone. Any saved one is removed once these words are saved, because its old words stop working.`;

/** Said when this phone can no longer back up a Kit (the screen lock or Google backup it needs is gone): nothing can replace the saved one, and any saved one goes. */
export const unbackedKitLine = (): string =>
  t`This phone can't keep an Emergency Kit backed up right now. Any Kit saved on it is removed once these words are saved, because its old words stop working.`;

/** Said on "Saved", by what became of the Emergency Kit saved on this phone (core/recovery/new-words.ts). Nothing is said where none was involved. */
export function kitOutcomeLine(kit: "untouched" | "replaced" | "removed" | "swept"): string | null {
  switch (kit) {
    case "untouched":
      return null;
    case "replaced":
      return t`The Emergency Kit saved on this phone has these words now.`;
    case "removed":
      return t`The saved Emergency Kit is removed, because its old words stopped working.`;
    case "swept":
      return t`Any Emergency Kit saved on this phone is removed, because its old words stopped working.`;
  }
}

/**
 * Said on the words, which stay on screen, when the account has the new words and the store would not do what was asked of the saved Kit: it still
 * holds the old words, which no longer work. Done tries again; unticking the box (where there is one) asks for it to be removed instead.
 */
export function kitFailedLine(kit: "replaceFailed" | "removeFailed" | "sweepFailed"): string {
  switch (kit) {
    case "replaceFailed":
      return t`Your new words are saved to your account, but the Emergency Kit saved on this phone couldn't take them. It still holds your old words, which no longer work. Try again, or untick the box to remove it.`;
    case "removeFailed":
      return t`Your new words are saved to your account, but the Emergency Kit saved on this phone couldn't be removed. It holds your old words, which no longer work. Try again.`;
    case "sweepFailed":
      return t`Your new words are saved to your account. Couldn't remove any Emergency Kit saved on this phone; if there is one, it holds your old words, which no longer work. Try again.`;
  }
}

/** The saved Kit's place on the Recovery words page, and the way to remove it. */
export const savedKitLine = (): string => t`An Emergency Kit is saved on this phone.`;
export const removeKitLabel = (): string => t`Remove saved Emergency Kit`;
export const removeKitTitle = (): string => t`Remove the saved Emergency Kit?`;
export const removedKitLine = (): string => t`The saved Emergency Kit is removed.`;
/** Said when the store would not delete it: it is still saved, and the button stays. */
export const removeKitFailedLine = (): string => t`Couldn't remove it. Try again.`;

/** The warning on removing: where it goes from, and that the words themselves are the way back in. */
export function removeKitWarning(platform: string): string {
  return platform === "ios"
    ? t`It is removed from this phone and from your other Apple devices that share it. Your recovery words still work; keep them written down.`
    : t`It is removed from this phone and from your Google account’s backup. Your recovery words still work; keep them written down.`;
}

/** "Oct 9, 2026", the day words were made, as people say it in the language on screen. */
function dayOf(at: number): string {
  return i18n.date(at, { month: "short", day: "numeric", year: "numeric" });
}

/** Settings' page is already titled Recovery words, so only the offer after onboarding (no page title of its own) puts a title on each step. */
const offerTitle = (): string => t`Your recovery words`;

const madeLine = (day: string): string => t`Made ${day}. New words replace these, and the old ones stop working.`;

/** What the first step says: what the words are, when they were made and what new ones do, and what to do with them. */
export function introCopy(
  status: RecoveryStatus,
  isOffer: boolean,
): { readonly title: string | undefined; readonly about: string; readonly made: string | undefined; readonly keep: string } {
  return {
    title: isOffer ? offerTitle() : undefined,
    about: t`24 words that add a device or bring your Sylo back if you lose this one.`,
    made: status.kind === "made" ? madeLine(dayOf(status.at)) : undefined,
    keep: t`You see them once. Write them down and keep them safe: anyone who has them can open your Sylo.`,
  };
}

/** The step that shows the words. */
export function shownCopy(isOffer: boolean): { readonly title: string | undefined; readonly text: string } {
  return isOffer
    ? { title: t`Write these down`, text: t`All 24, in order. You'll need every one to add a device.` }
    : { title: undefined, text: t`Write these down, all 24 in order. You'll need every one to add a device.` };
}

/** The step after the words are saved. */
export function savedCopy(replaced: boolean, isOffer: boolean): { readonly title: string | undefined; readonly text: string } {
  if (isOffer) {
    return {
      title: t`Saved`,
      text: replaced ? t`These are your recovery words now. Any words you made before no longer work.` : t`These are your recovery words now.`,
    };
  }
  return {
    title: undefined,
    text: replaced ? t`Saved. These are your recovery words now. Any words you made before no longer work.` : t`Saved. These are your recovery words now.`,
  };
}
