/**
 * sylo-insets (Android only): two reads of the window's insets, as the system has them now.
 *
 *   SyloInsets?.bottomGesture()      // dp; the strip the system keeps for its home gesture, 0 with three-button navigation
 *   SyloInsets?.bottomButtons?.()    // dp; the tappable bar along the bottom (three-button navigation), 0 with gesture navigation, -1 where unknown
 *   SyloInsets?.ime?.()              // the keyboard: { visible, height (dp) }, or null where the window cannot say
 *
 * src/nav/sylonav/gesture-inset.ts reaches bottomGesture and src/features/chat/KeyboardColumn.tsx reaches ime, never directly elsewhere. null on iOS and the web,
 * and in a binary built before this module existed (the bar then clears the navigation bar's inset alone, as before); `ime` is undefined in a binary built
 * before it was added (the chat column then reads the keyboard-controller, as before).
 */
import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class SyloInsetsModule extends NativeModule {
  /** The bottom system-gesture inset in dp, read from the window now. */
  bottomGesture(): number;
  /** The tappable bar (buttons, a taskbar) along the bottom in dp: 0 where the system draws none, -1 below Android 11 or with no window. Absent in a binary built before it existed. */
  bottomButtons?(): number;
  /** The window's keyboard now, as the system has it; null below Android 11 or with no window. */
  ime(): { visible: boolean; height: number } | null;
}

export const SyloInsets = requireOptionalNativeModule<SyloInsetsModule>("SyloInsets");
