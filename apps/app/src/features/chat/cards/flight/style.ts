/**
 * Which flight card design Chat draws. Decided 2026-10-03: A · classic (the founder kept the current
 * card after judging five). The others are saved in review.ts, dev builds only.
 * Every design takes the same props and the same facts; only the layout differs.
 *
 *   a · classic     the design: disc, price, the route as an arc, a full-width button
 *   b · pass        a boarding pass: airport codes as the hero, a perforated stub with date, seat, price
 *   c · timeline    an itinerary read top to bottom: times in a column, a rail between the airports
 *   d · editorial   price first in big type, the flight as two sentences, a quiet footer act
 *   e · compact     every option as a row in one card, the pick open: compare without swiping
 *
 * Dev: `?flightcard=classic|pass|timeline|editorial|compact` on /chat switches it, `&flightstack=1`
 * stacks the strip into a column, `&strip=<index>` starts the strip scrolled to that card; they stick
 * until changed. Release builds draw the default.
 */
import { create } from "zustand";

export const FLIGHT_STYLES = ["classic", "pass", "timeline", "editorial", "compact"] as const;
export type FlightStyle = (typeof FLIGHT_STYLES)[number];

/** The design (the founder's choice); release builds never draw another. */
const DEFAULT: FlightStyle = "classic";

const useStyle = create<{ style: FlightStyle; stack: boolean; at: number }>(() => ({ style: DEFAULT, stack: false, at: 0 }));

/**
 * Dev only: switch the design (unknown keys and release builds are ignored). `stack` lays the strip
 * out as a column of full-width cards (as at accessibility sizes), so one screenshot shows them all.
 */
export function setFlightStyle(key: string | undefined, stack?: boolean, at?: number) {
  if (!__DEV__) return;
  // `at`: the strip starts scrolled to that card (0 = the first), so each card can be shot whole
  if (at !== undefined && useStyle.getState().at !== at) useStyle.setState({ at });
  if (key && (FLIGHT_STYLES as readonly string[]).includes(key) && useStyle.getState().style !== key) useStyle.setState({ style: key as FlightStyle });
  if (stack !== undefined && useStyle.getState().stack !== stack) useStyle.setState({ stack });
}

export function useFlightStyle(): FlightStyle {
  return useStyle((s) => s.style);
}

/** Dev only: the card the strip starts scrolled to (`?strip=<index>`). */
export function useFlightStripAt(): number {
  return useStyle((s) => s.at);
}

/** Dev only: the strip drawn as a column (review screenshots). */
export function useFlightStack(): boolean {
  return useStyle((s) => s.stack);
}

/** Designs whose shape a lapping light would cut across (the pass's notches) or that aren't one card. */
export function lapsLight(style: FlightStyle): boolean {
  return style !== "pass" && style !== "compact";
}
