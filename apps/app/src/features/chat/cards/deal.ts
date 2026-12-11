/**
 * The deal as a tiny store: where the header hedgehog is, and which cards are in the air.
 *
 * Why a flight layer: the cards are dealt FROM the header bust, but the transcript sits under the
 * header (its canvas fade would swallow a card leaving the bust). So each card flies as a twin in a
 * layer above the header ("hero teleport flight only for the origin") and lands exactly on
 * its measured slot; on the landing frame the real card takes its place (same component, same
 * size, same transform), so the swap is invisible (hide the swap).
 */
import { create } from "zustand";

import type { ChatCard } from "@/mock/events";

export type Rect = { x: number; y: number; w: number; h: number };

export type Flight = {
  key: string;
  card: ChatCard;
  pick: boolean;
  /** The slot, in window coordinates (untransformed). */
  to: Rect;
  /** ms after launch. */
  delay: number;
  /** Starting tilt (deg), seeded from the card id. */
  tilt: number;
  /** The slot's resting reading (off-centre cards sit at .96 / .88). */
  endScale: number;
  endOpacity: number;
  /** Fire a `select` haptic as it lands (<= 3 per deal). */
  tick: boolean;
};

type DealStore = {
  /** Centre of the header bust, in window coordinates. */
  origin: { x: number; y: number } | null;
  flights: Flight[];
  /** Keys that have landed (the strip shows its real card for these). */
  landed: Record<string, true>;
  setOrigin: (o: { x: number; y: number }) => void;
  launch: (flights: Flight[]) => void;
  land: (key: string) => void;
  clear: () => void;
};

export const useDeal = create<DealStore>()((set) => ({
  origin: null,
  flights: [],
  landed: {},
  setOrigin: (origin) => set({ origin }),
  launch: (flights) => set((s) => ({ flights: [...s.flights.filter((f) => !flights.some((n) => n.key === f.key)), ...flights] })),
  land: (key) => set((s) => ({ landed: { ...s.landed, [key]: true }, flights: s.flights.filter((f) => f.key !== key) })),
  clear: () => set({ flights: [], landed: {} }),
}));

/** ±6°, the side seeded from the id: the same card always tilts the same way. */
export function seededTilt(id: string) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) % 2 === 0 ? -6 : 6;
}
