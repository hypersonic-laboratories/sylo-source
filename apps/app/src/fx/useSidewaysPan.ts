/**
 * A sideways table in a chat reply: whose swipe is it?
 *
 * In the chat a message's reply and the sidebar also read a rightward swipe, and the list under the table takes any touch that moves 8 pt up or
 * down, so a plain horizontal scroller there either does nothing or hands the swipe to Reply. This is the same arbitration the document tables
 * use (features/chat/ui/UiTable.tsx): inside the chat's swipe group the table's own pan decides from the first few points, by the angle
 * (features/sidechats/swipe-arbitration `tableSwipeIntent`): within 35 degrees of level and room to go that way, the table takes the swipe and
 * drives its columns itself (`offset`, applied to the scroller with `scrollTo`); steeper, the chat scrolls; level but at the table's left edge,
 * a rightward swipe is the reply's or the sidebar's as everywhere else (features/sidechats/table-hold: the reply and the sidebar stand aside
 * while the finger is on a table that can still scroll back). Outside the swipe group (the web, a message page) the scroller is native.
 */
import { GestureStateManager, State, usePanGesture } from "react-native-gesture-handler";
import type Animated from "react-native-reanimated";
import { cancelAnimation, scrollTo, useAnimatedReaction, useAnimatedRef, useSharedValue, withDecay, withTiming } from "react-native-reanimated";

import { useInSwipeGroup } from "../features/chat/SwipeReply";
import { tableSwipeIntent } from "../features/sidechats/swipe-arbitration";
import { tableHolds, tableLetGo, tableTouch } from "../features/sidechats/table-hold";
import { SNAP_FLICK, snapTarget, tableFollow } from "./tableShape";

/** `step`: a strip of cards that settles on a card when the finger lifts (a flick moves one); `initial`: where the scroller starts (pt). Else it glides to a stop. */
export function useSidewaysPan({ step = 0, initial = 0 }: { step?: number; initial?: number } = {}) {
  const grouped = useInSwipeGroup();
  const scroller = useAnimatedRef<Animated.ScrollView>();
  // where the columns are on the UI thread, and how far they can go
  const offset = useSharedValue(initial);
  const farthest = useSharedValue(0);
  const startAt = useSharedValue(0);
  const downX = useSharedValue(0);
  const downY = useSharedValue(0);
  useAnimatedReaction(
    () => offset.get(),
    (x, was) => {
      if (grouped && x !== was && farthest.get() > 0) scrollTo(scroller, x, 0, false);
    },
    [grouped],
  );
  // The columns follow the finger from where it first went down, read off each touch sample (a quick flick sends few samples, and the last
  // is the one that carries it far).
  const follow = (x: number) => {
    "worklet";
    offset.set(tableFollow(startAt.get(), farthest.get(), x - downX.get()));
  };
  const pan = usePanGesture({
    enabled: grouped,
    manualActivation: true,
    maxPointers: 1,
    onTouchesDown: (e) => {
      "worklet";
      const t = e.allTouches[0];
      if (t) {
        downX.set(t.absoluteX);
        downY.set(t.absoluteY);
      }
      // a finger on a gliding table stops it; a strip's settle on a card is short and is left to finish (a tap on it must not strand it between cards)
      if (step <= 0) cancelAnimation(offset);
      startAt.set(offset.get());
      tableTouch.set(1);
      tableHolds(offset.get(), farthest.get());
    },
    onTouchesMove: (e) => {
      "worklet";
      const t = e.allTouches[0];
      if (!t) return;
      if (e.state === State.ACTIVE) {
        follow(t.absoluteX);
        return;
      }
      tableHolds(offset.get(), farthest.get());
      const intent = tableSwipeIntent(t.absoluteX - downX.get(), t.absoluteY - downY.get(), startAt.get(), farthest.get());
      if (intent === "scroll") {
        GestureStateManager.activate(e.handlerTag);
        follow(t.absoluteX);
      } else if (intent !== "wait") GestureStateManager.fail(e.handlerTag);
    },
    onDeactivate: (e) => {
      "worklet";
      if (step > 0) offset.set(withTiming(snapTarget(startAt.get(), offset.get(), -e.velocityX, step, farthest.get()), { duration: 220 }));
      else offset.set(withDecay({ velocity: -e.velocityX, clamp: [0, farthest.get()], deceleration: 0.997 }));
    },
    // however it ends (it fails at once on a steep swipe, and a failed gesture sees no finger-up): the table lets go of the touch
    onFinalize: () => {
      "worklet";
      tableLetGo();
    },
    onTouchesUp: (e) => {
      "worklet";
      // a flick whose only sample past the first is the finger-up still goes where it went
      const t = e.changedTouches[0];
      if (t && e.state !== State.FAILED && e.state !== State.CANCELLED) {
        if (e.state === State.ACTIVE) follow(t.absoluteX);
        else if (tableSwipeIntent(t.absoluteX - downX.get(), t.absoluteY - downY.get(), startAt.get(), farthest.get()) === "scroll") {
          const to = tableFollow(startAt.get(), farthest.get(), t.absoluteX - downX.get());
          // a strip lands on a card, a flick on the next
          const landed = step > 0 ? snapTarget(startAt.get(), to, to > startAt.get() ? SNAP_FLICK + 1 : -SNAP_FLICK - 1, step, farthest.get()) : to;
          offset.set(withTiming(landed, { duration: 180 }));
        }
      }
      tableLetGo();
    },
  });
  return { grouped, pan, scroller, offset, farthest };
}
