/**
 * PlaceCard: a place Sylo suggests (restaurants first), drawn from facts only,
 * in the strip as the flights and stays are: Sylo's pick first, the others to swipe.
 *
 *   ┌──────────────────────────────────────────┐
 *   │ (C) Casa Lume                      $$$$   │  the place's letter disc · name · price level
 *   │     ● Sylo’s pick                         │
 *   │ ⑂ Portuguese restaurant · Harbord Village │  what it is, where
 *   │ ⚲ 8 min walk · open 5 – 11 PM             │  the distance, the hours that matter
 *   │ ⚇ Table for 4 at 8 PM                     │  what's free for you
 *   │ ★ 4.7/5 · 412 verified reviews on …       │  only when the site verifies its reviewers
 *   │ ┌───────────────────────────────────────┐ │
 *   │ │ ✓ A quiet back room · Your ways        │ │  why it's here, each reason tied to the way
 *   │ │ ✓ Close enough to walk · Your ways     │ │  in Your ways it answers
 *   │ │ ✓ No shellfish on the menu, for Sam    │ │
 *   │ │ – Loud after 9, say 6 of 41 reviews    │ │  a caveat, said plainly
 *   │ └───────────────────────────────────────┘ │
 *   │ [           Reserve a table            ]  │  your choice goes out as your words
 *   └──────────────────────────────────────────┘
 *
 *   <PlaceCard card={c} pick name="Sylo" state="open" onChoose={…} position="Option 1 of 2" />
 *
 * - What it is, the price level, the distance, the hours, and why Sylo picked it (the founder's
 *   list). The why is the card's point: each reason that comes from one of your ways says so ("Your
 *   ways"), so you can see where its taste came from; a caveat is never left out.
 * - "Reserve a table" says "Reserve a table at Casa Lume." for you, and the errand goes on: Sylo
 *   holds the table and asks its yes on its own card (what the restaurant gets, the no-show rule).
 * - Equal height in the strip; a rating only when it's verified.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { concentric, radius, typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { ChatCard } from "@/mock/events";
import { Text } from "@/ui";
import { useFontScale } from "../../../../ui/useFontScale";
import { ChooseButton, type FlightCardProps } from "../flight/parts";
import { unbroken, useFirstLine } from "../parts";
import { Fact, GLYPH, levelWord, OptionHead, PriceLevel, RatingFact, ratingWords, shownRating } from "./parts";
import { STACK_AT, STAY_PAD } from "./StayCard";

/** The whole card in one sentence for VoiceOver. */
export function spokenPlace(card: ChatCard, pick: boolean, name: string): string {
  const p = card.place!;
  return [
    p.area ? t`${{ title: card.title }}, ${{ category: p.category }} in ${{ area: p.area }}` : t`${{ title: card.title }}, ${{ category: p.category }}`,
    pick ? t`${name}’s pick` : null,
    t`Price: ${{ level: levelWord(p.priceLevel) }}`,
    `${p.distance}, ${p.hours}`,
    p.table ?? null,
    shownRating(p.rating) ? ratingWords(p.rating).spoken : null,
    ...p.why.map((w) => (w.way ? t`${{ text: w.text }}, from your ways: ${{ way: w.way }}` : w.text)),
    p.caveat ? t`Worth knowing: ${{ caveat: p.caveat }}` : null,
  ]
    .filter(Boolean)
    .join(". ");
}

