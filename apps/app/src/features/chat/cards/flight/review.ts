/**
 * The flight card directions that were judged and not chosen (the founder kept the current card,
 * A · classic, on 2026-10-03). Saved for a later swap, like the tab-icon review sets, and only in
 * dev builds: FlightCard and CardsStrip reach this module through a `__DEV__`-guarded require, so
 * Metro drops it (and everything it imports) from release bundles.
 *
 *   b · pass        a boarding pass: airport codes as the hero, a perforated stub with date, seat, price
 *   c · timeline    an itinerary read top to bottom: times in a column, a rail between the airports
 *   d · editorial   price first in big type, the flight as two sentences, a quiet footer act
 *   e · compact     every option as a row in one card, the pick open: compare without swiping
 *
 * See them: /lab?section=flights (chips), or /chat?state=cards&flightcard=pass.
 */
import type { ComponentType } from "react";

import { FlightList } from "./Compact";
import { FlightEditorial } from "./Editorial";
import { FlightPass } from "./Pass";
import type { FlightCardProps } from "./parts";
import type { FlightStyle } from "./style";
import { FlightTimeline } from "./Timeline";

/** One card per design (compact isn't a card: CardsStrip draws `FlightList` for it). */
export const DESIGNS: Partial<Record<FlightStyle, ComponentType<FlightCardProps>>> = {
  pass: FlightPass,
  timeline: FlightTimeline,
  editorial: FlightEditorial,
};

export { FlightList };
