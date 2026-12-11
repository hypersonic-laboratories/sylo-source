/**
 * Whether anything is under the bar. The bar's frost is a live blur of the page behind it, and on Android that blur is dear: expo-blur's Dimezis BlurView
 * keeps it on a RenderEffect node as big as the whole BlurTarget, so every frame in which ANYTHING in the tab's content changes (a streamed word, a caret
 * blink, a card appearing, the drawer sliding the app) re-renders the whole screen into a 1080 x 2400 offscreen layer ("drawLayer [BlurView node]",
 * "flush layers") for a strip a hundred points tall. With nothing under the bar, a blur of the page's own wash is the same pixels as the frost tint drawn
 * over it (expo-blur paints that tint as a flat background with the blur off), so the live blur is run only while something is.
 *
 * "Something is under the bar" is a state of the page, not a property of its tab, so the page says it. A surface in a tab claims it:
 *
 *   const scroll = useBarScroll();                     // a plain scroller: onScroll, onContentSizeChange and onLayout say whether it runs past the bar
 *   useBarClaim(false);                                // a surface that ends above the bar (Chat's column: the list and composer stop at it)
 *   const edge = useScrollEdge();                      // every tab page's scroller already says it, from its scroll events (nav/useScrollEdge)
 *
 * A tab with no claim is unknown, and unknown counts as content: the blur stays on. A tab with claims has the blur on when any of them says so, so a
 * surface that covers part of the tab and does scroll under the bar (Chat's open-message sheet) turns it on over Chat's own "clear".
 * Claims are the tab's (TabContext), taken while the surface is mounted.
 */
import { use, useCallback, useEffect, useId, useRef } from "react";
import { Platform } from "react-native";
import { useAnimatedReaction, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { useScreenFocused } from "@/design/useReducedMotion";

import { BarKeyContext, TabContext } from "./tabs";
import { barReading, claim } from "./under-bar-state";

export { barReading, runsPastBar, underBar, useBarClaims, useUnderBar } from "./under-bar-state";

/**
 * Says this surface's state to the tab: `report(true)` has content under the bar, `report(false)` is clear. Stable; a value it already said is not said again (a scroll
 * event per frame must not write the shared store per frame).
 *
 * A claim counts only while its screen is in front. Covered by another screen of the tab (a sheet, a pushed page), it is dropped, and sent again when it comes back; so
 * a screen opened over a list that has not said anything yet leaves the tab with no claim, which is unknown, and the blur stays on. Every screen is safe by default.
 * (Surfaces of the same screen, Chat's column and its open-message sheet, are all in front together and add up.)
 */
export function useBarReport(): (under: boolean) => void {
  const tab = use(TabContext) ?? use(BarKeyContext);
  const owner = useId();
  const focused = useScreenFocused();
  const last = useRef<boolean | null>(null);
  const front = useRef(focused);
  front.current = focused;
  useEffect(() => {
    if (!tab) return;
    if (focused) {
      if (last.current !== null) claim(tab, owner, last.current);
    } else claim(tab, owner, null);
  }, [tab, owner, focused]);
  // A report is a message that can outlive its sender: the UI thread's answer is mailed to JS (scheduleOnRN), and Reanimated stops the mapper that sends it with
  // a runOnUI of its own, so one already on its way lands AFTER this cleanup. Nothing would ever remove the claim it made (owners are per instance), so once the
  // surface has gone, whatever channel a report comes through, it says nothing. (A ref the effect sets, not a cleared `front`: an effect replay, StrictMode's,
  // sets it again, where a cleared `front` would leave a surface that is still mounted silent for good.)
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (tab) claim(tab, owner, null);
    };
  }, [tab, owner]);
  return useCallback(
    (under: boolean) => {
      if (last.current === under) return;
      last.current = under;
      if (tab && front.current && alive.current) claim(tab, owner, under);
    },
    [tab, owner],
  );
}

/** A surface whose state does not change while it is mounted: `useBarClaim(false)` for one that ends above the bar. */
export function useBarClaim(under: boolean) {
  const report = useBarReport();
  useEffect(() => report(under), [report, under]);
}

type ScrollEventLike = { nativeEvent: { contentOffset: { y: number } } };

/**
 * A scroller's whole state, and ONE reading of it. The scroller's position, its viewport's height and its content's height are shared values, each written by the one
 * event stream that owns it:
 *  - `offset` by the scroll events (the JS handler below, or the UI thread's worklet in nav/useScrollEdge, which writes only this),
 *  - `viewport` by the scroller's layout (a rotation, a split screen),
 *  - `content` by its content-size changes (a list loading more at the end, a refresh).
 * No event copies another stream's field, so a late message from one cannot roll another back. RN sends no scroll event for a size change unless the offset
 * moves, which is why the sizes have their own streams.
 *
 * The answer ("does it run past the bar") is computed once, on the UI thread, by a reaction on the three, and JS is messaged only when the answer changes, from
 * the first layout on. Nothing on the JS side holds the last answer but the claim (`useBarReport`).
 */
export function useBarMeasure() {
  const report = useBarReport();
  // Only Android has a bar that reads the claims (nav/sylonav/NavGlass.android.tsx); iOS and web draw the same frost whatever is under it. There the scroller's events
  // cost nothing: no write per scroll event, and the reaction has no input that ever changes. `measuring` is for the scroll handler that runs on the UI thread.
  const measuring = Platform.OS === "android";
  const offset = useSharedValue(0);
  const viewport = useSharedValue(0);
  const content = useSharedValue(0);
  useAnimatedReaction(
    () => barReading({ offset: offset.value, viewport: viewport.value, content: content.value }),
    (now, before) => {
      if (now !== null && now !== before) scheduleOnRN(report, now);
    },
    [report],
  );
  const onScroll = useCallback(
    (e: ScrollEventLike) => {
      if (measuring) offset.value = e.nativeEvent.contentOffset.y;
    },
    [offset, measuring],
  );
  const onContentSizeChange = useCallback(
    (_w: number, h: number) => {
      if (measuring) content.value = h;
    },
    [content, measuring],
  );
  const onLayout = useCallback(
    (e: { nativeEvent: { layout: { height: number } } }) => {
      if (measuring) viewport.value = e.nativeEvent.layout.height;
    },
    [viewport, measuring],
  );
  // A scroller that mounts starts at the top, whatever the position the last one left (RN sends no scroll event for a mount): the host that swaps one scroller for
  // another under the same bar says so (Mepedia's column and wide layouts).
  const rewind = useCallback(() => {
    if (measuring) offset.value = 0;
  }, [offset, measuring]);
  return { onScroll, onContentSizeChange, onLayout, rewind, offset, measuring };
}

/** For a plain scroller: spread it on the ScrollView. */
export function useBarScroll() {
  const { onScroll, onContentSizeChange, onLayout } = useBarMeasure();
  return { onScroll, onContentSizeChange, onLayout, scrollEventThrottle: 16 };
}
