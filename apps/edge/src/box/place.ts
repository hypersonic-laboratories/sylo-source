// Where a browser task's first page opens (the commands spec, rule 268): one pure chooser, fed facts only (ids, counts, booleans, a named `--in`), so no word
// of the person's or of a page can route a task.

/** How many task windows one of their Chromes holds at once; the next task goes to another Chrome, else Sylo's own browser (rule 268). */
export const CHROME_TASKS_AT_ONCE = 4;

/** How long a task waits for their Chrome to come back before it goes on in Sylo's own browser, in milliseconds (rule 268). */
export const CHROME_AWAY_WAIT_MS = 30_000;

/** What `--in` said: `chrome` or a browser's name (their Chrome), `cloud` (Sylo's own), none when it was left out. */
export type PlaceNamed = "chrome" | "cloud" | undefined;

/** Their Chrome as the start finds it: a link that could take the task with the task windows it holds, or why none can. */
export type PlaceChrome =
  | { readonly kind: "link"; readonly open: number }
  /** `none`: not connected; `other_browser`: the one line serves another of their browsers; `declined`: the person closed it on this task; `paused`: the extension is paused or asks for new sites. */
  | { readonly kind: "away"; readonly why: "none" | "other_browser" | "declined" | "paused" };

export interface PlaceFacts {
  readonly named: PlaceNamed;
  /** The task's own start was the person's: their live turn, nothing outside read. */
  readonly startedByPerson: boolean;
  /** The first page can be reached from their computer (not an http page on Sylo's own computer). */
  readonly reachable: boolean;
  readonly chrome: PlaceChrome;
}

export type PlaceBy = "named" | "chrome" | "outside" | "unreachable" | "away" | "full";

/** The first place a start that names none opens in, and why (logged as a word, never a name or an address). First match wins. */
export function pickPlace(facts: PlaceFacts): { readonly place: "chrome" | "cloud"; readonly by: PlaceBy } {
  if (facts.named !== undefined) {
    return { place: facts.named, by: "named" };
  }
  if (!facts.startedByPerson) {
    return { place: "cloud", by: "outside" };
  }
  if (!facts.reachable) {
    return { place: "cloud", by: "unreachable" };
  }
  if (facts.chrome.kind === "away") {
    return { place: "cloud", by: "away" };
  }
  if (facts.chrome.open >= CHROME_TASKS_AT_ONCE) {
    return { place: "cloud", by: "full" };
  }
  return { place: "chrome", by: "chrome" };
}

/**
 * Whether a task whose Chrome went away may go on in Sylo's own browser at its last address (rule 268): never one standing on a page that takes a card or waiting on
 * its pay or sign-in card, and only once each way (`moved`). Facts only.
 */
export function mayGoOnInCloud(facts: { readonly onPayPage: boolean; readonly waitingOnCard: boolean; readonly moved: boolean }): boolean {
  return !facts.onPayPage && !facts.waitingOnCard && !facts.moved;
}
