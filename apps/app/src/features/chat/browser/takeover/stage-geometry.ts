// The stage's size, and what the device's keyboard does to it, in one place.
//
// The stage is measured by the layout (`onLayout`), and the layout is the screen's own. Two rules keep that from ever becoming a loop:
//   1. A measurement that says what is already known changes nothing (whole points, and the same object back), so a screen that lays out many times in a
//      second, as it does while the keyboard slides, draws only when its numbers moved.
//   2. What is worked out from a measurement (`lifted`, the shape told to the page) never feeds the layout it came from. The layout may follow `raised`, which
//      comes from the keyboard's own events and not from a measurement; `lifted` is for the picture.
// The height the stage had before the keyboard took the bottom of it is kept in the same state as the measurement (no effect passes it on) and with the
// window it was measured in, so a turn of the phone, a fold or a split screen never leaves one window's height standing for another's.
import { useCallback, useEffect, useState } from "react";

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** A sliver of lost height (the floating keyboard of an emulator, a split screen) is not a keyboard: the picture refits. */
export const LIFT_MIN = 100;

/**
 * Whether everything round the stage folds away: a phone turned to landscape with the device's keyboard up. The keyboard takes more than half of the short side
 * there, and the stage keeps what is left, so the status bar, the margins and the column of buttons give up theirs (one rule for every phone, not a size).
 */
export const chromeFolds = (landscape: boolean, raised: boolean): boolean => landscape && raised;

/** What the screen hears of the device's keyboard: the two events its coming and going give. Each returns what takes the listener away. */
export interface KeyboardWords {
  onShow(listener: () => void): () => void;
  onHide(listener: () => void): () => void;
}

interface Fit {
  readonly height: number;
  /** The window it was measured in. */
  readonly window: string;
}

export interface Geometry {
  readonly size: Size;
  /** The device's keyboard is up (its events say so; it is not worked out from any size). */
  readonly raised: boolean;
  /** The stage's height with no keyboard over it, as last measured, and the window it was measured in. */
  readonly fit: Fit;
}

type Action = { type: "laid"; size: Size; window: string } | { type: "raised"; raised: boolean };

const NONE: Fit = { height: 0, window: "" };

export const emptyGeometry: Geometry = { size: { width: 0, height: 0 }, raised: false, fit: NONE };

const whole = (size: Size): Size => ({ width: Math.round(size.width), height: Math.round(size.height) });

export function geometryAfter(state: Geometry, action: Action): Geometry {
  if (action.type === "raised") {
    return state.raised === action.raised ? state : { ...state, raised: action.raised };
  }
  const size = whole(action.size);
  const same = size.width === state.size.width && size.height === state.size.height;
  // with no keyboard over it the stage is as tall as the screen lets it be: that is the height the picture is fitted to
  const fit =
    !state.raised && size.height > 0 && (state.fit.height !== size.height || state.fit.window !== action.window)
      ? { height: size.height, window: action.window }
      : state.fit;
  return same && fit === state.fit ? state : { ...state, size, fit };
}

export interface StageGeometry {
  /** The stage as last measured, in whole points. */
  readonly size: Size;
  readonly raised: boolean;
  /** The keyboard took the bottom of the stage by more than a sliver, and the height before it is known for this window. */
  readonly lifted: boolean;
  /** The stage's height before the keyboard (0 when it is not known for this window). */
  readonly fitHeight: number;
  /** Told by the layout; a measurement that is already known changes nothing. */
  measure(size: Size): void;
}

/**
 * `window` is the window's own size: it names the window a remembered height was measured in. `keyboard` must be a stable object (a module's constant).
 */
export function useStageGeometry(window: Size, keyboard: KeyboardWords): StageGeometry {
  // (state, not a reducer: a word that changes nothing is dropped by React before it draws, where a reducer's is drawn once to find that out)
  const [state, setState] = useState(emptyGeometry);
  const dispatch = useCallback((action: Action) => setState((current) => geometryAfter(current, action)), []);
  const key = `${Math.round(window.width)}x${Math.round(window.height)}`;
  useEffect(() => {
    const away = [keyboard.onShow(() => dispatch({ type: "raised", raised: true })), keyboard.onHide(() => dispatch({ type: "raised", raised: false }))];
    return () => {
      for (const remove of away) remove();
    };
  }, [keyboard, dispatch]);
  const measure = useCallback((size: Size) => dispatch({ type: "laid", size, window: key }), [key, dispatch]);
  const fitHeight = state.fit.window === key ? state.fit.height : 0;
  const lifted = state.raised && fitHeight > 0 && fitHeight - state.size.height > LIFT_MIN;
  return { size: state.size, raised: state.raised, lifted, fitHeight, measure };
}
