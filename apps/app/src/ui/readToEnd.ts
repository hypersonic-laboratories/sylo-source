/**
 * Whether a scroller's end has been in view, for a button that must wait until all of what it grants has been read (a command a coding
 * program asks to run). One rule for every card that does this:
 *
 * - The end counts only as measured for what is shown now. `of` names it (the question, and whether it is shown whole), and a reading of
 *   another `of` is nothing: a new question in the same card, or a card that has only now become readable, starts unread in the same render,
 *   never for a frame on the last one's measurements.
 * - A reading is the room the scroller has, the height of what it holds and how far it is scrolled. Nothing is read before both have been
 *   measured, so an unmeasured box is unread. When the room or the words change (a resize, a larger text size) the reading is the new one,
 *   so a box that fitted and now overflows is unread again until its end is reached.
 * - A screen reader's own scroll gestures move the scroller and fire `onScroll`, as a finger does; that is how it reaches the end.
 */
import { useState } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";

/** How close to its end (pt) a scroller counts as at it: a fraction of a point is rounding, a line of text is not. */
export const END_SLACK = 4;

export interface Reading {
  readonly of: string;
  readonly room: number;
  readonly whole: number;
  readonly y: number;
}

/** What a scroller reports of itself: the room it has, the height of what it holds, how far it is scrolled. */
export interface Measures {
  readonly room?: number;
  readonly whole?: number;
  readonly y?: number;
}

export const unread = (of: string): Reading => ({ of, room: 0, whole: 0, y: 0 });

/** What a scroller has measured, kept for `of` only: a reading of anything else starts over. */
export function measured(was: Reading, of: string, change: Measures): Reading {
  return { ...(was.of === of ? was : unread(of)), ...change };
}

/** Whether the end of what the scroller holds has been in view, as last measured for `of`. */
export function atEnd(reading: Reading, of: string): boolean {
  return reading.of === of && reading.room > 0 && reading.whole > 0 && reading.whole - reading.room - reading.y <= END_SLACK;
}

export interface ReadToEnd {
  /** What this reading is of, as given: the key for the scroller. */
  readonly of: string;
  readonly atEnd: boolean;
  /** Measured, and more of it waits below: what a fade at the foot says. */
  readonly more: boolean;
  /** For the scroller itself; give it `key={of}` too, so it measures afresh and lays out again with the new words. */
  readonly scroll: {
    readonly onLayout: (e: LayoutChangeEvent) => void;
    readonly onContentSizeChange: (width: number, height: number) => void;
    readonly onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
    readonly scrollEventThrottle: number;
  };
}

export function useReadToEnd(of: string): ReadToEnd {
  const [reading, setReading] = useState<Reading>(() => unread(of));
  const set = (change: Measures) => setReading((was) => measured(was, of, change));
  const end = atEnd(reading, of);
  return {
    of,
    atEnd: end,
    more: !end && reading.of === of && reading.room > 0 && reading.whole > 0,
    scroll: {
      onLayout: (e) => set({ room: e.nativeEvent.layout.height }),
      onContentSizeChange: (_width, height) => set({ whole: height }),
      onScroll: (e) => set({ y: e.nativeEvent.contentOffset.y }),
      scrollEventThrottle: 32,
    },
  };
}
