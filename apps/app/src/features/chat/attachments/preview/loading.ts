/** What a file's page shows while the file comes: how far along, and not before it would be seen as more than a flicker. */

/** A file that arrives within this is drawn with nothing in its place: a placeholder that shows for a frame and goes reads as a flash. */
export const SETTLE_MS = 150;

/** How far along a read is, 0 to 1, or undefined while its size is not known (its parts or bytes, of the whole). */
export function fractionOf(got: number, of: number): number | undefined {
  if (!Number.isFinite(got) || !Number.isFinite(of) || of <= 0) return undefined;
  return Math.min(1, Math.max(0, got / of));
}

/** The least of the bar that shows once the file's size is known, so the first part is not an empty track (as an upload's chip: ../progress.ts). */
export const BAR_FLOOR = 0.04;

/** The bar's fill, 0 to 1, from how far along the read is. */
export const barFill = (fraction: number): number => Math.min(1, Math.max(BAR_FLOOR, fraction));

/** The percent a screen reader and the line under the bar say. */
export const percentOf = (fraction: number): number => Math.round(Math.min(1, Math.max(0, fraction)) * 100);
