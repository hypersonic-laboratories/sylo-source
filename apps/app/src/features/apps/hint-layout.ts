/**
 * How the line under Manage apps' tab bar preview ("The tab bar is full. Drive moves to your sidebar.") is laid out, as plain style objects (no React Native,
 * so ./hint-layout.test.ts draws these very objects in a browser at the system's text sizes).
 *
 * One rule, from a measured failure (owner batch 1, Android font scale 1.3: the second line was cropped, "sidebar." not shown): the box takes the height of its
 * words and sets none. A note's words are the text size's to decide, and at 1.3 a one-line note is two lines; a `height` (or a `maxHeight`) on the box is a guess at
 * the launch's size that clips the rest. The box is in the flow and drawn only while there is something to say, so the list below makes room as the note needs it
 * and gives it back when it goes.
 */
export const hintLayout = {
  /** The note's box: as tall as its lines, centred under the bar, a little in from the sheet's edges. */
  box: { alignSelf: "stretch", alignItems: "center", paddingHorizontal: 4, marginTop: 8 },
  /** The words: centred, so a second line sits under the first. */
  text: { textAlign: "center" },
} as const;
