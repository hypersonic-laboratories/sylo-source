/**
 * StayCard: one stay Sylo found (a hotel, an apartment), drawn from facts only,
 * in the strip as the flights are: Sylo's pick first with its reason, the others to swipe.
 *
 *   ┌──────────────────────────────────────────┐
 *   │ (M) Memmo Alfama                   $687   │  the stay's letter disc · name · the total
 *   │     ● Sylo’s pick           $229 a night  │  the pick · per night
 *   │ ● The only one by the river you can still │  the pick's reason, in Sylo's words
 *   │   cancel for free.                        │
 *   │ ⌖ Alfama · 4 min walk to the river        │  the area, and how near what you asked for
 *   │ ▦ Oct 12–15 · 3 nights                    │  dates and nights
 *   │ ⊟ Deluxe double · 1 queen bed             │  the room and the bed
 *   │ ↩ Free cancellation until Sat, Oct 10     │  in the success colour; or "Non-refundable"
 *   │ ★ 9.1/10 · 1,284 verified reviews on …    │  only when the site verifies its reviewers
 *   │ [          Choose this stay           ]   │  your choice goes out as your words
 *   └──────────────────────────────────────────┘
 *
 *   <StayCard card={c} pick name="Sylo" state="open" onChoose={…} position="Option 1 of 3" />
 *   <StayCard card={c} pick name="Sylo" ghost />     // the deal's twin in the air: no controls
 *
 * - The facts that decide a stay, and nothing else: dates and nights, the total and per night, the
 *   area, the room and bed, cancellation, and a rating only when it's verified.
 * - Equal height in the strip (it fills its slot; the act sits on the bottom edge, as the flights'
 *   acts line up). From xxxL text the total moves under the name (a price beside it squeezed the
 *   name onto three lines); the strip itself becomes a column of full-width cards at 1.6.
 * - "Choose this stay" says "Book Memmo Alfama." for you; the booking asks its yes on the money card
 *   (a slide and Face ID), as a flight's does. Prices never animate.
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { ChatCard } from "@/mock/events";
import { Text } from "@/ui";
import { useFontScale } from "../../../../ui/useFontScale";
import { ChooseButton, type FlightCardProps, styles as shared } from "../flight/parts";
import { dateRange, Fact, GLYPH, nights, OptionHead, RatingFact, Reason, ratingWords, shownRating } from "./parts";

export const STAY_PAD = 18;

/** "Free cancellation until Sat, Oct 10", or without the day when the source gave none. */
const freeCancel = (until?: string) => (until ? t`Free cancellation until ${until}` : t`Free cancellation`);
/** The total moves under the name from xxxL text (as the flight card's leg stacks); a place's price level too. */
export const STACK_AT = 1.3;

/** The whole card in one sentence for VoiceOver. */
export function spokenStay(card: ChatCard, pick: boolean, name: string): string {
  const s = card.stay!;
  return [
    s.near
      ? t`${{ title: card.title }}, ${{ type: s.type.toLowerCase() }} in ${{ area: s.area }}, ${{ near: s.near }}`
      : t`${{ title: card.title }}, ${{ type: s.type.toLowerCase() }} in ${{ area: s.area }}`,
    pick ? (card.reason ? t`${name}’s pick: ${{ reason: card.reason }}` : t`${name}’s pick`) : null,
    card.price
      ? [
          s.nights ? t`${{ price: card.price.display }} for ${{ nights: nights(s.nights) }}` : card.price.display,
          s.perNight && t`${{ price: s.perNight.display }} a night`,
          card.price.note,
        ]
          .filter(Boolean)
          .join(", ")
      : null,
    s.checkIn && s.checkOut ? t`${{ checkIn: s.checkIn }} to ${{ checkOut: s.checkOut }}` : (s.dates ?? null),
    [s.room, s.bed].filter(Boolean).join(", "),
    s.cancel ? (s.cancel.free ? freeCancel(s.cancel.until) : t`Non-refundable`) : null,
    s.note ?? null,
    shownRating(s.rating) ? ratingWords(s.rating).spoken : null,
  ]
    .filter(Boolean)
    .join(". ");
}

export function StayCard({ card, pick = false, name, state = "open", onChoose, ghost = false, position }: FlightCardProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const fontScale = useFontScale();
  const s = card.stay;
  if (!s) return null;
  const stacked = fontScale >= STACK_AT;
  const total = card.price ? (
    <View style={stacked ? shared.priceLeft : shared.priceTrail}>
      <Text variant="title.2" style={shared.tabular}>
        {card.price.display}
      </Text>
      {/* the per-night price and what the price is for ("total for 2 nights") both stay: the words a tap sends hold both */}
      {s.perNight ? (
        <Text variant="caption" color="tertiary" align={stacked ? "left" : "right"} style={shared.tabular}>
          {t`${{ price: s.perNight.display }} a night`}
        </Text>
      ) : null}
      {card.price.note ? (
        <Text variant="caption" color="tertiary" align={stacked ? "left" : "right"} style={shared.tabular}>
          {card.price.note}
        </Text>
      ) : null}
    </View>
  ) : null;

  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
      <View accessible={!ghost} accessibilityLabel={spokenStay(card, pick, name)} accessibilityHint={position} style={styles.body}>
        <OptionHead domain={s.domain} title={card.title} pick={pick} name={name} trailing={stacked ? null : total} below={stacked ? total : null} />
        {pick && card.reason ? <Reason text={card.reason} /> : null}
        <View style={styles.facts}>
          <Fact glyph={GLYPH.area} text={[s.area, s.near].filter(Boolean).join(" · ")} />
          {s.checkIn && s.checkOut && s.nights ? (
            <Fact glyph={GLYPH.dates} text={`${dateRange(s.checkIn, s.checkOut)} · ${nights(s.nights)}`} />
          ) : s.dates ? (
            <Fact glyph={GLYPH.dates} text={s.dates} />
          ) : null}
          {s.room || s.bed ? <Fact glyph={GLYPH.bed} text={[s.room, s.bed].filter(Boolean).join(" · ")} /> : null}
          {s.cancel?.free ? (
            <Fact glyph={GLYPH.cancel} text={freeCancel(s.cancel.until)} tone="good" />
          ) : s.cancel ? (
            <Fact glyph={GLYPH.locked} text={t`Non-refundable`} tone="quiet" />
          ) : null}
          {s.note ? <Fact glyph={GLYPH.note} text={s.note} /> : null}
          {shownRating(s.rating) ? <RatingFact rating={s.rating} /> : null}
        </View>
      </View>

      <View style={styles.flex} />
      <ChooseButton
        state={state}
        ghost={ghost}
        onChoose={onChoose}
        flight={card.title}
        label={t`Choose this stay`}
        spoken={{ act: `Choose ${card.title}`, chosen: t`You chose ${{ title: card.title }}` }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flex: 1, padding: STAY_PAD, borderRadius: radius.card, borderCurve: "continuous" },
  body: { gap: 16 },
  facts: { gap: 8 },
  flex: { flexGrow: 1, minHeight: 16 },
});
