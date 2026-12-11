import { Platform, type ViewStyle } from "react-native";

/**
 * The web's "⋯" sits on a bubble's end corner, 22 pt over its edge (30 pt wide, 8 pt out), so a short bubble's last letter lay under it. The bubble's words keep clear of it:
 * the end padding of a bubble is 30 pt on the web, which leaves 8 pt between its last letter and the button.
 */
export const MORE_GUTTER = 16;

/** The padding that keeps a bubble's own words (the face's 14 pt is already there) clear of the web's "⋯". */
export const moreClear: ViewStyle | undefined = Platform.OS === "web" ? { paddingEnd: 14 + MORE_GUTTER } : undefined;
