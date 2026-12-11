/**
 * The follower on a phone (the model is ./end-follow.ts): a spring on the UI thread that owns the list's offset while a message is sent. Its frame
 * callback is the thread's only mover in that window.
 *
 * JS only gives it three things: `begin` at the press, `retarget` with the end the list can reach now (sampled each frame of the window, and at every
 * size change), and `finish`. The spring keeps its position and velocity across a retarget.
 */
import { createContext, useEffect, useLayoutEffect, useMemo } from "react";
import { Platform } from "react-native";
import type Animated from "react-native-reanimated";
import { type AnimatedRef, makeMutable, scrollTo, useEvent, useFrameCallback, useScrollOffset, useSharedValue } from "react-native-reanimated";
import { runOnUISync, scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import {
  type AppWrites,
  followFrame,
  gapAtEvent,
  type Latch,
  latchStep,
  lostOffset,
  noWrites,
  type ScrollMemory,
  scrollLatch,
  scrollStart,
  shiftIssued,
  shiftsLeft,
  slackFor,
  taken,
  writeIssued,
  writesAfterBreak,
  writesOfIntent,
  writesTick,
} from "./end-follow";
import { followerHasWork, restStep, wakeStep } from "./frame-gate";
import { PROBE, probe } from "./send-probe";

/** The follower's state. Module-wide: one chat is on screen at a time. */
export const followerState = {
  pos: makeMutable(0),
  vel: makeMutable(0),
  target: makeMutable(0),
  omega: makeMutable(22),
  /** The most the spring moves the thread in one frame (pt; ./end-follow.ts capStep): 0, none. */
  cap: makeMutable(0),
  cut: makeMutable(0),
  /** 1: the spring is moving the thread. */
  active: makeMutable(0),
  /** Where the spring last put the list: the list is there a frame later unless something else moved it (the list's own end placement, a size change above). */
  cmd: makeMutable(0),
  /** What the list read at the last frame (./end-follow.ts movedElsewhere: a list read going back is another writer, one reading late is not). */
  seen: makeMutable(0),
  /** 1: a send's window is open (the keyboard controller's own scroll correction is off). */
  window: makeMutable(0),
  /** How far short of the end the spring aims until `settle` (./end-follow.ts SLACK_PT), and the last reading of the end it was given. */
  slack: makeMutable(0),
  reading: makeMutable(0),
  /** 1 until the send's first move has been aimed: only that one aims short. */
  first: makeMutable(0),
  /** The pin (./end-follow.ts latchStep): 1 while the thread follows its end. Broken on the UI thread the moment a drag starts; nothing moves the list while 0. */
  pinned: makeMutable(1),
  /** 1: a finger is on the list; 2: its fling is still gliding. */
  touch: makeMutable(0),
  /** Flips with each plain follow, for the commit view (./FollowCommit.tsx). */
  tick: makeMutable(0),
  /** The last scroll event of the list on screen, and which list it was (./end-follow.ts scrollStep: the reader's scroll up, decided in usePinLatch). */
  scrollMem: makeMutable<ScrollMemory>(scrollStart(undefined)),
  listKey: makeMutable<string | undefined>(undefined),
  /**
   * The person's intent (./end-follow.ts AppWrites): a count that goes up on every break of the pin, and the writes of the app's that have not been seen to land, each
   * with the intent it was issued under and where it was aimed. The one record by which the latch tells the app's scroll from the person's: no clock.
   */
  intent: makeMutable(0),
  writes: makeMutable<AppWrites>(noWrites()),
  /** 1: the frame callbacks are running (./frame-gate.ts). Only the UI thread writes it: `wake` sets it, a frame with no work left clears it. */
  awake: makeMutable(0),
};

/** The setActive of every follower mounted (the call screen mounts a second one over the chat): the frame loop is switched on and off together. */
const followers = new Set<(on: boolean) => void>();
const activateAll = () => {
  for (const setActive of followers) setActive(true);
};
const deactivateAll = () => {
  for (const setActive of followers) setActive(false);
};

/**
 * Work begins (a write recorded, the spring aimed): the frame loop runs again if it was asleep. UI thread; every worklet that creates work calls it, after it has
 * made the work (./frame-gate.ts says why the last message sent to the JS thread always agrees with `awake`).
 */
function wake(): void {
  "worklet";
  const g = wakeStep(followerState.awake.get());
  if (!g.tell) return;
  followerState.awake.set(g.awake);
  scheduleOnRN(activateAll);
}

/** A frame has run: with the spring still and no write in flight, the loop goes to sleep and costs the UI thread nothing until the next `wake`. */
function rest(): void {
  "worklet";
  const g = restStep(followerState.awake.get(), followerHasWork(followerState.active.get(), followerState.writes.get()));
  if (!g.tell) return;
  followerState.awake.set(g.awake);
  scheduleOnRN(deactivateAll);
}

/**
 * The JS thread's own start for the entry points that begin work (the send's first frames must not wait for a message from the UI thread to a JS thread that is busy
 * drawing the row just sent): activates the frame callbacks now. If a deactivation sent a moment ago is still on its way it undoes this, and the `wake` of the worklet
 * this call came with sends the activation again, behind it (./frame-gate.ts).
 */
function rouse(): void {
  if (followerState.awake.get() === 0) activateAll();
}

/** Every scroll the app makes to the list's offset (the spring's frame, the plain follow, the keyboard's ride, a reveal) records the intent it was issued under and its aim. */
export function noteWrite(from: number, to: number, glide = false): void {
  "worklet";
  followerState.writes.set(writeIssued(followerState.writes.get(), followerState.intent.get(), from, to, glide));
  wake();
}

/** The list itself has asked the scroll view for the offset `to`, from `from` (a command the JS thread issued and the view runs a few frames later): recorded even when it moves nothing now. */
function noteScrolled(from: number, to: number): void {
  "worklet";
  followerState.writes.set(writeIssued(followerState.writes.get(), followerState.intent.get(), from, to, false, null, true));
  wake();
}

/**
 * The list moves its offset by `delta` to keep the reader's place (a row above measured again): its own write, declared before the scroll event that shows it, on this
 * thread's clock (./end-follow.ts Shift, DECLARE_MS).
 */
function noteShift(delta: number): void {
  "worklet";
  followerState.writes.set(shiftIssued(followerState.writes.get(), delta, Date.now()));
  if (PROBE) scheduleOnRN(probe, `N shift=${Math.round(delta * 10) / 10} ui=${Date.now() % 100000}`);
}

/** The pin breaks (a finger, a scroll of the person's, the screen opening part way up): the intent goes up, and the animated scrolls of the app's are over. */
function noteBreak(): void {
  "worklet";
  followerState.intent.set(followerState.intent.get() + 1);
  followerState.writes.set(writesAfterBreak(followerState.writes.get()));
}

/** The pin is on again (a send, the circle): writes of an older intent can no more land as the app's. */
function noteHome(): void {
  "worklet";
  followerState.writes.set(writesOfIntent(followerState.writes.get(), followerState.intent.get()));
}

/** Whether the thread still follows its end: the pin is on and no finger is on the list (read from either thread). The handle of the transcript's list answers it (./follow-pin.ts, ./Transcript.tsx). */
export const followerHeld = (): boolean => followerState.pinned.get() === 1 && followerState.touch.get() === 0;

/** The animated ref of the transcript's scroll view, for the scroll view to take as its own (Transcript.tsx). */
export const FollowScrollContext = createContext<AnimatedRef<Animated.ScrollView> | null>(null);

/** What the follower does. */
export type EndFollower = {
  /** A send begins (at the press): the follower takes the thread. */
  begin: (o: { omega: number; cut: boolean }) => void;
  /** The end the list can reach now. */
  retarget: (target: number) => void;
  /** The window is over: the thread is the list's again. */
  finish: () => void;
  /** The window has been quiet: ease the last few pt to the end as it now reads (the spring aimed a little short of it). */
  settle: (target: number) => void;
  /** Open the window and spring toward the end for a row that is new at the end (the typing dots) after a send. */
  bring: (o: { omega: number; cut: boolean; cap?: number }) => void;
};

/** The phone's follower also owns the plain follow and the pin (a browser has neither drag phases nor a UI thread to keep them on). */
export type PhoneFollower = EndFollower & {
  /** The plain follow of a growing reply: the list to its end in this frame, on the UI thread, only while pinned and the spring is not moving it. */
  toEnd: (target: number) => void;
  /** Pinned again (you asked for the end: the jump-to-latest circle), or not (a chat opened part way up). */
  pin: (on: boolean) => void;
  /** An animated scroll of the app's (a reveal) from `from` to `to` is about to start: every offset on its way is its own until it lands. */
  glide: (from: number, to: number) => void;
  /** The list is moving its offset by `delta` to keep the reader's place (a row above the view measured again): the scroll event that shows it is the list's, not the person's. */
  shifted: (delta: number) => void;
  /** The list itself asks the scroll view for the offset `to`, from `from` (its initial scroll to the end it believes in, each retry of it, a maintained end): the event that lands at `to` is the list's own write. */
  scrolled: (from: number, to: number) => void;
};

/**
 * `arrived` is called (on the JS thread) each time the spring comes to rest, so the window can close a beat after.
 * `log` (sample builds): one line per UI frame while it moves.
 */
export function useEndFollower(scrollRef: AnimatedRef<Animated.ScrollView>, onArrived: () => void, listKey?: string): PhoneFollower {
  const actual = useScrollOffset(scrollRef);
  // A list that mounts (another chat, a new side chat) is a new scroll view at 0, but the offset kept here is only fed by the scroll view's events, and a view
  // that has not scrolled yet sends none: the last chat's offset (thousands of points down a long thread) stayed and the spring began from there, so the first
  // reply of a fresh side chat was chased from far below and never came into view.
  useLayoutEffect(() => {
    actual.set(0);
  }, [actual, listKey]);
  const probing = useSharedValue(PROBE ? 1 : 0);

  // Created asleep (README gotcha 1: the autostart is read once), and awake only while there is work (./frame-gate.ts): on an idle chat nothing runs per frame.
  const frame = useFrameCallback((info) => {
    "worklet";
    // a UI frame passes: the writes of the app's in flight age by it, and the ones past their flight (a view command lands in a frame or three) are given up, so a
    // record of a write that never landed cannot outlive its flight and be taken for one later (./end-follow.ts WRITE_FRAMES). Every transcript on screen registers
    // this callback (the call screen mounts a second one over the chat) and the state is shared: the frame's own timestamp makes the frame count once.
    const inFlight = followerState.writes.get();
    if (inFlight.list.length > 0) followerState.writes.set(writesTick(inFlight, info.timestamp));
    // the pin is off (a finger took the list): the spring lets go where it is, in this frame, and moves nothing more
    if (followerState.active.get() === 1 && followerState.pinned.get() === 0) {
      followerState.active.set(0);
      followerState.vel.set(0);
    }
    const moving = followerState.active.get() === 1;
    if (!moving) {
      rest();
      return;
    }
    const raw = info.timeSincePreviousFrame;
    const dt = (raw === null || raw === undefined || raw <= 0 ? 16.7 : Math.min(raw, 64)) / 1000;
    const omega = followerState.omega.get();
    const target = followerState.target.get();
    const cut = followerState.cut.get() === 1;
    // something else moved the list since the spring last did (Legend List's own placing of a short or just-opened list): carry on from where it is
    // now, never dragging it back to where the spring thought it was. A list that reads late is not that (./end-follow.ts movedElsewhere).
    const here = actual.get();
    const f = followFrame(
      { pos: followerState.pos.get(), vel: followerState.vel.get(), cmd: followerState.cmd.get(), seen: followerState.seen.get() },
      { here, target, dt, omega, cap: followerState.cap.get(), cut },
    );
    followerState.pos.set(f.s.pos);
    followerState.vel.set(f.s.vel);
    followerState.seen.set(f.s.seen);
    noteWrite(here, f.to);
    scrollTo(scrollRef, 0, f.to, false);
    followerState.cmd.set(f.s.cmd);
    if (f.done) {
      followerState.active.set(0);
      scheduleOnRN(onArrived);
    }
    if (probing.get() === 1) {
      console.log(
        `IMFF t=${Math.round(info.timestamp)} dt=${Math.round(dt * 1000)} pos=${Math.round(followerState.pos.get() * 10) / 10} act=${Math.round(actual.get() * 10) / 10} tgt=${Math.round(followerState.target.get() * 10) / 10}`,
      );
    }
    rest();
  }, false);
  // A follower that mounts is awake for its first frame (it may mount in the middle of a send), and then sleeps with the rest if there is nothing to do.
  useEffect(() => {
    const setActive = frame.setActive;
    followers.add(setActive);
    setActive(true);
    scheduleOnUI(wake);
    return () => {
      followers.delete(setActive);
    };
  }, [frame]);

  return useMemo<PhoneFollower>(() => {
    const start = (omega: number, cut: boolean) => {
      "worklet";
      wake();
      // a send takes you to the end: pinned again
      followerState.pinned.set(1);
      noteHome();
      const here = actual.get();
      followerState.pos.set(here);
      followerState.cmd.set(here);
      followerState.seen.set(here);
      followerState.vel.set(0);
      followerState.target.set(here);
      followerState.omega.set(omega);
      followerState.cap.set(0);
      followerState.cut.set(cut ? 1 : 0);
      followerState.active.set(0);
      followerState.window.set(1);
      followerState.slack.set(0);
      followerState.first.set(1);
      followerState.reading.set(here);
    };
    const aim = (reading: number) => {
      "worklet";
      wake();
      if (followerState.pinned.get() === 0) return;
      const moving = followerState.active.get() === 1;
      if (!moving) {
        followerState.pos.set(actual.get());
        followerState.cmd.set(actual.get());
        followerState.seen.set(actual.get());
        // a new move: aimed a little short of the end (the size a row has a few frames later may lower it), eased to once the window is quiet
        followerState.slack.set(followerState.first.get() === 1 ? slackFor(reading - actual.get(), followerState.cut.get() === 1) : 0);
        followerState.first.set(0);
      }
      followerState.reading.set(reading);
      const next = taken(reading - followerState.slack.get(), followerState.pos.get(), moving);
      if (!moving && Math.abs(next - followerState.pos.get()) < 0.3) {
        // the thread has nowhere to go (a short chat): the row alone rises, and the follower is done at once
        followerState.active.set(1);
        followerState.target.set(followerState.pos.get());
        return;
      }
      followerState.target.set(next);
      followerState.active.set(1);
    };
    const stop = () => {
      "worklet";
      followerState.window.set(0);
      // the window is over: a spring that has not arrived is let go (the plain follow takes the thread; a spring left aimed at a stale end pulls the list back to it
      // each time the list is moved on), and a row still kept unseen shows
      followerState.active.set(0);
      followerState.vel.set(0);
    };
    const settleTo = (reading: number) => {
      "worklet";
      wake();
      if (followerState.slack.get() === 0 || followerState.pinned.get() === 0) return;
      followerState.slack.set(0);
      followerState.reading.set(reading);
      if (followerState.active.get() === 0) followerState.pos.set(actual.get());
      if (Math.abs(reading - followerState.pos.get()) < 0.3) return;
      followerState.target.set(reading);
      followerState.active.set(1);
    };
    const resume = (omega: number, cut: boolean, cap: number) => {
      "worklet";
      wake();
      if (followerState.pinned.get() === 0) return;
      followerState.omega.set(omega);
      followerState.cap.set(cap);
      followerState.cut.set(cut ? 1 : 0);
      followerState.window.set(1);
    };
    const follow = (target: number) => {
      "worklet";
      if (followerState.pinned.get() === 0 || followerState.touch.get() !== 0 || followerState.active.get() === 1) return;
      // the list's own end counts the room under the rows (its padding, ./keyboard-room.ts), so it is aimed at as it is
      noteWrite(actual.get(), target);
      scrollTo(scrollRef, 0, target, false);
      // the commit view moves with it, so this scroll reaches the screen in this frame (./FollowCommit.tsx)
      followerState.tick.set(followerState.tick.get() === 0 ? 1 : 0);
    };
    const pinNow = (on: boolean) => {
      "worklet";
      const was = followerState.pinned.get() === 1;
      followerState.pinned.set(on ? 1 : 0);
      if (was && !on) noteBreak();
      if (!was && on) noteHome();
    };
    const glideNow = (from: number, to: number) => {
      "worklet";
      noteWrite(from, to, true);
    };
    return {
      begin: ({ omega, cut }) => {
        rouse();
        scheduleOnUI(start, omega, cut);
      },
      retarget: (target) => {
        rouse();
        scheduleOnUI(aim, target);
      },
      finish: () => scheduleOnUI(stop),
      settle: (target) => {
        rouse();
        scheduleOnUI(settleTo, target);
      },
      bring: ({ omega, cut, cap }) => {
        rouse();
        scheduleOnUI(resume, omega, cut, cap ?? 0);
      },
      toEnd: (target) => scheduleOnUI(follow, target),
      pin: (on) => scheduleOnUI(pinNow, on),
      glide: (from, to) => scheduleOnUI(glideNow, from, to),
      // not queued: the UI thread's queue delivered a shift 100-200 ms after the scroll event that shows it (measured on the rig), and the event was then judged without it.
      // The synchronous run puts it in the UI thread's record before this thread goes on to lay the list out. The web has one thread, where the queue is in order.
      shifted: (delta) => (Platform.OS === "web" ? scheduleOnUI(noteShift, delta) : runOnUISync(noteShift, delta)),
      // the same way, for the same reason: it has to be in the UI thread's record before the event that shows it (Android only: nothing on iOS or the web calls it)
      scrolled: (from, to) => runOnUISync(noteScrolled, from, to),
    };
  }, [actual, scrollRef]);
}

/** Sample builds: one line for a scroll event that moves the list by a good step or changes the pin, with the list's sizes, so the mover can be named. */
const logScroll = (line: string) => probe(line);

const forgetList = () => {
  "worklet";
  // memory with no key matches no list: the new view's first event is judged against nothing
  followerState.scrollMem.set(scrollStart(undefined));
  // and what the last list had declared (its writes, its moves of its own) can explain nothing in this one
  followerState.writes.set(noWrites());
};

const LATCH_EVENTS = ["onScrollBeginDrag", "onScrollEndDrag", "onMomentumScrollEnd", "onScroll"];

/**
 * The pin's latch (./end-follow.ts latchStep), on the UI thread: the scroll view's drag events are handled here as the view sends them, before the JS
 * thread hears of them, so a drag that starts breaks the pin (and stops the spring) in the frame it starts. The room under the rows is the list's own
 * padding, so the events count it. `onLatch` tells the JS thread what the latch decided, for what it shows (the circle).
 *
 * The scroll events themselves are heard here too (./end-follow.ts scrollStep): a scroll up that is not a drag (a wheel, a trackpad, a key, a screen reader)
 * breaks the pin in the frame of the scroll, through the same path as a drag, so the person's scroll is ahead of any move the app had queued.
 */
export function usePinLatch(scrollRef: AnimatedRef<Animated.ScrollView>, onLatch: (kind: string, pinned: boolean, uiAt: number, gap: number) => void): void {
  const handler = useEvent(
    (e: {
      eventName: string;
      contentOffset: { y: number };
      contentSize: { height: number };
      layoutMeasurement: { height: number };
      contentInset?: { bottom?: number };
      velocity?: { y: number };
    }) => {
      "worklet";
      const n = e.eventName;
      const kind = n.endsWith("onScrollBeginDrag")
        ? "begin"
        : n.endsWith("onScrollEndDrag")
          ? "end"
          : n.endsWith("onMomentumScrollEnd")
            ? "momentum"
            : n.endsWith("onScroll")
              ? "scroll"
              : "";
      if (kind === "") return;
      const gap = gapAtEvent(e, 0);
      const was = { pinned: followerState.pinned.get() === 1, touch: followerState.touch.get() as 0 | 1 | 2 };
      let next: { pinned: boolean; touch: 0 | 1 | 2 };
      if (kind === "scroll") {
        if (lostOffset(e.contentOffset.y, e.contentSize.height)) return;
        const key = followerState.listKey.get();
        const before: Latch = { pin: was, mem: followerState.scrollMem.get(), writes: followerState.writes.get(), intent: followerState.intent.get() };
        const step = scrollLatch(before, key, { y: e.contentOffset.y, gap, at: Date.now(), declared: Platform.OS === "android" });
        if (PROBE) {
          const prev = before.mem;
          const dy = prev.y === null ? 0 : e.contentOffset.y - prev.y;
          // what the list's own keep-the-place shifts took of this event (the shifts reported and not yet seen, before and after it)
          const shifted = shiftsLeft(before.writes) - shiftsLeft(step.latch.writes);
          if (
            Math.abs(dy) >= 24 ||
            step.latch.pin.pinned !== was.pinned ||
            step.restore !== null ||
            step.lag !== null ||
            Math.abs(shifted) > 0.01 ||
            shiftsLeft(before.writes) !== 0
          )
            scheduleOnRN(
              logScroll,
              `${step.restore !== null ? "E echo restore=" + Math.round(step.restore) + " " : ""}${step.lag !== null ? "L lag=" + step.lag + " " : ""}${Math.abs(shifted) > 0.01 ? "H shift=" + Math.round(shifted * 10) / 10 + " " : ""}V y=${Math.round(e.contentOffset.y)} dy=${Math.round(dy)} gap=${Math.round(gap)} content=${Math.round(e.contentSize.height)} view=${Math.round(e.layoutMeasurement.height)} pin=${was.pinned ? 1 : 0}>${step.latch.pin.pinned ? 1 : 0} intent=${step.latch.intent} active=${followerState.active.get()} credit=${Math.round(shiftsLeft(before.writes) * 10) / 10} ui=${Date.now() % 100000}`,
            );
        }
        followerState.scrollMem.set(step.latch.mem);
        followerState.writes.set(step.latch.writes);
        followerState.intent.set(step.latch.intent);
        // an echo (a write of the app's issued before the person's scroll, landing after it): the person's offset is written back over it, in this frame
        if (step.restore !== null) scrollTo(scrollRef, 0, step.restore, false);
        next = step.latch.pin;
      } else {
        next = latchStep(kind, was, { gap, velocity: e.velocity?.y ?? 0 });
        if (was.pinned && !next.pinned) noteBreak();
        // a finger on the list overwrites whatever the app had in flight
        if (next.touch !== 0) followerState.writes.set(noWrites());
      }
      followerState.touch.set(next.touch);
      followerState.pinned.set(next.pinned ? 1 : 0);
      if (!next.pinned && followerState.active.get() === 1) {
        followerState.active.set(0);
        followerState.vel.set(0);
      }
      if (next.pinned !== was.pinned || kind === "begin") scheduleOnRN(onLatch, kind, next.pinned, Date.now(), gap);
    },
    LATCH_EVENTS,
  ) as unknown as { workletEventHandler: { registerForEvents: (tag: number) => void; unregisterFromEvents: (tag: number) => void } };
  useEffect(
    () =>
      scrollRef.observe((tag) => {
        if (!tag) return;
        // a new scroll view is a new list: its first events are judged against nothing, not against the last list's memory (Transcript.tsx seeds the key
        // and where the list stands once it has them)
        scheduleOnUI(forgetList);
        handler.workletEventHandler.registerForEvents(tag as number);
        return () => handler.workletEventHandler.unregisterFromEvents(tag as number);
      }),
    [scrollRef, handler],
  );
}
