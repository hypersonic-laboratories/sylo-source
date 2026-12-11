/** What the bar clears at the bottom (pure; see gesture-inset.ts). */

/**
 * The tallest strip the system's home gesture can ask the bar to stand on (dp): the Pixel's 32. The handle the system draws lives inside it, so a bar whose
 * edge is at the strip's top sits just over the handle; a window that reports more (a maker's own gesture zone, or a navigation bar's inset left standing
 * while its buttons are hidden) is not a taller handle, and standing on that left about 60 dp of nothing under the bar on one phone.
 */
export const GESTURE_STRIP_MAX = 32;

/**
 * The bottom the bar clears (dp, whole numbers so a pixel is never split), from the safe area, the home-gesture strip and the tappable bar the system draws.
 * - Buttons drawn there (three-button navigation, a tablet's taskbar; `buttons` above 0): they take touches, so the bar clears them whole.
 * - No buttons (`buttons` 0), or no word on it but a strip (`buttons` -1, an older binary or Android): the system's gesture is all that is down there. The bar
 *   stands on the safe area, raised to the strip where that is taller, and never above GESTURE_STRIP_MAX.
 * - Neither (iOS, the web, three-button navigation on a binary that cannot say): the safe area alone.
 */
export function barBottom(safeBottom: number, gestureBottom: number, buttonsBottom = -1): number {
  const strip = Math.ceil(gestureBottom);
  if (buttonsBottom > 0) return Math.max(safeBottom, Math.ceil(buttonsBottom));
  if (buttonsBottom === 0 || strip > 0) return Math.min(Math.max(safeBottom, strip), GESTURE_STRIP_MAX);
  return safeBottom;
}
