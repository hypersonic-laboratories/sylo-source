/**
 * Swipe a message to the right to reply to it.
 *
 *   <SwipeReplyGroup>…the transcript…</SwipeReplyGroup>          // once, round the list: the one pan, the one slide
 *   const swipe = useSwipeReply({ id, enabled, onReply });       // in each message's row: no gesture, no animated value
 *   {swipe?.mark}<SwipeBox swipe={swipe}>…bubble…</SwipeBox>     // the bubble reports the touch that lands on it
 *   <SwipeSlide swipe={swipe}>…row…</SwipeSlide>                 // the view that slides, for the row that has the finger
 *
 * - The row follows the finger 1:1 to 56 pt, then resists (an exponential band) to 80 pt.
 * - A reply arrow rests in the left gutter, not on the row: it fades and grows in as the row slides off it. It is mounted only while a finger
 *   is on the row (and a moment after it lets go), not in every row of the list; the touch state is the arrow slot's, so a touch draws it, not the row. Past 56 pt it
 *   darkens, pops once and one tick plays (the Segment tick on the one haptic table: once per swipe).
 *   Letting go past it replies; letting go short of it does nothing. Either way the row
 *   springs home in about 150 ms with no overshoot, and the composer takes focus on a reply (as the menu's Reply does).
 * - Horizontal intent only: it takes hold after 10 pt to the right, and gives way to a vertical scroll once the finger has
 *   gone 14 pt up or down, or to the left. A long press still opens the menu (nothing has moved).
 * - A sideways swipe that starts on a table that can still scroll back scrolls the table: the reply stands aside (./ui/UiTable.tsx).
 *   At the table's left edge the swipe is the reply's as ever.
 * - Only a swipe that starts ON the message (its bubble, or the quote over it) replies. The room beside or between bubbles is the
 *   chat's, where the same swipe opens the sidebar (features/sidechats/swipe-arbitration.ts has the order the two take hold in).
 * - One pan for the list, none per row (a gesture, three shared values and a style per row were most of what a streamed burst spent on
 *   mounting rows). Which message the finger is on comes from the bubble's own touch start (./swipe-touch.ts names it); the pan waits for that
 *   name before it takes hold (manual activation, at the same 10 pt), so a touch that starts beside a bubble never gets the reply and falls to
 *   the sidebar's swipe. The row named draws the one animated slide (a style of the group's, handed to it) and the arrow; no other row does.
 * - Swiped to the left, every message slides out of the way and shows the time it was said in the gutter (iMessage's): one pan serves both,
 *   and the first 10 pt of sideways travel decide which swipe it is (`panLock`, features/sidechats/swipe-arbitration.ts): to the end the reply, the
 *   other way the times, up or down first the scroll's. The rows follow to 56 pt (a band to 72), and spring home as the finger lets go. A sideways
 *   table that can still scroll that way keeps the swipe, as it does the reply.
 * - The web has no swipe (./SwipeReply.web.tsx): the long press, right click and ⋯ are its way.
 */
