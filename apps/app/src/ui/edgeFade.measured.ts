/**
 * The bar the header fade is held to, as measured (tests only; the app never imports this). The source is one screenshot of a chat
 * (a message scrolled up under the avatar and the name pill, 1000 px wide, dark): for each line of text, its peak luminance against the page behind it
 * (the bubble's, where it sits in one), as a share of a full-strength line's. `at` is the line's depth down the fade, 0 the window's top and 1 where
 * the fade has ended (24 px under the name pill's foot, y = 112). `shows` is how much of the message shows: 1 minus the page's colour laid over it.
 *
 * Sampled down the column at a text-free x (the page and the bubble's own colour, which rise from 24 to 29 of 255 over the same fade, so the bubble fades
 * with the text) and along each line's peak. Lines: y 3 (the first, cut off by the window: a lower bound), 24, 46, 76, 96, and 116 (full).
 */
export const MEASURED_SHOWS: readonly { at: number; shows: number }[] = [
  { at: 0.027, shows: 0.08 },
  { at: 0.214, shows: 0.256 },
  { at: 0.41, shows: 0.455 },
  { at: 0.68, shows: 0.776 },
  { at: 0.857, shows: 0.93 },
  { at: 1, shows: 1 },
];

/** How much more of the message than measured may show at the same depth: nothing but rounding (the fade is never less faded than measured). */
export const SHOWS_OVER_TOLERANCE = 0.02;
/** How much less may show than measured: a fade that hides more than this is on its way to a band. */
export const SHOWS_UNDER_TOLERANCE = 0.12;

/**
 * A phone chat under the status bar, measured from a screenshot (the text column left of the avatar, row by row): no ink at all shows under the
 * clock row (y 0 to 33), and the first line below it shows about 9%, then 17%, 28%, 44% and 57% down the header. So the chat holds a strip (the status bar's
 * height) where nothing of a message shows, and begins to ease at its foot: the same ramp as above, measured from the strip's foot. The most of a line that
 * may show anywhere in the strip is none: not a ghost of a few percent either (a 4% line was still legible beside the clock at 1:1), so it is exactly the page.
 */
export const PHONE_STRIP_SHOWS = 0;
