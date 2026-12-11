// Who takes a sideways swipe on the chat: a message bubble's reply, or the sidebar. Apart from the screens so the order in which the
// two swipes take hold is tested without a device (features/chat/SwipeReply.tsx and ./SideDrawer.tsx read these same numbers).
//
// The reply swipe is the list's one pan, and it takes hold only once a bubble has reported that the finger went down on it (the bubble's own
// touch start, features/chat/SwipeReply.tsx), so a touch that starts anywhere else (the header, the empty state, the room beside or between
// bubbles, the composer) never gets it and only the sidebar's swipe, attached to the whole chat, takes it. A touch on a bubble reaches both;
// the reply takes hold first (10 pt, against the sidebar's 24) and the sidebar's swipe then gives way.
//
// That order must hold whatever the JS thread is doing. The bubble's touch start reaches JS; the sidebar's pan runs on the UI thread and would
// not wait for it, so a streamed burst that keeps JS 60 ms behind would let a quick swipe cross 24 pt before the bubble said a word. So the
// sidebar's pan takes hold only after the same JS touch report (the chat's root hears every touch start, after the bubble's own: ./touch-report.ts),
// and yields when the report says a bubble has the finger. `replyMay` and `sidebarMove` are the two decisions, read by both pans.

/** The reply swipe: pt to the right before it takes hold, and up or down before it gives way to a scroll. (To the left it is the times' swipe, `panLock`.) */
export const REPLY_PAN = { activateX: 10, failY: 14 } as const;
/** The sidebar's swipe: pt to the right before it takes hold, and up or down before it gives way to a scroll. */
export const SIDEBAR_PAN = { activateX: 24, failY: 12 } as const;

export type SwipeStart = "bubble" | "elsewhere";
export type SwipeOwner = "reply" | "sidebar" | "scroll" | "none";

/**
 * Who owns a finger that went down on `start` and has moved (dx right, dy down) in a straight line. A swipe takes hold when its
 * sideways threshold is crossed before its vertical one; the first to take hold keeps the touch. `replyable` is false for a bubble with
 * nothing to quote yet (still streaming), where the touch falls through to the sidebar.
 */
export function swipeOwner(start: SwipeStart, dx: number, dy: number, replyable = true): SwipeOwner {
  const took = (activateX: number, failY: number) => {
    if (dx < activateX) return Number.POSITIVE_INFINITY;
    // a straight line crosses the sideways line at activateX/dx of the way and the vertical one at failY/|dy|
    const cross = activateX / dx;
    const give = Math.abs(dy) > failY ? failY / Math.abs(dy) : Number.POSITIVE_INFINITY;
    return cross <= give ? cross : Number.POSITIVE_INFINITY;
  };
  const reply = start === "bubble" && replyable ? took(REPLY_PAN.activateX, REPLY_PAN.failY) : Number.POSITIVE_INFINITY;
  const sidebar = took(SIDEBAR_PAN.activateX, SIDEBAR_PAN.failY);
  if (reply === Number.POSITIVE_INFINITY && sidebar === Number.POSITIVE_INFINITY)
    return Math.abs(dy) > Math.min(REPLY_PAN.failY, SIDEBAR_PAN.failY) ? "scroll" : "none";
  return reply <= sidebar ? "reply" : "sidebar";
}

/**
 * Whether the table under the finger owns a sideways swipe: a finger landed on a sideways-scrolling table (`touch`) and that table is
 * scrolled off its start (`away`), so a rightward swipe scrolls it back. At its left edge there is nothing to scroll back and the swipe is
 * the reply's or the sidebar's as ever (./table-hold.ts holds the two flags; UiTable writes them).
 */
export function tableOwnsSwipe(touch: number, away: number): boolean {
  "worklet";
  return touch === 1 && away === 1;
}

/** A swipe on a table is the table's when it is within this slope of level (rise over run: 35 degrees), the chat's when steeper. */
export const TABLE_SWIPE = { slope: 0.7, decideAt: 6 } as const;

/**
 * What a finger that went down on a sideways-scrolling table and has moved (dx right, dy down) is doing, and whose it is: "wait" until it
 * has moved far enough to tell; "scroll" when it is within 35 degrees of level and the table can still go that way (`offset` columns
 * scrolled of `farthest`); "chat" when it is steeper (the chat's own scroll); "edge" when it is level but the table has no room that way,
 * so the swipe is the reply's or the sidebar's as it is anywhere else.
 */