import { SymbolView } from "expo-symbols";
import { cloneElement, createContext, type ReactElement, type ReactNode, useCallback, useContext, useLayoutEffect, useMemo, useRef } from "react";
import { I18nManager, StyleSheet, View, type ViewStyle } from "react-native";
import { GestureStateManager, InterceptingGestureDetector, State, usePanGesture } from "react-native-gesture-handler";
import Animated, { cancelAnimation, interpolate, makeMutable, useAnimatedStyle, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { calmRelease, duration, haptic, spring, tween, useReducedMotion, useTheme } from "@/design";
import { panLock, REPLY_PAN, REVEAL_PAN, revealTravel, TABLE_SWIPE } from "@/features/sidechats/swipe-arbitration";
import { yieldToTable } from "@/features/sidechats/table-hold";
import { bubbleLifted, bubbleTouched, fingerDown, onBubble, touchSeen } from "@/features/sidechats/touch-report";
import { Text } from "@/ui";
import { clockLabel } from "./stamps";
import { revealFlag, swipeTouches, useHeld, useRevealing } from "./swipe-touch";

/** Where a reply is armed (pt of travel), and the farthest the row goes. */
export const REPLY_AT = 56;
export const REPLY_MAX = 80;
const BAND = 40;
const MARK = 22;

const InGroup = createContext(false);
/** The group's one slide: the animated style the row that has the finger wears. */
const SlideStyle = createContext<object | undefined>(undefined);
/** The group's other two animated styles: every row's slide to the left while the times are out, and the times' fade-in (a style each, not a value per row). */
const RevealStyles = createContext<{ rows: object; fade: object } | undefined>(undefined);

// The one swipe's state, for the one chat on screen (as ./swipe-arbitration's table-hold signals are; two groups mounted at once, as an iPad sides
// layout might, would share it): the row's travel, whether it is armed, the arrow's pop, and where the finger landed. Whether a bubble has the
// finger (`onBubble`) is the JS touch report the sidebar's swipe waits for too (../sidechats/touch-report.ts).
const x = makeMutable(0);
const armed = makeMutable(0);
const pop = makeMutable(1);
const fromX = makeMutable(0);
// the other swipe: every row's travel to the left (negative) while the times are out, and which of the two the pan decided on (0 none, 1 reply, 2 reveal)
const rx = makeMutable(0);
const lock = makeMutable(0);
const showing = revealFlag();
const fromY = makeMutable(0);

const touches = swipeTouches(() => {
  // the finger moved to another row: the old one goes home where it stands, the new one starts from nothing
  cancelAnimation(x);
  x.set(0);
  armed.set(0);
  pop.set(1);
});

/** Whether this is under the list's swipe group (a table inside a message holds its sideways swipe there, ./ui/UiTable.tsx). */
export function useInSwipeGroup(): boolean {
  return useContext(InGroup);
}

/** The row's travel for the finger's: 1:1 to REPLY_AT, then a band that settles at REPLY_MAX. */
export function swipeTravel(finger: number): number {
  "worklet";
  if (finger <= 0) return 0;
  if (finger <= REPLY_AT) return finger;
  return REPLY_AT + (REPLY_MAX - REPLY_AT) * (1 - Math.exp(-(finger - REPLY_AT) / BAND));
}

const showTimes = () => showing.start();
const hideTimes = () => showing.end();
const fire = () => touches.reply();
const release = () => touches.release();

/**
 * Round the list: the one pan every row's swipe is. It is the list's one native detector too (a table's own pan inside a message is a virtual
 * detector under it, ui/UiTable.tsx), so nothing mounts a native detector per row (RNGH 3.2 crashes when one mounts and unmounts before it reaches a window).
 */
export function SwipeReplyGroup({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  const dir = I18nManager.isRTL ? -1 : 1;
  const home = (velocity: number) => {
    "worklet";
    x.set(reduced ? withTiming(0, calmRelease) : withSpring(0, spring("snap", { velocity })));
  };
  const pan = usePanGesture({
    // sideways either way: the first 10 pt decide which swipe it is (the reply to the end, the times the other way: `panLock`), and up or down is the scroll's
    activeOffsetX: [-REVEAL_PAN.activateX, REPLY_PAN.activateX],
    failOffsetY: [-REPLY_PAN.failY, REPLY_PAN.failY],
    maxPointers: 1,
    // it takes hold by the call in onTouchesMove below, once a bubble has said the finger is on it
    manualActivation: true,
    onTouchesDown: (e) => {
      "worklet";
      fingerDown(e);
      const t = e.allTouches[0];
      if (t) {
        fromX.set(t.absoluteX);
        fromY.set(t.absoluteY);
      }
    },
    onTouchesMove: (e) => {
      "worklet";
      const t = e.allTouches[0];
      if (e.state === State.ACTIVE || !t) return;
      const raw = t.absoluteX - fromX.get();
      const dx = raw * dir;
      // a sideways scroller under the finger (a table, a code block, a strip of cards: each has its pan, ../../fx/useSidewaysPan.ts) that can still go that way
      // keeps the swipe (features/sidechats/table-hold.ts). It reads the finger's own direction, which is not the end's in a right-to-left layout.
      if (Math.abs(dx) >= TABLE_SWIPE.decideAt && yieldToTable(e, raw > 0)) return;
      // the direction lock: the first 10 pt sideways decide (to the end: the reply, once a bubble has said the finger is on it; the other way: the times), and
      // up or down first is the scroll's. The pan keeps what it decided until the finger lifts.
      const decided = panLock(onBubble.get(), dx, t.absoluteY - fromY.get(), touchSeen.get());
      if (decided === "reply" || decided === "reveal") {
        lock.set(decided === "reply" ? 1 : 2);
        // the rows are the finger's from here: a spring still taking them home from the last swipe stops
        if (decided === "reveal") cancelAnimation(rx);
        GestureStateManager.activate(e.handlerTag);
        if (decided === "reveal") scheduleOnRN(showTimes);
      } else if (decided === "scroll" || decided === "pass") {
        // decided that it is not this pan's: it lets go at once, so nothing that wants the touch waits on an undecided pan
        GestureStateManager.fail(e.handlerTag);
      }
    },
    onBegin: () => {
      "worklet";
      cancelAnimation(x);
      lock.set(0);
    },
    onFinalize: () => {
      "worklet";
      lock.set(0);
      scheduleOnRN(release);
      scheduleOnRN(hideTimes);
    },
    onUpdate: (e) => {
      "worklet";
      if (lock.get() === 2) {
        // the other way: every row follows the finger out of the times' way, to its farthest; nothing is armed
        rx.set(-revealTravel(-(e.absoluteX - fromX.get()) * dir - REVEAL_PAN.activateX) * dir);
        return;
      }
      if (lock.get() !== 1) return;
      // the finger's travel from where the swipe took hold (10 pt in), whatever frame it took hold on
      const v = swipeTravel((e.absoluteX - fromX.get()) * dir - REPLY_PAN.activateX);
      x.set(v * dir);
      const a = v >= REPLY_AT ? 1 : 0;
      if (a !== armed.get()) {
        armed.set(a);
        pop.set(a === 1 ? withSpring(1.18, spring("pop")) : withSpring(1, spring("snap")));
        if (a === 1) scheduleOnRN(haptic, "select");
      }
    },
    onDeactivate: (e) => {
      "worklet";
      if (lock.get() === 2) {
        rx.set(reduced ? withTiming(0, calmRelease) : withSpring(0, spring("snap", { velocity: e.velocityX })));
        return;
      }
      // a touch the list took (cancelled) goes home without replying
      const go = armed.get() === 1 && !e.canceled && e.translationX * dir > 0;
      home(e.velocityX);
      armed.set(0);
      pop.set(withSpring(1, spring("snap")));
      if (go) scheduleOnRN(fire);
    },
  });
  // the row that has the finger follows it for the reply, and with every other row for the times
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() + rx.get() }] }));
  const rows = useAnimatedStyle(() => ({ transform: [{ translateX: rx.get() }] }));
  const fade = useAnimatedStyle(() => ({ opacity: interpolate(-rx.get() * dir, [8, 40], [0, 1], "clamp") }));
  const reveal = useMemo(() => ({ rows, fade }), [rows, fade]);
  return (
    <InterceptingGestureDetector gesture={pan}>
      <View style={styles.fill}>
        <InGroup value>
          <SlideStyle value={slide}>
            <RevealStyles value={reveal}>{children}</RevealStyles>
          </SlideStyle>
        </InGroup>
      </View>
    </InterceptingGestureDetector>
  );
}

