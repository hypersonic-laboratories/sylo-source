/**
 * What an account's pre-approval section says (Settings → Connectors → an account's Permissions → Pre-approval): whether your Sylo may send
 * through it without asking, for how long, how many a day, and how a change ended. The section (./PreapprovalSection) draws this; nothing
 * here reaches a network.
 *
 *   PRE-APPROVAL
 *   On until Fri 3:00 PM                       up to 20 a day · 3 sent today; renews while you use the app, until Nov 22
 *   Daily limit                          20    Change
 *   Turn off
 */
import { plural, t } from "@lingui/core/macro";
import { DEFAULT_PER_DAY, MAX_PER_DAY, PREAPPROVAL_DAYS } from "@sylo/protocol/client/preapproval";
import type { ConnectorPreapproval, PreapprovalEnd } from "@/features/onboarding/connect/source";
import { i18n } from "@/i18n";

/** The windows the person picks from, in days. */
export const DAYS: readonly number[] = PREAPPROVAL_DAYS;
/** The daily limits the person picks from, 20 first as the default, 100 the most. */
export const LIMITS: readonly number[] = [5, 10, DEFAULT_PER_DAY, 50, MAX_PER_DAY];
export { DEFAULT_PER_DAY };

/** What a pre-approval lets your Sylo do, said before the person sets one up. */
export function aboutWords(name: string): string {
  return t`${name} sends what you ask for from this account without asking you each time. Anything an email, a page or a reply started still asks you.`;
}

/** A window's words: "1 day", "3 days". */
export function daysWords(days: number): string {
  return plural(days, { one: "# day", other: "# days" });
}

/** The prompt of the device's check before it signs: "Confirm it's you to pre-approve what Maple sends from ana@example.com for 3 days". */
export function setUpPrompt(name: string, address: string, days: number): string {
  const window = daysWords(days);
  return t`Confirm it’s you to pre-approve what ${name} sends from ${address} for ${window}`;
}

/** A time as the section says it: the weekday and the time within a week, else the date. */
export function whenWords(at: number, now: number, zone?: string): string {
  const within = at - now < 6 * 24 * 60 * 60_000;
  const options: Intl.DateTimeFormatOptions = within ? { weekday: "short", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" };
  return new Intl.DateTimeFormat(i18n.locale === "en" ? "en-US" : i18n.locale, { ...options, ...(zone === undefined ? {} : { timeZone: zone }) }).format(
    new Date(at),
  );
}

/** The section's head for a pre-approval that holds: its title and the line under it. */
export function onWords(held: ConnectorPreapproval, now: number, zone?: string): { title: string; line: string } {
  const sent = plural(held.used, { one: "# sent today", other: "# sent today" });
  const perDay = held.perDay;
  const until = whenWords(held.exp, now, zone);
  const ceiling = whenWords(held.ceiling, now, zone);
  const line =
    held.exp < held.ceiling
      ? t`Up to ${perDay} a day · ${sent}; renews while you use the app, until ${ceiling}`
      : t`Up to ${perDay} a day · ${sent}; then you set it up again`;
  return { title: t`On until ${until}`, line };
}

/** How a change that didn't go through is said under the section, or undefined for one made. */
export function preapprovalFailure(end: PreapprovalEnd): string | undefined {
  if (end.kind === "done") return undefined;
  switch (end.code) {
    case "cancelled":
    case "not_signed":
      return t`Nothing changed: it wasn’t confirmed on this device.`;
    case "stale":
      return t`Your permissions changed meanwhile. Try again.`;
    case "level_too_low":
      return t`Turn on sending for this account first.`;
    case "not_connected":
      return t`This account needs connecting again first.`;
    default:
      return t`Couldn’t change that just now. Try again in a moment.`;
  }
}

/** Said when a pre-approval this screen showed ended because the account's permissions changed: the person signs again. */
export const ENDED_BY_PERMISSIONS = () => t`Your permissions changed, so the pre-approval ended. Set it up again to keep sending without asking.`;