export function tableSwipeIntent(dx: number, dy: number, offset: number, farthest: number): "wait" | "scroll" | "chat" | "edge" {
  "worklet";
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (Math.max(ax, ay) < TABLE_SWIPE.decideAt) return "wait";
  if (ay > ax * TABLE_SWIPE.slope) return "chat";
  const room = dx < 0 ? offset < farthest - 1 : offset > 1;
  return room ? "scroll" : "edge";
}

/**
 * The reply pan, on a move: may it take hold? Only once a bubble has said the finger is on it (`onBubble`), after the same 10 pt to the end
 * (`dx`, already signed so that the end is positive) and still short of the vertical give-way (`dy`).
 */
export function replyMay(onBubble: number, dx: number, dy: number): boolean {
  "worklet";
  return onBubble === 1 && dx >= REPLY_PAN.activateX && Math.abs(dy) < REPLY_PAN.failY;
}

/**
 * The sidebar's pan, on a move: "wait" until the JS touch report for this finger has arrived (`seen`), however far the finger has gone;
 * "yield" once it says a bubble has the finger (the reply is that swipe's, or the table's); else "take" after 24 pt to the right, still short
 * of the vertical give-way, and "wait" before that.
 */
export function sidebarMove(seen: number, onBubble: number, dx: number, dy: number): "wait" | "yield" | "take" {
  "worklet";
  if (seen === 0) return "wait";
  if (onBubble === 1) return "yield";
  return dx >= SIDEBAR_PAN.activateX && Math.abs(dy) < SIDEBAR_PAN.failY ? "take" : "wait";
}

/** The time reveal (swipe to the left): pt of travel before it takes hold, where it is fully out (1:1 to here), and the farthest the rows go. */
export const REVEAL_PAN = { activateX: 10, at: 56, max: 72 } as const;

/** The rows' travel for the finger's travel past the hold: 1:1 to `REVEAL_PAN.at`, then resisting to `REVEAL_PAN.max`. */
export function revealTravel(finger: number): number {
  "worklet";
  if (finger <= 0) return 0;
  if (finger <= REVEAL_PAN.at) return finger;
  return REVEAL_PAN.at + (REVEAL_PAN.max - REVEAL_PAN.at) * (1 - Math.exp(-(finger - REVEAL_PAN.at) / 40));
}

/**
 * What the list's one pan decided from a finger that went down and has moved: still "wait"ing, the "reply" (to the end), the "reveal" (the other way), a vertical
 * "scroll", or "pass" (a swipe to the end from a finger that is not on a bubble: the sidebar's, or a sideways scroller's, never the reply's).
 */
export type PanLock = "wait" | "reply" | "reveal" | "scroll" | "pass";

/**
 * The direction lock of the list's one sideways pan: the first 10 pt of sideways travel decide it, and a vertical start is the scroll's.
 * `dx` is signed so that the end (right, in LTR) is positive, `dy` is down. Up or down by the give-way (14 pt) before the finger has gone 10 pt sideways is
 * the scroll's; once either has been crossed alone the gesture is decided, and it stays what it was decided (the pan keeps the lock, ./../chat/SwipeReply.tsx).
 * To the end it is the reply, and only for a finger that landed on a bubble (`onBubble`: the room beside it is the sidebar's, which is "pass" once the JS touch
 * report (`seen`) says no bubble has the finger); to the other end it is the reveal of every message's time, which has no bubble to wait for but that report.
 * A sideways scroller inside a message is not read here: it has its own pan that the list's pan stands aside for (./table-hold.ts `yieldToTable`).
 * The pan never stays undecided once this knows: "scroll" and "pass" fail it, so the touch goes to whoever else wants it.
 */
export function panLock(onBubble: number, dx: number, dy: number, seen = 1): PanLock {
  "worklet";
  if (Math.abs(dy) >= REPLY_PAN.failY) return "scroll";
  // the times' swipe has no bubble to wait for, so it waits for the JS touch report instead (./touch-report.ts)
  if (dx <= -REVEAL_PAN.activateX) return seen === 1 ? "reveal" : "wait";
  if (dx >= REPLY_PAN.activateX && seen === 1 && onBubble === 0) return "pass";
  return replyMay(onBubble, dx, dy) ? "reply" : "wait";
}
