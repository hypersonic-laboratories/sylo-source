/**
 * The list's motion while the keyboard moves. The chat column's bottom edge rises with the keyboard (./KeyboardColumn.tsx), which shortens the list, so
 * a list pinned to its end (the spring idle, no finger on it) is scrolled with the keyboard's room, frame by frame on the UI thread, and its last row
 * rides on the composer. A frame lost there leaves nothing under the composer at rest: the list is brought to its end again once the keyboard settles
 * (Transcript.tsx `settledAtEnd`).
 *
 * It follows any keyboard while the transcript is mounted, one raised over it included (a sheet's field); only the scroll is gated on the chat being in front.
 */
import { useCallback, useEffect, useLayoutEffect } from "react";
import { KeyboardController, useKeyboardHandler } from "react-native-keyboard-controller";
import type Animated from "react-native-reanimated";
import { type AnimatedRef, scrollTo, useScrollOffset, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { followTarget, keyboardRoom } from "./keyboard-room";
import { mover, PROBE } from "./send-probe";
import { followerState, noteWrite } from "./useEndFollower";

/**
 * `offset`: what the composer already clears under it (the tab bar's room). `listKey`: a new list is a new scroll view, at 0 until it scrolls. `inFront`:
 * the chat is the screen in front; a keyboard raised over it (the live browser, a document) moves nothing here. `riding`: true while the list rides the
 * keyboard (this hook is the one writer of its scroll, frame by frame): the reading place holds nothing meanwhile.
 */
/** Sample builds: what the ride did, so a pin that comes back can be traced to it (`IMF M keyboard ride ...`). */
const rideNote = (what: string) => mover("keyboard ride", what);

/**
 * The ride yields when the pin is off: it wrote from where the list stood when the keyboard began, so a person's scroll that landed since (the pin breaks on the UI
 * thread, in the frame of it) would be written over by its next frame, and the list taken to the end under them (pinwin-0.8: a notch 0.8 s after a send, taken back 100 to
 * 350 ms later when the keyboard that the send hides came to rest, the ride's last write). Like the spring and the plain follow, it reads the pin in the frame it writes.
 */
function taken(): boolean {
  "worklet";
  return followerState.pinned.get() === 0;
}

export function useKeyboardRide(
  scrollRef: AnimatedRef<Animated.ScrollView>,
  offset: number,
  listKey: string,
  inFront: boolean,
  riding?: { current: boolean },
): void {
  const ride = useCallback(
    (on: boolean) => {
      if (riding) riding.current = on;
    },
    [riding],
  );
  const y = useScrollOffset(scrollRef);
  useLayoutEffect(() => {
    y.set(0);
  }, [y, listKey]);
  const front = useSharedValue(inFront);
  useEffect(() => {
    front.set(inFront);
  }, [front, inFront]);
  // the keyboard's height in its last frame of motion, and where this motion began (`on`: the list follows it)
  const last = useSharedValue(KeyboardController.isVisible() ? KeyboardController.state().height : 0);
  const lastProgress = useSharedValue(KeyboardController.isVisible() ? 1 : 0);
  const start = useSharedValue({ y: 0, room: 0, on: false });
  useKeyboardHandler(
    {
      onStart: () => {
        "worklet";
        const on =
          front.get() &&
          followerState.pinned.get() === 1 &&
          followerState.touch.get() === 0 &&
          followerState.active.get() === 0 &&
          followerState.window.get() === 0;
        if (on) {
          scheduleOnRN(ride, true);
          if (PROBE) scheduleOnRN(rideNote, `start y=${Math.round(y.get())}`);
        }
        start.set({ y: y.get(), room: keyboardRoom(last.get(), offset, lastProgress.get()), on });
      },
      onMove: (e) => {
        "worklet";
        last.set(e.height);
        lastProgress.set(e.progress);
        const s = start.get();
        if (!s.on) return;
        if (taken()) {
          // the person has the list: the ride lets go where it is and writes nothing more
          start.set({ ...s, on: false });
          scheduleOnRN(ride, false);
          if (PROBE) scheduleOnRN(rideNote, `yield (pin off) h=${Math.round(e.height)}`);
          return;
        }
        const to = followTarget(s, keyboardRoom(e.height, offset, e.progress));
        // its scroll events at the offsets it aims at are the app's own landing (./end-follow.ts AppWrites): no step, no rise
        noteWrite(y.get(), to);
        scrollTo(scrollRef, 0, to, false);
        // the follower's commit view moves with it, so the scroll reaches the screen in this frame (./FollowCommit.tsx)
        followerState.tick.set(followerState.tick.get() === 0 ? 1 : 0);
      },
      // a finger dragging the keyboard down holds the list itself
      onInteractive: (e) => {
        "worklet";
        last.set(e.height);
        lastProgress.set(e.progress);
      },
      onEnd: (e) => {
        "worklet";
        scheduleOnRN(ride, false);
        last.set(e.height);
        lastProgress.set(e.progress);
        const s = start.get();
        if (!s.on) return;
        if (taken()) {
          start.set({ ...s, on: false });
          if (PROBE) scheduleOnRN(rideNote, `yield at end (pin off) h=${Math.round(e.height)}`);
          return;
        }
        const to = followTarget(s, keyboardRoom(e.height, offset, e.progress));
        // its scroll events at the offsets it aims at are the app's own landing (./end-follow.ts AppWrites): no step, no rise
        noteWrite(y.get(), to);
        scrollTo(scrollRef, 0, to, false);
        if (PROBE) scheduleOnRN(rideNote, `end write to=${Math.round(to)}`);
        followerState.tick.set(followerState.tick.get() === 0 ? 1 : 0);
        start.set({ ...s, on: false });
      },
    },
    [offset, ride],
  );
}
