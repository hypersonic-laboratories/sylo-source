/**
 * A tab page's scroll edge: tell it where the page scrolls, and the header fade comes in as something goes under it.
 *
 *   const edge = useScrollEdge(onScroll);                 // the page's own handler, if it has one
 *   <ScrollView onScroll={edge.onScroll} scrollEventThrottle={16} …/>
 *   <ScrollEdge progress={edge.progress} />               // nav/TabTitle.tsx
 *
 * The fade's strength is a shared value, written straight from the scroll event: a scroll costs no re-render of the page.
 *
 * The bottom edge too: the scroll position, with the page's content size and layout, says whether the page runs on past the bar (nav/under-bar.ts), so the bar blurs
 * a page while something is under it and not a page that has scrolled to its end or fits the screen. Said on a change only. Each of the three is its own event stream
 * (more rows at the end, a rotation move nothing the scroll events carry), so the scroller takes all three:
 *
 *   <ScrollView onScroll={edge.onScroll} onContentSizeChange={edge.onContentSizeChange} onLayout={edge.onLayout} …/>
 */
import { useCallback } from "react";
import type { LayoutChangeEvent } from "react-native";
import { useAnimatedScrollHandler, useSharedValue } from "react-native-reanimated";

import { scrollProgress } from "./tab-edge";
import { useBarMeasure } from "./under-bar";

/** What a page's scroll handler takes: RN's scroll event (the fade and the bar read only how far the page has scrolled; its sizes come from onLayout and onContentSizeChange). */
export type ScrollEdgeEvent = { nativeEvent: { contentOffset: { y: number }; contentSize: { height: number }; layoutMeasurement: { height: number } } };

export function useScrollEdge<E extends ScrollEdgeEvent = ScrollEdgeEvent>(next?: (e: E) => void) {
  const progress = useSharedValue(0);
  const bar = useBarMeasure();
  const barScroll = bar.onScroll;
  const { offset, measuring } = bar;
  const onScroll = useCallback(
    (e: E) => {
      progress.value = scrollProgress(e.nativeEvent.contentOffset.y);
      barScroll(e);
      next?.(e);
    },
    [next, progress, barScroll],
  );
  // for a scroller that runs worklets (an Animated one, or the keyboard-aware one, which composes the page's handler with its own): its position, on the UI thread. The
  // sizes come from the scroller's onLayout and onContentSizeChange, and the bar's reaction (nav/under-bar) reads all three there: nothing is sent to JS from here.
  const worklet = useAnimatedScrollHandler({
    onScroll: (e) => {
      progress.value = scrollProgress(e.contentOffset.y);
      if (measuring) offset.value = e.contentOffset.y;
    },
  });
  // a scroller that has just mounted starts at the top: the fade and the bar start there too, not where the scroller it replaced was left (see useBarMeasure)
  const barRewind = bar.rewind;
  const rewind = useCallback(() => {
    progress.value = 0;
    barRewind();
  }, [progress, barRewind]);
  return { progress, onScroll, worklet, rewind, onContentSizeChange: bar.onContentSizeChange, onLayout: bar.onLayout };
}

type Sizes = { onLayout: (e: LayoutChangeEvent) => void; onContentSizeChange: (w: number, h: number) => void };

/**
 * A scroller that also takes the dev scroll (dev/useDevScroll: `?y=` parks a page for a shot) has ONE onLayout and ONE onContentSizeChange, and both want them:
 * `{...withEdgeSizes(edge, devScroll)}` in place of `{...devScroll}` hands the scroller both, so spreading one over the other can never unwire the bar.
 */
export function withEdgeSizes<D extends Partial<Sizes>>(edge: Sizes | undefined, dev: D): D & Sizes {
  return {
    ...dev,
    onLayout: (e: LayoutChangeEvent) => {
      edge?.onLayout(e);
      dev.onLayout?.(e);
    },
    onContentSizeChange: (w: number, h: number) => {
      edge?.onContentSizeChange(w, h);
      dev.onContentSizeChange?.(w, h);
    },
  };
}
