// What the one in-app card says before the system's prompt, in the person's words. It names your Sylo as the person does, and says what
// they will hear about, in the moment they are in.
import { t } from "@lingui/core/macro";
import type { Moment } from "./offer-moments.ts";

export const offerTurnOn = (): string => t`Turn on`;
export const offerNotNow = (): string => t`Not now`;

/**
 * The card's sentence for a moment. "When this is done" is said while the work it means is going on; once it has answered, nothing is "this" any more,
 * so the line speaks of what comes next.
 */
export function offerLine(moment: Moment, name: string, answered = false): string {
  if (moment === "needs") {
    return t`Turn on notifications so ${name} can tell you when something needs you.`;
  }
  return answered
    ? t`Turn on notifications so ${name} can tell you when something is done.`
    : t`Turn on notifications so ${name} can tell you when this is done.`;
}

/**
 * Whether the card has nothing left to offer: the phone says the person already chose, from the card or from its settings. The card then goes, whatever
 * it was showing; `unknown` (not read yet) and `undetermined` leave it be.
 */
export function offerIsMoot(permission: "unknown" | "undetermined" | "granted" | "denied"): boolean {
  return permission === "granted" || permission === "denied";
}

/**
 * What the Settings row says and tells a screen reader, by what a press does (settings-row.ts `rowPress`): the line and the hint both follow the
 * press, so neither promises the phone's settings while the tap would still ask.
 */
export function notificationsRowWords(press: "ask" | "settings"): { readonly line: string; readonly hint: string } {
  return press === "ask"
    ? { line: t`Tap to allow notifications`, hint: t`Asks your phone to allow notifications` }
    : { line: t`Allow them in your phone’s settings`, hint: t`Opens your phone’s settings` };
}
