/**
 * The foreground arbiter: one owner of the top of the screen, so a banner and a sticker's celebration card never overlap. Plain data, so each
 * rule is tested without a screen (./arbiter.test.ts); the host (./BannerHost) asks it and keeps the celebration hold.
 *
 *   suppressedBecause(facts, item)         // why a banner must not show right now, or null
 *   bannerMayStartAt(top)                  // the earliest a banner may begin, or null while a card or a banner is on screen
 *   celebrationHeld(top, queued)           // whether the celebration must wait for a banner (the "banner" hold)
 *
 * - Banner first. The banner is the news, the sticker the reward: when both are due, the banner goes, and the card begins no sooner than 600 ms
 *   after it has gone (dismissed, tapped or timed out). The hold lasts the banner's whole life and those 600 ms.
 * - A card already on show wins: a banner that comes due meanwhile waits until the card is kept and gone, plus 600 ms (and its 20 s drop).
 * - The gap is the same both ways: nothing starts within 600 ms of the other ending.
 * - A banner is suppressed (dropped, never queued) on Tasks, on that task's own page (the row celebrates instead), during a call, in the
 *   background, during onboarding (those moments are the stickers') and under the holds the celebration gate knows (a slide to approve, a hold
 *   to confirm, a menu, an Undo waiting). Its own hold is not one of them.
 */

/** The celebration hold a banner keeps (state/celebration-holds). */
export const BANNER_HOLD = "banner";

/** Nothing starts within this long of the other kind ending. */
export const GAP_MS = 600;

export type BannerFacts = {
  /** The app is in front. */
  readonly foreground: boolean;
  /** The focused route's path ("/things", "/things/<id>", "/chat"). */
  readonly pathname: string;
  readonly call: boolean;
  /** The holds up right now, as the celebration gate reads them. */
  readonly holds: readonly string[];
  /** Onboarding is still going. */
  readonly onboarding: boolean;
};

export type Suppression = "background" | "onboarding" | "call" | "hold" | "tasks" | "task-page";

/** The path as segments, without a query or a trailing slash. */
function segments(pathname: string): string[] {
  return (pathname.split(/[?#]/)[0] ?? "").split("/").filter(Boolean);
}

/** Whether `pathname` is the Tasks list itself. */
export function isTasksList(pathname: string): boolean {
  const [tab, page] = segments(pathname);
  return tab === "things" && page === undefined;
}

/** The id of the task whose page `pathname` is, or null. */
export function taskPageOf(pathname: string): string | null {
  const [tab, id] = segments(pathname);
  if (tab !== "things" || id === undefined) return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/**
 * Why a banner (for `ids`: the tasks it tells) must not show now, or null. The Tasks list suppresses every banner; a task's page only its
 * own (a banner for another task is still news there, and its tap opens that task).
 */
export function suppressedBecause(facts: BannerFacts, ids: readonly string[]): Suppression | null {
  if (!facts.foreground) return "background";
  if (facts.onboarding) return "onboarding";
  if (facts.call) return "call";
  if (facts.holds.some((hold) => hold !== BANNER_HOLD)) return "hold";
  if (isTasksList(facts.pathname)) return "tasks";
  const page = taskPageOf(facts.pathname);
  if (page !== null && ids.includes(page)) return "task-page";
  return null;
}

/** The top of the screen: what is on it, and when each kind last left it. */
export type TopOfScreen = {
  readonly now: number;
  readonly cardShowing: boolean;
  /** When the last celebration card went (ms since the epoch); 0 before any. */
  readonly cardEndedAt: number;
  readonly bannerShowing: boolean;
  /** When the last banner went; 0 before any. */
  readonly bannerEndedAt: number;
};

/**
 * The earliest time the next banner may begin (never before `now`), or null while a card or a banner is on screen: it is asked again when
 * either goes.
 */
export function bannerMayStartAt(top: TopOfScreen): number | null {
  if (top.cardShowing || top.bannerShowing) return null;
  // a clock set back never holds one longer than the gap
  const after = (endedAt: number) => (endedAt > 0 ? Math.min(endedAt, top.now) + GAP_MS : 0);
  return Math.max(top.now, after(top.cardEndedAt), after(top.bannerEndedAt));
}

/** How long until the celebration is let go after a banner went at `endedAt`: the rest of the gap (a clock set back never holds it longer). */
export function releaseAfter(endedAt: number, now: number): number {
  return endedAt > 0 ? Math.max(0, Math.min(endedAt, now) + GAP_MS - now) : 0;
}

/** Whether the celebration must wait for a banner: one is queued, on screen, or went less than the gap ago. */
export function celebrationHeld(top: Pick<TopOfScreen, "now" | "bannerShowing" | "bannerEndedAt">, queued: boolean): boolean {
  return queued || top.bannerShowing || releaseAfter(top.bannerEndedAt, top.now) > 0;
}
