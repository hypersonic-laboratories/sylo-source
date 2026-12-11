// The sentences of this account's own line (./own-line.ts): what the phone's check shows when it signs the first statement, and what a
// place that signs no line statement says instead of doing it. Kept short: the person is told what to do, never why the line exists.
import { t } from "@lingui/core/macro";

/** What the `biometric` key's check shows when it signs the account's first statement. */
export const recordPrompt = (): string => t`Confirm it's you to finish setting up your account`;

/** Said on a computer or in a browser, where adding this device would need a statement only a phone signs. */
export const addFromPhoneLine = (): string => t`To add this device, approve it in the Sylo app on your phone.`;

/** The same for a removal. */
export const removeFromPhoneLine = (): string => t`To remove this device, use the Sylo app on your phone.`;

/** Said when this device didn't take the line its account's servers served, for an act that needed it: nothing was signed. */
export const lineTroubleLine = (): string =>
  t`This device couldn't confirm your account's record with Sylo's servers, so nothing was changed. Try again later.`;

/**
 * Said when a lock-out this device began can't land because the account got its record meanwhile: the new key is safe, and any other
 * change to the account lets the person lock out again.
 */
export const lockOutStrandedLine = (): string =>
  t`Your account changed while this device was locking out the others, so it couldn't finish. Nothing is lost. Add or remove any device, then lock out again.`;

/** Said of a removal Sylo's servers haven't answered: nothing is removed until they do, and this device keeps asking. */
export const unconfirmedLine = (): string => t`Sylo's servers haven't confirmed this yet, so the device is still on your account. This device keeps trying.`;

/**
 * Said by a build that makes no line statement (its switch is off) on an account that has a line: it can't add or remove a trusted
 * device there, or lock one out. Updating wouldn't help, so it doesn't say to: the phone that set the account up can.
 */
export const cantChangeTrustedLine = (): string => t`This build can't change trusted devices on this account yet. Use the phone that set it up.`;
