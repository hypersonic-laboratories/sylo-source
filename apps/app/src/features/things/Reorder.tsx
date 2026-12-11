/**
 * Reorder: long-press a To Do row (or an app in the sidebar), lift it, drag it among the others, drop it. The rows it passes move aside in 150 ms;
 * the order is sent once, when the dropped row has settled. The held row is a raised card (scale 1.03, its card and shadow fading in with the lift)
 * that follows the finger on the UI thread and settles into its place on a spring carrying the finger's speed; nothing here touches React until the
 * drop. Under Reduce Motion the rows change place at once and the held row does not grow.
 *
 * Each row keeps its own offset and moves only when the lift changes: letting go never slides a row back. The rows stay where the drop left them
 * until the new order is drawn (the section draws its rows again under a new key, ./ThingsGroups.tsx, features/sidechats/AppsList.tsx), so it does
 * not matter which reaches the screen first, the lane letting go or the rows drawn again (on a phone they are a frame or two apart, and a row that
 * followed the lane home slid back toward its old place and jumped).
 *
 * A row is a drag handle as a whole: the gesture needs 350 ms of holding still, so a scroll or a tap never lifts it, and while a row is held the
 * list it is in stops scrolling (`useRowHeld`), so the list cannot scroll under the finger. Moves for screen readers ("Move up", "Move down") send
 * the same order. Numbers and maths: ./order.ts.
 */