/** What a bubble does with a finger that lands on it, and when it lifts. */
type TouchProps = { onTouchStart: () => void; onTouchEnd: () => void; onTouchCancel: () => void };

/**
 * The row's part in the swipe: the touch props of its bubble and quote, and the arrow's place. `mark` is the arrow's slot: the arrow while this row
 * has the finger (and a moment after it lets go), else nothing; the state for it is the slot's, so a touch draws it, not the row.
 */
export type SwipeReply = { id: string; touch: TouchProps; mark: ReactNode };

// the finger is off the bubble: the pan lets go of it, and a touch that never reached the pan (one inside the long-press menu, say) lets go of the row
const lift = () => {
  bubbleLifted();
  touches.release();
};

export function useSwipeReply({ id, enabled, onReply }: { id: string; enabled: boolean; onReply: () => void }): SwipeReply | null {
  const grouped = useContext(InGroup);
  // the call is made once, not with each new `onReply`: a reply streaming in made a new one every draw
  const replyRef = useRef(onReply);
  useLayoutEffect(() => {
    replyRef.current = onReply;
  });
  const reply = useCallback(() => replyRef.current(), []);
  return useMemo(
    () =>
      grouped && enabled
        ? {
            id,
            touch: {
              onTouchStart: () => {
                touches.touch(id, reply);
                bubbleTouched();
              },
              onTouchEnd: lift,
              onTouchCancel: lift,
            },
            mark: <MarkSlot id={id} />,
          }
        : null,
    [grouped, enabled, id, reply],
  );
}

