/**
 * Where a person was when a button sent them into another tab (Tasks → "Bring it over" → Import memories in Mepedia; Tasks → a starter's
 * message in Chat). Back from there goes home to the page they left, not to the other tab's own page, or out of the app.
 *
 *   keepOrigin("/things/t-abc", Date.now());   // the button, as it is pressed
 *   const origin = takeOrigin(Date.now());     // the page's Back
 *   dropOrigin();                              // the page, as it goes (it was left some other way)
 *
 * One origin for each place that can be left this way (`slot`): a page in another tab ("page", the default), or Chat ("chat").

 * - One place, in memory and nowhere else: it names a page of the Tasks tab and nothing of a person.
 * - Taken once, and only for a while (`ORIGIN_MS`): Back long after the button is a person who has been somewhere else since.
 * - Only an address the Tasks tab owns is ever kept (`isOrigin`), so nothing read from a link can be put here.
 */

/** How long an origin is kept. */
export const ORIGIN_MS = 10 * 60_000;

/** `/things`, or one to-do's page under it: `/things/<id>`. */
const ORIGIN = /^\/things(?:\/[A-Za-z0-9_-]{1,64})?$/;

export function isOrigin(href: string): boolean {
  return ORIGIN.test(href);
}

export type OriginSlot = "page" | "chat";

const kept: Partial<Record<OriginSlot, { href: string; at: number }>> = {};

export function keepOrigin(href: string, now: number, slot: OriginSlot = "page"): void {
  kept[slot] = isOrigin(href) ? { href, at: now } : undefined;
}

/** The origin kept, if it is still fresh, and no longer: taking it lets it go either way. A clock that ran backwards keeps nothing. */
export function takeOrigin(now: number, slot: OriginSlot = "page"): string | undefined {
  const was = kept[slot];
  kept[slot] = undefined;
  if (was === undefined) return undefined;
  const age = now - was.at;
  return age >= 0 && age < ORIGIN_MS ? was.href : undefined;
}

/** Whether an origin is kept right now (a page in this tab was reached from another place), without taking it. */
export function hasOrigin(now: number, slot: OriginSlot = "page"): boolean {
  const was = kept[slot];
  return was !== undefined && now - was.at >= 0 && now - was.at < ORIGIN_MS;
}

export function dropOrigin(slot: OriginSlot = "page"): void {
  kept[slot] = undefined;
}
