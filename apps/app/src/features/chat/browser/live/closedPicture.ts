/**
 * What a closed task's live view shows of its page: the best picture held, never an empty "The browser has closed." box while any picture is held.
 *
 *   const view = closedPicture({ held, thumb, asking });     // { small?, full? } | "waiting" | "none"
 *   const shown = view === "waiting" || view === "none" ? undefined : shownPicture(view, loadedAt);
 *   const { domain, path } = splitUrl(captionUrl(shown?.host, session.url));
 *
 * - The full still (features/sylo/taskStills.ts) is the picture. The small one the Computers tab already has (taskThumbs.ts) is a quarter its width and
 *   reads as a blur beside it, so it stands in only once the full one has been waited for (`standIn`: STAND_IN_MS after the ask went out, longer
 *   for a browser that closed under the person's eyes, whose last page is still being taken). An early "none" does not shorten that wait.
 * - Waiting: an ask is out or a stand-in is not due yet, so the box stays plain with no words. None: nothing is held and nothing is coming, so the words show.
 * - The caption is the host the shown picture was taken on, so a picture and what it is captioned never disagree; a small still, or one with no host, has no say.
 */
import { MAX_THUMB_WIDTH } from "@sylo/protocol/client/thumbs";

import type { StillAnswer } from "@/features/sylo/taskStills";

/** A picture to draw: its address, the host it was taken on ("" when unknown), when, and its size in pixels. */
export type Picture = { readonly uri: string; readonly host: string; readonly at: number; readonly w: number; readonly h: number };

/** The pictures held for a closed task: the full still, the small one, or both. */
export type ClosedPictures = { readonly full?: Picture; readonly small?: Picture };

export function closedPicture({
  held,
  thumb,
  asking,
  standIn,
  stood = false,
}: {
  /** The page still held, or "none" when your Sylo said it has none. */
  held: StillAnswer | undefined;
  /** The small still held for the task, with its size and time. */
  thumb: { readonly uri: string; readonly at: number; readonly w: number; readonly h: number } | undefined;
  /** Whether an ask for the page still is out and waited for. */
  asking: boolean;
  /** Whether the small still may be drawn in place of the full one: the wait for it is over. */
  standIn: boolean;
  /** Whether the small one is already on screen: it then stays under the full one until that has loaded, so the box is never empty between them. */
  stood?: boolean;
}): ClosedPictures | "waiting" | "none" {
  // a page still of the small size (the one the end took first, which a device that asked while the task worked is sent before the full one) is a
  // stand-in like the thumb, with the host it was taken on; only one wider than that is the picture
  const full: Picture | undefined = holdsFull(held) ? held : undefined;
  const heldSmall: Picture | undefined = held === undefined || held === "none" || holdsFull(held) ? undefined : held;
  const small: Picture | undefined = heldSmall ?? (thumb === undefined ? undefined : { ...thumb, host: "" });
  // the small one stands in only once the wait for the full one is over: an early "none" is no sooner final than the end it was asked at (a task that
  // has just ended answers "none" until its page is kept), and a small page still is the first of two
  const standing = small !== undefined && standIn && (full === undefined || stood) ? small : undefined;
  if (full !== undefined || standing !== undefined) {
    return { ...(full === undefined ? {} : { full }), ...(standing === undefined ? {} : { small: standing }) };
  }
  if (!standIn) {
    return asking || held !== undefined || small !== undefined ? "waiting" : "none";
  }
  return asking ? "waiting" : "none";
}

/** Whether the held answer is a page still at near full size, which says the task's end has kept its last page (a small one says only that it began to). */
export function holdsFull(held: StillAnswer | undefined): held is Exclude<StillAnswer, "none"> {
  return held !== undefined && held !== "none" && held.w > MAX_THUMB_WIDTH;
}

/** How long a screen waits for the full still before the small one stands in, and how long after a browser closed in front of the person. */
export const STAND_IN_MS = 900;
export const STAND_IN_AFTER_CLOSE_MS = 4500;

/** When the small still may stand in: after `STAND_IN_MS` of the screen, or `STAND_IN_AFTER_CLOSE_MS` after the browser closed, whichever is later. */
export function standInAt({ since, closedAt }: { since: number; closedAt: number | undefined }): number {
  return Math.max(since + STAND_IN_MS, closedAt === undefined ? 0 : closedAt + STAND_IN_AFTER_CLOSE_MS);
}

/**
 * The picture to lay the box out by and show on top: the full still once it has loaded (`loadedAt` is its `at`), or when there is no small one to keep
 * on screen meanwhile; otherwise the small one.
 */
export function shownPicture(pictures: ClosedPictures, loadedAt: number | undefined): Picture {
  const { full, small } = pictures;
  if (full !== undefined && (small === undefined || loadedAt === full.at)) return full;
  return small ?? (full as Picture);
}

/** The address the closed screen captions: the host the shown picture was taken on when it names one, else the task's own last address. */
export function captionUrl(host: string | undefined, sessionUrl: string): string {
  return host !== undefined && host !== "" ? host : sessionUrl;
}
