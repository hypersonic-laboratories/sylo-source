/**
 * The mark on the message Chat opened: a calm tint over its bubble (and the quote's words, inside it) that holds a couple of seconds and
 * eases out. In memory, drawn by whichever bubble has the id (./OpenMessageMark.tsx); never part of a row, so the layout never moves.
 * With Reduce Motion there is no easing: the mark is on, then gone.
 */
import { create } from "zustand";

/** How long the mark holds before it starts to ease out. */
export const MARK_HOLD_MS = 2200;
/** How long it takes to ease out. */
export const MARK_FADE_MS = 700;

export type MarkPhase = "on" | "fading" | "off";

/** When the mark starts to ease out and when it is gone, from the moment it was put on. */
export function markTimes(reduced: boolean): { readonly fadeAt: number; readonly endAt: number } {
  return reduced ? { fadeAt: MARK_HOLD_MS, endAt: MARK_HOLD_MS } : { fadeAt: MARK_HOLD_MS, endAt: MARK_HOLD_MS + MARK_FADE_MS };
}

/** The phase `elapsed` ms after the mark went on. */
export function markPhase(elapsed: number, reduced: boolean): MarkPhase {
  const { fadeAt, endAt } = markTimes(reduced);
  if (elapsed >= endAt) return "off";
  return elapsed >= fadeAt ? "fading" : "on";
}

export type Mark = { readonly id: string; readonly quote: string | undefined; readonly fading: boolean };

type Marking = { readonly mark: Mark | null };

export const useMessageMark = create<Marking>(() => ({ mark: null }));

let timers: ReturnType<typeof setTimeout>[] = [];

function stop() {
  for (const timer of timers) clearTimeout(timer);
  timers = [];
}

/** Marks the row `id` (its words `quote` too, where it has them), and lets the mark go on its own; a later mark replaces it. */
export function startMark(id: string, quote: string | undefined, reduced: boolean): void {
  stop();
  useMessageMark.setState({ mark: { id, quote, fading: false } });
  const { fadeAt, endAt } = markTimes(reduced);
  if (!reduced) timers.push(setTimeout(() => useMessageMark.setState({ mark: { id, quote, fading: true } }), fadeAt));
  timers.push(setTimeout(() => useMessageMark.setState({ mark: null }), endAt));
}

/** Takes the mark off at once: another chat came on screen, or the message is gone. */
export function clearMark(): void {
  stop();
  if (useMessageMark.getState().mark !== null) useMessageMark.setState({ mark: null });
}

// ───────────────────────────────────────── cards: a mark on a card, and bringing it into view

const cards = new Map<string, () => void>();

/** A card that can be marked says how it is brought into view (its place in the window, told to the transcript's reveal): until it unmounts. */
export function registerCard(id: string, reveal: () => void): () => void {
  cards.set(id, reveal);
  return () => {
    if (cards.get(id) === reveal) cards.delete(id);
  };
}

/** Brings the card marked `id` into view, its foot above the composer and its top under the header; nothing when it is not drawn. */
export function revealCard(id: string): void {
  cards.get(id)?.();
}
