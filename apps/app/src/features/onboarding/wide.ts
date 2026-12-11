/**
 * Onboarding on a wide web window (the founder, on the web build: "it's a phone app warped into a web
 * app, and we can't make it seem like that"): each step is one centred composition, its button under
 * its words, never pinned to the window's bottom edge. Phones, and the web at phone widths, keep the
 * button at the bottom, where a thumb is and where it rides the keyboard.
 *
 *   const wide = useWideStep();
 *   <ScrollView contentContainerStyle={[styles.scroll, wide && WIDE.scroll]}>
 *     <View style={styles.column}>{content}{wide ? <View style={WIDE.under}>{footer}</View> : null}</View>
 *   </ScrollView>
 *   {wide ? null : <View style={styles.footer}>{footer}</View>}
 *
 * A step on WIDE.scroll puts a WideRoom (./WideRoom) over and under its column, so a window too short for the step (the Mac window goes
 * down to 600 pt) holds the column clear of the title row and scrolls the rest, instead of letting it rise under the lights.
 *
 * The phone apps don't change (iOS and Android always take the narrow branch).
 */
import { Platform, useWindowDimensions } from "react-native";

import { layout } from "@/design";

/** True on the web from the medium breakpoint (600): a desktop or tablet window. */
export function useWideStep(): boolean {
  const { width } = useWindowDimensions();
  return Platform.OS === "web" && width >= layout.breakpoints.medium;
}

export const WIDE = {
  /** The scroll view's content on a wide window: the column centred in the window, with air above and below. */
  scroll: { flexGrow: 1, justifyContent: "center", paddingVertical: 24 },
  /** Same, for the steps that open on the companion: it stays in the same place from step to step instead of settling to the middle of whatever is under it. */
  top: { flexGrow: 1, justifyContent: "flex-start", paddingTop: 40, paddingBottom: 24 },
  /** The button under the words: one composition, a clear step apart. */
  under: { marginTop: 32 },
  /** The room under the column on WIDE.scroll, with `roomAbove` over it: the free height in two halves, which centres the column as `scroll` does. */
  roomBelow: { flexGrow: 1 },
} as const;

/**
 * The room over the column on WIDE.scroll (WIDE.roomBelow goes under it). While the step fits, it is half the free height, so the column sits exactly where
 * `scroll` centres it. On a window too short for that, it holds at `least` from the top, counting the room the scroll already keeps over the column
 * (`padded`), and the rest scrolls. In the Mac window `least` is the title row's height, so the column never rises under the lights or the strip the
 * window is dragged by; elsewhere it is 0, which is `scroll`'s centring unchanged.
 */
export function roomAbove(least: number, padded: number): { flexGrow: 1; minHeight: number } {
  return { flexGrow: 1, minHeight: Math.max(0, least - padded) };
}
