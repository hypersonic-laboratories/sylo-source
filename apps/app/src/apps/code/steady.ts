/**
 * The sidebar's order held still. Rows are sorted by last activity, and sessions that work together each write every few seconds, so a fresh sort trades their places
 * between the look and the click. The order shown is the one already on screen: a session that is new takes its place at once, a session that left is gone, and the rest
 * are sorted again at most once a minute and never while a pointer or finger is on the list. A session that starts waiting on the person rises at once (when nothing is
 * touching the list), because it is the row they should see.
 */
import { useRef } from "react";
import { clockNow } from "@/features/things/time";
import { needsYou, type Session } from "./model";

export const STEADY_MS = 60_000;

export interface Held {
  readonly keys: readonly string[];
  /** When the rows last took the fresh sort (ms). */
  readonly at: number;
  /** The sessions that were waiting on the person when the order was last set, so one that starts to wait is told from one that already did. */
  readonly waiting: readonly string[];
}

/** `fresh` is the sorted list now; the result lists the same sessions in the order to show. */
export function steady(held: Held | undefined, fresh: readonly Session[], now: number, touching: boolean): { list: Session[]; held: Held } {
  const byKey = new Map(fresh.map((s) => [s.key, s]));
  const waiting = fresh.filter((s) => needsYou(s.state)).map((s) => s.key);
  const wasWaiting = new Set(held?.waiting);
  const newlyWaiting = waiting.some((k) => !wasWaiting.has(k) && held?.keys.includes(k));
  if (!held || (!touching && (newlyWaiting || now - held.at >= STEADY_MS))) {
    return { list: [...fresh], held: { keys: fresh.map((s) => s.key), at: now, waiting } };
  }
  const keys = held.keys.filter((k) => byKey.has(k));
  const had = new Set(keys);
  fresh.forEach((s, i) => {
    if (!had.has(s.key)) keys.splice(Math.min(i, keys.length), 0, s.key);
  });
  const list = keys.map((k) => byKey.get(k) as Session);
  // a row that started to wait while a finger was down stays out of `waiting`, so it rises when the finger lifts; one that stopped waiting leaves it
  const known = new Set(held.keys);
  const still = waiting.filter((k) => wasWaiting.has(k) || !known.has(k));
  return { list, held: { keys, at: held.at, waiting: still } };
}

/** The held order, and the props for the view that holds the list: while a pointer or finger is on it the order does not change. */
export function useSteady(fresh: Session[]) {
  const state = useRef<{ held: Held | undefined; touching: boolean }>({ held: undefined, touching: false });
  const { list, held } = steady(state.current.held, fresh, clockNow(), state.current.touching);
  state.current.held = held;
  const on = () => {
    state.current.touching = true;
  };
  const off = () => {
    state.current.touching = false;
  };
  return { list, on: { onTouchStart: on, onTouchEnd: off, onTouchCancel: off, onPointerEnter: on, onPointerLeave: off } };
}
