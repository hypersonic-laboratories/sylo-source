// The JS touch report the chat's two sideways swipes share (./swipe-arbitration.ts says why, features/chat/SwipeReply.tsx and ./SideDrawer.tsx read them).
// A touch start reaches JS late when the thread is busy; both swipes run on the UI thread, so each waits for this report instead of racing it.
// The report is about the finger, not about a pan: a pan finalizes when it fails (the sidebar's pan yields to a bubble), while the finger is still down,
// so no pan's lifecycle may clear it. This file is the only writer: the root's and the bubble's JS touch handlers, and `fingerDown` for a new finger.
import { makeMutable } from "react-native-reanimated";

/** 1 once JS has heard the finger land (the chat's root, which hears every touch start after the bubble's own handler in the same dispatch). */
export const touchSeen = makeMutable(0);
/** 1 while a message bubble (or its quote) has the finger: the reply's, not the sidebar's. */
export const onBubble = makeMutable(0);

/**
 * A pan's first touch-down (UI thread): a first pointer is a new finger, so what is left of the last one (its JS end never came, or came late) goes.
 * The gesture handlers run before React Native queues the JS touch start of the same finger, so this never erases the report of the finger it starts.
 */
export function fingerDown(e: { numberOfTouches: number }) {
  "worklet";
  if (e.numberOfTouches > 1) return;
  touchSeen.set(0);
  onBubble.set(0);
}

/** A message bubble (or its quote) has the finger. */
export function bubbleTouched() {
  onBubble.set(1);
}

/** The finger is off the bubble. */
export function bubbleLifted() {
  onBubble.set(0);
}

/** The root's touch handlers: a landing finger is heard, and the report clears when it lifts. */
export const touchReport = {
  onTouchStart: () => touchSeen.set(1),
  onTouchEnd: () => {
    touchSeen.set(0);
    onBubble.set(0);
  },
  onTouchCancel: () => {
    touchSeen.set(0);
    onBubble.set(0);
  },
};
