/**
 * The tab's small controls are each a real 44 pt box to press. A Pressable's `hitSlop` does this on the phones, but react-native-web ignores
 * it, so a chevron or a line of footnote text was as small as it looked there. The box is the control's own (a minimum width and height,
 * its face centred in it); the face itself is drawn as designed.
 */

/** The least a press is across (pt): the app's `layout.hit`. */
export const TARGET = 44;

/** The box a small control's press has: 44 across, 44 tall, the face in the middle. Spread into `containerStyle`. */
export const TARGET_BOX = { minWidth: TARGET, minHeight: TARGET, alignItems: "center", justifyContent: "center" } as const;

/** The same for a control that sits at the start of its row (a badge): 44 tall, as wide as its face. */
export const TARGET_BOX_START = { minHeight: TARGET, justifyContent: "center", alignSelf: "flex-start" } as const;
