/** The smallest touch target (dp). */
export const TARGET = 48;

const centred = { alignItems: "center", justifyContent: "center" } as const;
/**
 * The touch targets are 48 dp in the layout itself, with room of their own: an ancestor clips a view that overhangs it (negative margins made the Android bounds 34 dp),
 * so the strip's padding is given up to the line and the track and the notes pull back what the line adds.
 */
export const hit = {
  tryAgain: { minHeight: TARGET, minWidth: TARGET, ...centred },
  dismiss: { width: TARGET, height: TARGET, ...centred },
  // a fixed height, like Dismiss: a Cancel with only a minimum measured 44 dp on a device
  cancel: { height: TARGET, minWidth: TARGET, ...centred, marginEnd: 14 },
} as const;

/**
 * An in-progress job's height is its 48 dp line and nothing else: the bar sits inside the line's own box (absolute, over its free bottom 4 dp) and no negative margin
 * pulls the next job up. A negative margin on an in-flow bar made the job 44 dp tall, and Android clips a child's bounds to its parent's, so Cancel read 44 dp.
 */
export const progress = {
  trackBottom: TARGET - 14 - 20 - 6 - 4,
  nextJob: { marginTop: 0 },
} as const;

/** What the strip draws around them, the old 14 dp padding and 6 and 10 dp gaps kept in place: the line is 28 dp taller than its 20 dp text. */
export const strip = { pad: 14, lineExtra: TARGET - 20, belowLine: 6, betweenJobs: 10 } as const;