import { t } from "@lingui/core/macro";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Platform, StyleSheet } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { type SharedValue, useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { haptic, springs, tween, useFloatColors, useReducedMotion, useTheme } from "@/design";

import { dropIndex, moveKey, shiftOf, travelTo, withHeight } from "./order";
import { useRowHeld } from "./row-held";

/** How long a row is held before it lifts, and how it looks lifted. */
export const HOLD_MS = 350;
const LIFT_SCALE = 1.03;
/** A row lifted off a plain surface (the sidebar's Tabs), where a 3% card and a soft shadow barely show: bigger, with a deeper shadow and a firmer haptic. */
const FLOAT_SCALE = 1.06;
const ASIDE_MS = 150;
/** When the dropped row counts as settled (the spring's energy left, as a share of what it started with): under a tenth of a point from its place,
 * where the default waits out a tail nobody sees before the order is sent. */
const SETTLED = 1e-4;

type Lane = {
  /** The held row's place, -1 while nothing is held. */
  from: SharedValue<number>;
  /** The place it is over. */
  to: SharedValue<number>;
  /** Each row's height, in the order shown. */
  heights: SharedValue<number[]>;
};

export type Reorder = {
  lane: Lane;
  /**
   * A key that changes when the order a drop sent has landed: the rows are drawn again under it, so they take their places with no
   * animation of their own (the held row and the rows beside it already stand there). Any other change of order keeps the key.
   */
  landed: (order: string) => number;
  /** A row reports its height as laid out. Builds on the heights already reported, not on the shared value's copy (see withHeight). */
  layout: (index: number, h: number) => void;
  /** The order after a drop, sent once. */
  drop: (from: number, to: number) => void;
  /** "Move up" (-1) and "Move down" (1) for the row at `index`: undefined where it is already first or last. */
  step: (index: number, by: -1 | 1) => (() => void) | undefined;
  /**
   * How far above its place (points, negative: below) the row with this key stood when the last drop let go, for a row drawn again in an order
   * other than the one the drop showed (a full bar gives an app up, a refused drop lands nowhere): it slides from there into its place instead
   * of jumping. 0 where it stands in its place, or long after a drop.
   */
  cameFrom: (id: string) => number;
};

/** How long after a drop a row drawn again still slides from where the drop left it. */
const ARRIVE_MS = 2000;

/** The state a section of draggable rows shares. `keys`: their order keys as shown; `send`: what a drop does with the new order. */
export function useReorder(keys: readonly string[], send: (keys: readonly string[]) => void): Reorder {
  const from = useSharedValue(-1);
  const to = useSharedValue(-1);
  const heights = useSharedValue<number[]>([]);
  const known = useRef<number[]>([]);
  const dropped = useRef("");
  const lands = useRef(0);
  const order = keys.join("|");
  // where each row stood as the last drop let go (in the order it showed), with the rows' heights by key: what cameFrom measures from
  const shown = useRef<{ at: number; tops: Map<string, number>; heights: Map<string, number> } | null>(null);
  const current = useRef(keys);
  current.current = keys;

  // the new order has landed: the rows are in their places, so the offsets go in the same frame
  useLayoutEffect(() => {
    from.set(-1);
    to.set(-1);
  }, [order, from, to]);

  // fewer rows than before: the heights of the rows that left go with them
  useLayoutEffect(() => {
    if (known.current.length > keys.length) {
      known.current = known.current.slice(0, keys.length);
      heights.set(known.current);
    }
  }, [keys.length, heights]);

  const layout = useCallback(
    (index: number, h: number) => {
      const next = withHeight(known.current, index, h);
      if (!next) return;
      known.current = next;
      heights.set(next);
    },
    [heights],
  );

  const drop = useCallback(
    (a: number, b: number) => {
      if (a === b) {
        from.set(-1);
        to.set(-1);
        return;
      }
      const next = moveKey(keys, a, b);
      const tall = new Map(keys.map((key, i) => [key, known.current[i] ?? 0] as const));
      const tops = new Map<string, number>();
      let top = 0;
      for (const key of next) {
        tops.set(key, top);
        top += tall.get(key) ?? 0;
      }
      shown.current = { at: Date.now(), tops, heights: tall };
      dropped.current = next.join("|");
      send(next);
    },
    [keys, send, from, to],
  );

  const cameFrom = useCallback((id: string) => {
    const was = shown.current;
    if (!was || Date.now() - was.at > ARRIVE_MS) return 0;
    const stood = was.tops.get(id);
    if (stood === undefined) return 0;
    let top = 0;
    for (const key of current.current) {
      if (key === id) return stood - top;
      top += was.heights.get(key) ?? 0;
    }
    return 0;
  }, []);

  const step = useCallback(
    (index: number, by: -1 | 1) => {
      const next = index + by;
      if (next < 0 || next >= keys.length) return undefined;
      return () => {
        send(moveKey(keys, index, next));
        haptic("select");
        const place = next + 1;
        const total = keys.length;
        AccessibilityInfo.announceForAccessibility(t`Moved to place ${place} of ${total}`);
      };
    },
    [keys, send],
  );

  const landed = useCallback((now: string) => {
    if (dropped.current !== "" && dropped.current === now) {
      dropped.current = "";
      lands.current += 1;
    }
    return lands.current;
  }, []);
  return useMemo(() => ({ lane: { from, to, heights }, landed, layout, drop, step, cameFrom }), [from, to, heights, landed, layout, drop, step, cameFrom]);
}

/** One draggable row: lifts on a long press, follows the finger, and makes room for the others. */
export function DragRow({
  reorder,
  index,
  id,
  enabled = true,
  float = false,
  children,
}: {
  reorder: Reorder;
  index: number;
  /** The row's order key: given, a row drawn again in an order other than the one its drop showed slides into its place (see cameFrom). */
  id?: string;
  /** False while a row is on its way to Done: it does not lift. */
  enabled?: boolean;
  /** Lifts higher (see FLOAT_SCALE). */
  float?: boolean;
  children: ReactNode;
}) {
  const { colors, elevation } = useTheme();
  // the held row floats over the list: on the Sylo sky, a floating layer's solid ground (its glass let the rows under it show through)
  const ground = useFloatColors();
  const reduced = useReducedMotion();
  const { lane } = reorder;
  // this row as the held one: how far it has travelled, how lifted it is, and whether it is the held one (until it is drawn in its new place)
  const drag = useSharedValue(0);
  const lift = useSharedValue(0);
  const holding = useSharedValue(false);
  // this row as one the held row passes: how far it stands aside. A row drawn again where the last drop did not leave it starts where it stood
  // (its first frame drawn there, not in its place) and slides home
  const [arrived] = useState(() => (id === undefined || reduced ? 0 : reorder.cameFrom(id)));
  const aside = useSharedValue(arrived);
  // where the finger was on screen when the row lifted: how far it has moved is measured from here (see onUpdate)
  const grabbed = useSharedValue(0);

  useLayoutEffect(() => {
    if (arrived !== 0) aside.set(withSpring(0, springs.settle));
  }, [arrived, aside]);

  // placed in a new place without being drawn again: the travel is spent (a row is drawn in its place, so its first index needs nothing)
  const placedAt = useRef(index);
  useLayoutEffect(() => {
    if (placedAt.current === index) return;
    placedAt.current = index;
    drag.set(0);
    lift.set(0);
    aside.set(0);
    holding.set(false);
  }, [index, drag, lift, aside, holding]);

  // Another row is held over a new place: this one moves aside, or back. Only changes move it: a row drawn while one is held starts in its place,
  // and the lane letting go (from back to -1) leaves it where it stands, which is its place in the order the drop sent.
  useAnimatedReaction(
    () => [lane.from.get(), lane.to.get(), lane.heights.get()] as const,
    (now, before) => {
      if (before === null) return;
      const [from, to, heights] = now;
      if (from < 0 || from === index) return;
      aside.set(withTiming(shiftOf(heights, from, to, index), tween(reduced ? 1 : ASIDE_MS)));
    },
    [index, reduced],
  );

  // the web sends a click when the pointer is let go over the row it dragged: that is not a tap, so the row's own press never sees it
  const quiet = useRef(0);
  // this row holds the list still: a row taken away mid-drag (the sidebar closed under it) lets it scroll again
  const holdsList = useRef(false);
  useEffect(
    () => () => {
      if (holdsList.current) useRowHeld.setState({ held: false });
    },
    [],
  );
  const lifted = useCallback(() => {
    quiet.current = Number.POSITIVE_INFINITY;
    holdsList.current = true;
    useRowHeld.setState({ held: true });
    haptic(float ? "heavy" : "select");
  }, [float]);
  // let go: the haptic says the row is placed as it is let go, not when it has settled
  const released = useCallback((moved: boolean) => {
    quiet.current = Date.now() + 400;
    holdsList.current = false;
    useRowHeld.setState({ held: false });
    if (moved) haptic("commit");
  }, []);
  const swallow = useCallback((node: unknown) => {
    // web only (a DOM node): the capture phase runs before the row's press sees the click
    const el = node as { addEventListener?: (type: string, fn: (e: Event) => void, capture: boolean) => void } | null;
    el?.addEventListener?.(
      "click",
      (e) => {
        if (Date.now() >= quiet.current) return;
        e.stopPropagation();
        e.preventDefault();
      },
      true,
    );
  }, []);

  const pan = usePanGesture({
    enabled,
    activateAfterLongPress: HOLD_MS,
    maxPointers: 1,
    onActivate: (e) => {
      "worklet";
      grabbed.set(e.absoluteY);
      drag.set(0);
      holding.set(true);
      lane.from.set(index);
      lane.to.set(index);
      lift.set(withTiming(1, tween(reduced ? 1 : ASIDE_MS)));
      scheduleOnRN(lifted);
    },
    onUpdate: (e) => {
      "worklet";
      // from the finger's own place on screen, not the gesture's translation: on Android that is counted from the first move after the hold (the
      // handler restarts it as it activates), so the row sat a step behind the finger and the drop a slot short of it
      const dy = e.absoluteY - grabbed.get();
      drag.set(dy);
      const to = dropIndex(lane.heights.get(), index, dy);
      if (to !== lane.to.get()) {
        lane.to.set(to);
        scheduleOnRN(haptic, "select");
      }
    },
    onDeactivate: (e) => {
      "worklet";
      // an interrupted drag (a call, a system gesture) puts the row back where it was, the rows it passed with it, and sends nothing
      const to = e.canceled ? index : lane.to.get();
      if (to !== lane.to.get()) lane.to.set(to);
      scheduleOnRN(released, to !== index);
      const there = travelTo(lane.heights.get(), index, to);
      lift.set(withTiming(0, tween(reduced ? 1 : ASIDE_MS)));
      const settled = (finished?: boolean) => {
        "worklet";
        if (!finished) return;
        // dropped where it was: nothing is drawn again, so it stops being the held row here
        if (to === index) holding.set(false);
        scheduleOnRN(reorder.drop, index, to);
      };
      // a dragged thing settles on a spring with the finger's own speed; Reduce Motion puts it there at once
      drag.set(
        reduced ? withTiming(there, tween(1), settled) : withSpring(there, { ...springs.release, velocity: e.velocityY, energyThreshold: SETTLED }, settled),
      );
    },
  });

  const scale = float ? FLOAT_SCALE : LIFT_SCALE;
  const style = useAnimatedStyle(() => {
    const up = holding.get();
    return {
      zIndex: up ? 5 : 0,
      transform: [{ translateY: up ? drag.get() : aside.get() }, { scale: 1 + (reduced ? 0 : (scale - 1) * lift.get()) }],
    };
  });
  // the raised card under the row, its colour and shadow fading in and out with the lift (switched on and off, they popped as the drop settled)
  const card = useAnimatedStyle(() => ({ opacity: lift.get() }));
  const shadow = float ? `0 14px 30px rgba(0,0,0,0.26), 0 0 0 1px ${colors.border.subtle}` : elevation.lift;

  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        ref={Platform.OS === "web" ? swallow : undefined}
        style={[style, styles.row]}
        onLayout={(e) => reorder.layout(index, e.nativeEvent.layout.height)}
      >
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.row, { backgroundColor: ground.bg.surfaceRaised, boxShadow: shadow }, card]}
        />
        {children}
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({ row: { borderRadius: 14 } });
