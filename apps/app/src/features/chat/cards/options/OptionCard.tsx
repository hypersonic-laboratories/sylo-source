/**
 * OptionCard: one option in the strip, by its kind: a flight, a stay, a place. The strip and the
 * deal's flight layer draw this, so a twin in the air is the very card that lands.
 *
 *   <OptionCard card={c} pick name="Sylo" state="open" onChoose={…} position="Option 1 of 3" />
 *
 * Every kind takes the same props (flight/parts' FlightCardProps) and the same choose button, so
 * choosing, stepping back and the pick's light work the same whatever was dealt.
 */
import type { ChatCard } from "@/mock/events";

import { FlightCard } from "../FlightCard";
import type { FlightCardProps } from "../flight/parts";
import { PlaceCard } from "./PlaceCard";
import { StayCard } from "./StayCard";

export function OptionCard(props: FlightCardProps) {
  switch (props.card.kind) {
    case "stay":
      return <StayCard {...props} />;
    case "place":
      return <PlaceCard {...props} />;
    default:
      return <FlightCard {...props} />;
  }
}

/** What a set of options is called, in the strip's words: "3 stays", "2 places", "4 flights". */
export function optionsNoun(cards: ChatCard[], n: number): string {
  const kind = cards[0]?.kind;
  const one = kind === "stay" ? "stay" : kind === "place" ? "place" : kind === "flight" ? "flight" : "option";
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

/** The name a choice is known by ("TAP 1331", "Memmo Alfama", "Casa Lume"). */
export function optionName(card: ChatCard): string {
  return card.flight?.flight ?? card.title;
}
