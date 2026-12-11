/**
 * A visit to the Mepedia tab, counted so the Featured page can change each time (New: "a different one each visit"). A visit is the stretch
 * the address is under /mepedia: a page opened and left, or a segment chosen, is the same visit; going to another tab and coming back is the next.
 * The count lives for as long as the app runs and starts from the clock, so two launches do not open on the same page.
 */
export type Visits = { count: number; inside: boolean };

/** Whether an address is the Mepedia tab's: its front or anything opened from it. */
export function inMepedia(path: string): boolean {
  return path === "/mepedia" || path.startsWith("/mepedia/");
}

/** The visits after the address `path`: one more when it enters the tab from outside, the same while it moves within. */
export function visitAfter(visits: Visits, path: string): Visits {
  const inside = inMepedia(path);
  return { count: visits.count + (inside && !visits.inside ? 1 : 0), inside };
}

let held: Visits = { count: Math.floor(Date.now() / 60_000) % 1000, inside: false };

/** The visit this address is in; each tab screen that wants the count calls this with its own address. */
export function noteVisit(path: string): number {
  held = visitAfter(held, path);
  return held.count;
}

/** The screen that watches goes away: the next time it comes, the tab was left in between. */
export function leaveVisit(): void {
  held = { ...held, inside: false };
}
