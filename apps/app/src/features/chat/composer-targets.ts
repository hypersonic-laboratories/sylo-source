/**
 * The composer's two round buttons, the "+" at the start of the row and Send (or Stop) at its end: a 34 pt disc drawn inside a 44 pt press box, the least a
 * finger or a pointer is asked to hit (ui/hit-area.ts HIT_TARGET). The press box is the Pressable's own laid-out box, not a `hitSlop`: react-native-web
 * ignores a slop, so a bare 34 pt disc was 34 to a mouse. The box is as tall as the capsule's row, so the row grows by nothing; the disc is the same size and
 * in the same place as when the capsule inset it with a margin.
 */
import { HIT_TARGET } from "../../ui/hit-area";

/** The drawn circle (pt). */
export const DISC = 34;

/** What a disc is inset by inside its press box, each side (pt). */
export const DISC_INSET = (HIT_TARGET - DISC) / 2;

/** The press box (the Pressable's `containerStyle`): HIT_TARGET each way, the disc centred in it. */
export const PRESS_BOX = { width: HIT_TARGET, height: HIT_TARGET, alignItems: "center", justifyContent: "center" } as const;
