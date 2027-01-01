// Pure, no imports: node tests load it by relative path.
/**
 * Whether a page under (onboarding) is one the person has no business on any more: where the app opens is Chat, so the walk is over and
 * every step of it is behind them. The web's Back (and a typed address or a reload) can still reach one, since a browser's history keeps
 * what a replace swapped out and can't be erased; the layout sends them on to Chat with a replace instead, so Back lands on Chat or leaves
 * the site, never on a step again ("Hold me" under a finished Chat). A dev state (`?state=`) is the exception: it opens a screen to look at it.
 */
export function walkIsBehind(page: string | undefined, opens: string, devState: boolean, openFor: OpenFor = "walk"): boolean {
  if (openFor === "move" && page === "where") return false;
  return page !== undefined && opens === "/chat" && !devState;
}

/**
 * Whether the egg page is one the person already went on from: the egg was neither due nor hatched on this device when the page came into view
 * (state/onboarding.ts `leftEgg` clears it as they go on). Reached again by the web's Back from Make it yours (a browser's history keeps the
 * page Make it yours was pushed from), it would show the egg handed off, its words and Next faded out and Next still pressable, or a fresh egg
 * to hatch again for nothing; the layout sends them on to where the walk is instead. What the egg was when the page came into view, not now:
 * `leftEgg` runs as Next is pressed, a moment before Make it yours is in view, and the hand-off must not be cut short. A dev state is left alone.
 */
export function eggIsBehind(page: string | undefined, eggOnArrival: string | null, devState: boolean): boolean {
  return page === "egg" && eggOnArrival === null && !devState;
}

/**
 * A page of where your Sylo lives reached by the browser's Back once the step was gone on from (from the egg, Back walks into the setup pages pushed
 * before it: Keep it on, Waiting), where Continue would run the move or approve a computer that joined already. The layout sends them on to where
 * the walk is instead. As with the egg, what was true as the page came into view, not now: `leftWhere` runs as the step is settled, a moment before
 * the egg is in view. A move begun from Pod opens these pages after the walk on purpose, and a dev state is left alone.
 */
export function whereIsBehind(page: string | undefined, leftOnArrival: boolean, openFor: OpenFor, devState: boolean): boolean {
  return page === "where" && leftOnArrival && openFor === "walk" && !devState;
}

/** The pages a person may be on while this device still has to join the account: the two ways to join, and signing in, which goes on by itself. */
const WHILE_JOINING: ReadonlySet<string> = new Set(["new-device", "join", "sign-in", "verify"]);

/**
 * Whether a page is past joining on a device that turned out not to be on the account: another device removed it, which it may learn only once the
 * person is on a later step (consent, the egg). No such step can go through from there, so the layout sends them to where joining opens.
 */
export function joinIsDue(page: string | undefined, isJoining: boolean, devState: boolean): boolean {
  return page !== undefined && isJoining && !WHILE_JOINING.has(page) && !devState;
}

/**
 * Why the pages under (onboarding) are open: the walk, or a move to a computer begun from Pod once the walk is over (where/go.ts
 * `moveFromSettings`), which the `where` pages serve and no other step does.
 */
export type OpenFor = "walk" | "move";

/**
 * The pages under (onboarding) the layout decides for: what is on screen, or, while nothing is, the last that was. A redirect draws no stack,
 * so for a moment no page is focused; deciding on "no page" would draw the stack again, which opens on its first screen, whose page turns
 * the redirect back on, and so on with no end ("Maximum update depth exceeded" on an onboarding link opened after the walk). So the last
 * pages seen stand until others are, and a redirect holds until it has left.
 */
export function pagesInView(now: readonly string[], last: readonly string[]): readonly string[] {
  return now.length > 0 ? now : last;
}
