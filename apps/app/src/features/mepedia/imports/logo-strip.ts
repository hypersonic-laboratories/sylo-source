/**
 * How wide one app is in the logo strip (ProviderRow): its ringed logo, or its name under it where that is wider, the same for every app so the strip
 * is even. ui/EvenOptions decides the shape from it: all six on one line when they fit, else full rows (three and three, two and two and two).
 *
 *   [ChatGPT] [Claude] [Gemini] [Muse] [Hermes] [Other]      411 pt, normal text
 *
 *   [ChatGPT] [Claude] [Gemini]                              360 pt, or larger text
 *   [ Muse  ] [Hermes] [ Other]
 *
 * Pure (no React Native), so the shape at each width and text size is tested without a screen.
 */
import { space } from "@/design/tokens";
import { labelWidth } from "@/ui/optionLayout";

/** The logo tile's size. */
export const LOGO = 48;
/** The chosen logo's ring: 3 pt clear of the tile, 2 pt wide. */
export const RING_PAD = 3;
export const RING_WIDTH = 2;
/** The ringed logo's whole width: two logos side by side never overlap below it. */
export const RINGED = LOGO + 2 * (RING_PAD + RING_WIDTH);
/** Between two apps on a line, and between two lines. */
export const STRIP_GAP = space[2];
export const STRIP_ROW_GAP = space[12];
/** A little over the guess of a name's width: the chosen name is semibold, and these names are mostly capitals. */
const NAME_SLACK = 4;

/** One app's width in the strip, its names at `size` pt grown by the person's text size (`scale`): the ringed logo or the widest name, whichever is wider. */
export function logoCellWidth(names: readonly string[], { size, scale }: { readonly size: number; readonly scale: number }): number {
  return Math.max(RINGED, ...names.map((name) => labelWidth(name, { size, scale, chrome: NAME_SLACK })));
}
