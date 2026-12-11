/**
 * The numbers of a post's pictures, from the design: one picture takes the column at its own shape, kept between 3:2 and 2.4:1 (a taller
 * one is cropped to 3:2, centred); two or more are square tiles in a row, 180 pt on a phone where the row runs off the screen's edge (which says "swipe"), and on
 * the wide web they share the column's width so none is hidden where nothing says to scroll.
 */
import type { PictureState } from "./media-store";
import type { FeedPicture } from "./shape";

export const ASPECT_MIN = 1.5;
export const ASPECT_MAX = 2.4;
export const TILE_PHONE = 180;
export const TILE_GAP = 10;
/** The padding at the end of a row that scrolls. */
export const ROW_END = 16;
export const PICTURE_RADIUS = 16;

/**
 * Whether a tile's bone breathes: only while its bytes are on their way. A tile whose picture is not asked for yet (its post is far from the screen) holds still,
 * as does one drawn. A bone that breathed whatever its state ran a UI-thread animation per tile for as long as Feed was mounted, behind every other tab too: on
 * the Xiaomi, 20 view updates a frame and the UI thread near 45% busy after one visit to Feed (perf-audit, xiaomi/exp2).
 */
export const breathes = (state: PictureState | undefined): boolean => state?.status === "loading";

export type PictureLayout = { kind: "single"; aspect: number } | { kind: "share" } | { kind: "row"; tile: number };

/**
 * How many pictures of a post are drawn: those still coming or ready. A picture that is gone or could not be had leaves, and the rest close up.
 * `holdFailed`: a post that is above the screen keeps the place of a picture that could not be had, so it does not close up over the reader's head
 * and move what they are reading; it is asked for again when the post comes back into view (./FeedPictures.tsx).
 */
export function drawn<T extends FeedPicture>(
  media: readonly T[],
  states: readonly (PictureState | undefined)[],
  holdFailed = false,
): { picture: T; state: PictureState | undefined }[] {
  return media
    .map((picture, i) => ({ picture, state: states[i] }))
    .filter(({ state }) => state === undefined || state.status === "loading" || state.status === "ready" || (holdFailed && state.status === "failed"));
}

/**
 * What a post draws where its pictures go: the pictures it draws and their layout, or nothing at all. A post with no picture it can draw (it came
 * with none, or each is gone, could not be had or would not draw) has no picture area: no card, no frame, no blank box. The words close up.
 */
export function pictureArea<T extends FeedPicture>(
  media: readonly T[],
  states: readonly (PictureState | undefined)[],
  wide: boolean,
  holdFailed = false,
): { shown: { picture: T; state: PictureState | undefined }[]; layout: PictureLayout } | null {
  const shown = drawn(media, states, holdFailed);
  const first = shown[0];
  if (first === undefined) return null;
  return { shown, layout: pictureLayout(shown.length, first.picture, wide) };
}

export function pictureLayout(count: number, first: Pick<FeedPicture, "w" | "h">, wide: boolean): PictureLayout {
  if (count <= 1) return { kind: "single", aspect: Math.min(ASPECT_MAX, Math.max(ASPECT_MIN, first.w / first.h)) };
  if (wide) return { kind: "share" };
  return { kind: "row", tile: TILE_PHONE };
}

/**
 * The pages of a post's pictures large: the pictures the post draws (./PictureViewer.tsx), so one that is gone or could not be had is no
 * black page and is not counted, and the page the picture tapped is on (`tapped` is its place among all the post's pictures). A picture
 * tapped that has since left opens the first page.
 */
export function viewerPages<T extends FeedPicture>(
  media: readonly T[],
  states: readonly (PictureState | undefined)[],
  tapped: number,
): { pages: { picture: T; state: PictureState | undefined }[]; start: number } {
  const pages = drawn(media, states);
  const start = pages.findIndex((page) => page.picture === media[tapped]);
  return { pages, start: Math.max(0, start) };
}

/**
 * The page of the large view nearest where its swipe stands, read from each scroll rather than when the swipe settles: the web's scroll
 * views send no "momentum ended", so a count read only then never moved there. Kept between the first page and the last.
 */
export function pageAt(offsetX: number, width: number, count: number): number {
  if (width <= 0 || count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, Math.round(offsetX / width)));
}

/**
 * Where the screen stands over the posts, from the scroll offset `y`, the height of the screen and where each post starts (`undefined` while
 * not laid out): `passed` posts are wholly above the screen, and the posts from `passed` up to `reached` are on it.
 */
export function viewOf(tops: readonly (number | undefined)[], y: number, height: number): { passed: number; reached: number } {
  const at = (i: number): number => tops[i] ?? Number.POSITIVE_INFINITY;
  let passed = 0;
  while (passed < tops.length && at(passed + 1) <= y) passed += 1;
  let reached = passed;
  while (reached < tops.length && at(reached) <= y + height) reached += 1;
  return { passed, reached };
}