/** The view that slides with the finger: the group's one animated style is worn by the row that has the finger, and by no other. Plain outside a group. */
export function SwipeSlide({
  swipe,
  said,
  style,
  children,
}: {
  swipe: SwipeReply | null;
  /** When it was said: the time this row shows while the swipe to the left has the times out. */
  said?: number;
  style?: ViewStyle | ViewStyle[];
  children: ReactNode;
}) {
  const grouped = useContext(InGroup);
  const slide = useContext(SlideStyle);
  const reveal = useContext(RevealStyles);
  const mine = useHeld(touches, swipe?.id ?? null);
  if (!grouped) return <View style={style}>{children}</View>;
  return (
    <Animated.View style={[style, mine ? slide : reveal?.rows]}>
      {children}
      {said === undefined ? null : <TimeSlot at={said} />}
    </Animated.View>
  );
}

/** The row's time in the gutter beside it, drawn only while the times are out (the state is this leaf's, so a swipe draws these and not the rows). */
function TimeSlot({ at }: { at: number }) {
  const on = useRevealing(showing);
  const reveal = useContext(RevealStyles);
  if (!on) return null;
  return (
    <Animated.View pointerEvents="none" style={[styles.time, reveal?.fade]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Text variant="footnote" color="tertiary" numberOfLines={1} maxFontSizeMultiplier={1.2}>
        {clockLabel(at)}
      </Text>
    </Animated.View>
  );
}

/** The arrow's place in the row: it holds the "this row has the finger" state itself, so a touch draws this leaf and not the row above it. */
function MarkSlot({ id }: { id: string }) {
  return useHeld(touches, id) ? <SwipeMark /> : null;
}

/** The reply arrow in the row's gutter, driven by the row's travel (`x`), whether it is armed, and the pop as it arms. */
function SwipeMark() {
  const { colors } = useTheme();
  const markStyle = useAnimatedStyle(() => {
    const t = Math.abs(x.get());
    const p = interpolate(t, [6, REPLY_AT], [0, 1], "clamp");
    return { opacity: p, transform: [{ scale: (0.55 + 0.45 * p) * pop.get() }] };
  });
  // armed, the arrow lights at once; let go of the threshold, it dims faster still (an exit is quicker than its enter)
  const onStyle = useAnimatedStyle(() => ({
    opacity: armed.get() === 1 ? withTiming(1, tween(duration.pressIn, "out")) : withTiming(0, tween(duration.micro, "out")),
  }));
  const glyph = { ios: "arrowshape.turn.up.left", android: "reply", web: "reply" } as const;
  return (
    <Animated.View pointerEvents="none" style={[styles.mark, markStyle]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <SymbolView name={glyph} size={MARK} weight="medium" tintColor={colors.text.tertiary} />
      <Animated.View style={[StyleSheet.absoluteFill, styles.markOn, onStyle]}>
        <SymbolView name={glyph} size={MARK} weight="medium" tintColor={colors.text.primary} />
      </Animated.View>
    </Animated.View>
  );
}

/** The message's box (the bubble, or the quote over it): the one view that hugs it hears the finger land, and tells the swipe whose it is. Plain when the row isn't in a group (or the web). */
export function SwipeBox({ swipe, children }: { swipe: SwipeReply | null; part?: "bubble" | "quote"; children: ReactNode }) {
  return swipe ? cloneElement(children as ReactElement<TouchProps & { collapsable?: boolean }>, { ...swipe.touch, collapsable: false }) : children;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // in the row's left gutter, centred on the row's height
  mark: { position: "absolute", start: 8, top: 0, bottom: 0, width: MARK + 6, alignItems: "center", justifyContent: "center" },
  // just past the row's end (the gutter the rows slide over), level with its middle
  time: { position: "absolute", start: "100%", marginStart: 10, top: 0, bottom: 0, justifyContent: "center" },
  markOn: { alignItems: "center", justifyContent: "center" },
});