export function PlaceCard({ card, pick = false, name, state = "open", onChoose, ghost = false, position }: FlightCardProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const stacked = useFontScale() >= STACK_AT;
  const p = card.place;
  if (!p) return null;
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
      <View accessible={!ghost} accessibilityLabel={spokenPlace(card, pick, name)} accessibilityHint={position} style={styles.body}>
        {/* from xxxL the price level moves under the name, as a stay's total does: beside it, it
            squeezed "Casa Lume" into a column one letter wide at AX5 */}
        <OptionHead
          domain={p.domain}
          title={card.title}
          pick={pick}
          name={name}
          trailing={stacked ? null : <PriceLevel level={p.priceLevel} />}
          below={stacked ? <PriceLevel level={p.priceLevel} align="left" /> : null}
        />
        <View style={styles.facts}>
          <Fact glyph={GLYPH.food} text={[p.category, p.area].filter(Boolean).join(" · ")} />
          <Fact glyph={GLYPH.walk} text={`${p.distance} · ${lowerFirst(together(p.hours))}`} />
          {p.table ? <Fact glyph={GLYPH.table} text={p.table} /> : null}
          {shownRating(p.rating) ? <RatingFact rating={p.rating} /> : null}
        </View>
        {p.why.length || p.caveat ? (
          <View style={[styles.why, { backgroundColor: colors.bg.sunken }]}>
            {p.why.map((w) => (
              <Why key={w.text} text={w.text} way={w.way} />
            ))}
            {p.caveat ? <Why text={p.caveat} caveat /> : null}
          </View>
        ) : null}
      </View>

      <View style={styles.spacer} />
      <ChooseButton
        state={state}
        ghost={ghost}
        onChoose={onChoose}
        flight={card.title}
        label={t`Reserve a table`}
        spoken={{ act: t`Reserve a table at ${{ title: card.title }}`, chosen: t`You chose ${{ title: card.title }}` }}
      />
    </View>
  );
}

/**
 * "4 PM – 1 AM" never breaks inside its range (a dash at a line's end read as a cut). No-break
 * spaces alone weren't enough: iOS still broke after the dash at xxxL text, so a word joiner holds it.
 */
const together = (s: string) => s.replace(/(\S+(?: (?:AM|PM))?) – (\S+)/g, "$1\u00A0–\u2060\u00A0$2");

/** "Open 5 – 11 PM" → "open 5 – 11 PM", after the distance and its dot. */
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/**
 * One reason it's here: a check, its words, and "Your ways" when it answers one of yours; a caveat
 * takes a dash and the tertiary words instead. Plain glyphs, never filled discs: a column of filled
 * checks read as a checklist you could tap.
 */
function Why({ text, way, caveat = false }: { text: string; way?: string; caveat?: boolean }) {
  const { colors } = useTheme();
  const down = useFirstLine(typeScale.footnote.lineHeight, MARK);
  return (
    <View style={styles.reason}>
      <View style={[styles.markColumn, { paddingTop: down }]}>
        <SymbolView
          name={caveat ? { ios: "minus", android: "remove", web: "remove" } : { ios: "checkmark", android: "check", web: "check" }}
          size={MARK}
          weight="semibold"
          tintColor={caveat ? colors.text.tertiary : colors.text.secondary}
          style={styles.mark}
        />
      </View>
      <Text variant="footnote" lineBreakStrategyIOS="push-out" style={[styles.flex, { color: caveat ? colors.text.tertiary : colors.text.primary }]}>
        {unbroken(text, !way)}
        {way ? (
          <Text variant="footnote" color="tertiary">
            {unbroken(t` · Your ways`, true)}
          </Text>
        ) : null}
      </Text>
    </View>
  );
}

/** The why's mark: 12 (the notes' glyph size), centred in the fact glyphs' 14 column below. */
const MARK = 12;
/** How far the why's recess reaches into the card's padding (its marks land on the glyph column). */
const WHY_BLEED = 10;

const styles = StyleSheet.create({
  card: { flex: 1, padding: STAY_PAD, borderRadius: radius.card, borderCurve: "continuous" },
  body: { gap: 16 },
  facts: { gap: 8 },
  // the why, recessed: it bleeds 10 into the card's padding so its marks sit on the fact glyphs'
  // column (one left edge), its corner concentric with the card's (24 − the 8 left between them)
  why: {
    borderRadius: concentric(radius.card, STAY_PAD - WHY_BLEED),
    borderCurve: "continuous",
    paddingVertical: 10,
    paddingHorizontal: WHY_BLEED,
    gap: 6,
    marginHorizontal: -WHY_BLEED,
  },
  reason: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  // the fact glyphs' 14 column, so the reasons' words start on the facts' left edge
  markColumn: { width: 14, alignItems: "center" },
  mark: { width: MARK, height: MARK },
  flex: { flex: 1, minWidth: 0 },
  spacer: { flexGrow: 1, minHeight: 16 },
});
