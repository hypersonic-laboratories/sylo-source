/**
 * Where in Settings a person was when a row sent them out of it (Data controls → a page in Mepedia). Settings goes as a whole then, so
 * opening it again would start at its first page; with the place kept, it opens on the page they left instead.
 *
 *   keepPlace("/settings/data", Date.now());      // a row that leaves Settings, as it is pressed
 *   const place = takePlace(Date.now());          // Settings, as it opens (app/settings/_layout)
 *
 * - One place, in memory and nowhere else: it names a page of Settings and nothing of a person.
 * - Taken once: the next time Settings opens, whichever page it opens at, the place is let go.
 * - Only for a while (`PLACE_MS`): someone back within minutes is still on the errand that took them out; someone opening Settings later
 *   is starting something else, and gets its first page.
 * - Only a page a row can leave from is ever kept (`SettingsPlace`), so nothing read from an address can be put here.
 */

/** How long a place is kept. */
export const PLACE_MS = 10 * 60_000;

/** The pages of Settings a row leaves from. */
export type SettingsPlace = "/settings/data";

let kept: { place: SettingsPlace; at: number } | undefined;

export function keepPlace(place: SettingsPlace, now: number): void {
  kept = { place, at: now };
}

/** The place kept, if it is still fresh, and no longer: taking it lets it go either way. A clock that ran backwards keeps nothing. */
export function takePlace(now: number): SettingsPlace | undefined {
  const was = kept;
  kept = undefined;
  if (was === undefined) return undefined;
  const age = now - was.at;
  return age >= 0 && age < PLACE_MS ? was.place : undefined;
}
