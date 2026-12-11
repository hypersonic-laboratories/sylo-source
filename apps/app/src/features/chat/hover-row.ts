/**
 * Which message's actions are up on a computer (./HoverActions.tsx): the message the pointer is over, and the one whose pill or menu is open.
 * One at a time, so moving down the chat moves them from message to message; and they wait a moment after the pointer leaves, so crossing the
 * room between a bubble and its actions (or overshooting them) never loses them. They went at once before, faster than a hand reaches them.
 *
 * While a wheel turns (a mouse's, a trackpad's two fingers and its glide), the rows slide under a pointer that is not moving: the one it comes to rest
 * on shows its actions once the wheel rests, or at once when the pointer really moves or presses, never one by one as they pass under it (each was a
 * render of its actions, about 16 a second while the thread scrolled). Only the actions wait: the rows take every click, selection and swipe as ever.
 *
 *   hoverRow.enter(id) · hoverRow.leave(id) · hoverRow.pin(id | null) · hoverRow.wheel() · hoverRow.moved()
 *   const up = useHoverRow((s) => s.shown === id || s.pinned === id);
 */
import { create } from "zustand";

/** How long a message's actions stay after the pointer leaves it: room to reach them, and no flicker between two messages. */
export const LINGER_MS = 450;

type HoverRow = { shown: string | null; pinned: string | null };

export const useHoverRow = create<HoverRow>()(() => ({ shown: null, pinned: null }));

/** How long after a wheel's last notch the row under the pointer shows its actions: longer than the gap between two notches of one scroll. */
export const WHEEL_REST_MS = 150;

let leaving: ReturnType<typeof setTimeout> | undefined;
/** Set while a wheel turns: until it rests, the row the pointer is over is held in `under`, not shown. */
let wheeling: ReturnType<typeof setTimeout> | undefined;
let under: string | null = null;

function show(id: string): void {
  clearTimeout(leaving);
  leaving = undefined;
  if (useHoverRow.getState().shown !== id) useHoverRow.setState({ shown: id });
}

function rest(): void {
  clearTimeout(wheeling);
  wheeling = undefined;
  const id = under;
  under = null;
  if (id !== null) show(id);
}

export const hoverRow = {
  /** The pointer is on a message (its bubble or its actions): its actions show, and another message's go at once; while a wheel turns, once it rests. */
  enter(id: string): void {
    if (wheeling !== undefined) {
      under = id;
      return;
    }
    show(id);
  },
  /** The pointer left it: its actions go after `LINGER_MS`, unless it comes back, or another message takes them, first. */
  leave(id: string): void {
    if (under === id) under = null;
    clearTimeout(leaving);
    leaving = setTimeout(() => {
      leaving = undefined;
      if (useHoverRow.getState().shown === id) useHoverRow.setState({ shown: null });
    }, LINGER_MS);
  },
  /** A pill or a menu of this message's is open (null: none): its actions stay while it is, wherever the pointer goes. */
  pin(id: string | null): void {
    useHoverRow.setState({ pinned: id });
  },
  /** A wheel turned over the chat: rows the pointer comes to wait until WHEEL_REST_MS after the last notch. */
  wheel(): void {
    clearTimeout(wheeling);
    wheeling = setTimeout(rest, WHEEL_REST_MS);
  },
  /** The pointer really moved or pressed: what it is over is pointed at, at once. */
  moved(): void {
    if (wheeling !== undefined) rest();
  },
};
