/**
 * The pieces a stay and a place card share with each other (and, through flight/parts, with the
 * flight card): the head (the place's letter disc, its name, Sylo's pick, the price), a fact line
 * with its glyph, the pick's reason, a verified rating, and the price level.
 *
 *   <OptionHead domain="memmohotels.com" title="Memmo Alfama" pick name="Sylo" trailing={<Total …/>} />
 *   <Fact glyph={GLYPH.bed} text="Deluxe double · 1 queen bed" />
 *   <Fact glyph={GLYPH.cancel} text="Free cancellation until Sat, Oct 10" tone="good" />
 *   {shownRating(card.stay.rating) ? <RatingFact rating={…} noun="stays" /> : null}
 *
 * - Facts only: every line is read from what the pod sent; the app owns the
 *   words around them ("a night", "verified reviews") and the look.
 * - A rating shows only when the site verifies its reviewers (`verified`); anything else is left
 *   out, whatever arrives (the founder: "a rating only if it's verified").
 * - Prices are data being weighed: static, tabular, never animated.
 * - Facts wrap, never truncate: what decides a stay is never hidden behind "…"; the glyph rides the
 *   first line (useFirstLine), so a wrapped fact keeps one left edge.
 */

import { plural, t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { Rating } from "@/mock/events";
import { LetterDisc, Text } from "@/ui";
import { PickBadge, styles as shared } from "../flight/parts";
import { unbroken, useFirstLine } from "../parts";

type Glyph = SymbolViewProps["name"];

/** One glyph per fact, the same on every card that shows it (SF Symbols; Material on Android and the web). */
export const GLYPH = {
  area: { ios: "mappin", android: "location_on", web: "location_on" },
  dates: { ios: "calendar", android: "calendar_today", web: "calendar_today" },
  bed: { ios: "bed.double", android: "bed", web: "bed" },
  cancel: { ios: "arrow.uturn.backward", android: "free_cancellation", web: "free_cancellation" },
  locked: { ios: "nosign", android: "block", web: "block" },
  rating: { ios: "star.fill", android: "star", web: "star" },
  note: { ios: "info.circle", android: "info", web: "info" },
  food: { ios: "fork.knife", android: "restaurant", web: "restaurant" },
  walk: { ios: "figure.walk", android: "directions_walk", web: "directions_walk" },
  hours: { ios: "clock", android: "schedule", web: "schedule" },
  table: { ios: "person.2", android: "table_restaurant", web: "table_restaurant" },
} satisfies Record<string, Glyph>;

/** The disc's size in the head: the flight card's airline disc, so a strip's cards share one head. */
export const HEAD_DISC = 36;
/** A fact's glyph (the receipt's and the note's 12 pt family, one step up for a 15 pt line). */
const FACT_GLYPH = 14;

/**
 * The card's head: the place's letter disc, its name (two lines before it wraps further: it never
 * truncates), Sylo's pick under it, and the price on the trailing side (`trailing`), or under the
 * name at large text sizes (`below`), where a price beside the name squeezed it onto three lines.
 */
export function OptionHead({
  domain,
  title,
  pick,
  name,
  trailing,
  below,
}: {
  domain: string;
  title: string;
  pick: boolean;
  name: string;
  trailing?: ReactNode;
  below?: ReactNode;
}) {
  return (
    <>
      <View style={styles.head}>
        <LetterDisc domain={domain} size={HEAD_DISC} />
        <View style={styles.headText}>
          {/* whole words: at the largest sizes a name wraps between its words, never inside one. Its
              last two words are not held together (a short name held whole was shrunk to fit one line),
              and it spans the column, so the fit is measured against the line, not its own width */}
          <Text variant="headline" lineBreakStrategyIOS="push-out" wholeWords style={styles.title}>
            {unbroken(title)}
          </Text>
          {pick ? <PickBadge name={name} /> : null}
        </View>
        {trailing}
      </View>
      {below}
    </>
  );
}

/** A fact with its glyph: the glyph centred on the first line, the words wrapping under themselves. */
export function Fact({ glyph, text, tone = "plain", children }: { glyph: Glyph; text: string; tone?: "plain" | "good" | "quiet"; children?: ReactNode }) {
  const { colors } = useTheme();
  const down = useFirstLine(typeScale.subheadline.lineHeight, FACT_GLYPH);
  const ink = tone === "good" ? colors.status.successText : tone === "quiet" ? colors.text.tertiary : colors.text.secondary;
  // the glyph a step quieter than its words, except where the colour is the meaning (free to cancel)
  const tint = tone === "good" ? colors.status.successText : colors.text.tertiary;
  return (
    <View style={styles.fact}>
      <SymbolView name={glyph} size={FACT_GLYPH} weight="regular" tintColor={tint} style={[styles.factGlyph, { marginTop: down }]} />
      <View style={styles.flex}>
        <Text variant="subheadline" lineBreakStrategyIOS="push-out" style={[shared.tabular, { color: ink }]}>
          {unbroken(text, true)}
        </Text>
        {children}
      </View>
    </View>
  );
}

/** Whether a rating may be shown: only one the site verifies (its reviewers stayed or ate there). */
export function shownRating(r?: Rating): r is Rating {
  return !!r && r.verified && r.count > 0;
}

/** "1,284" (plain, so iOS, Android and the web print the same). */
export function thousands(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** "9.1/10 · 1,284 verified reviews on booking.com" (a whole score keeps its decimal: "4.0/5"). */
export function ratingWords(r: Rating): { line: string; spoken: string } {
  const score = r.score.toFixed(1);
  return {
    line: t`${score}/${{ outOf: r.outOf }} · ${{ count: thousands(r.count) }} verified reviews on ${{ source: r.source }}`,
    spoken: t`Rated ${score} out of ${{ outOf: r.outOf }} from ${{ count: thousands(r.count) }} verified reviews on ${{ source: r.source }}`,
  };
}

/** The rating, as a fact like the others (a star, the score, how many verified reviews, where). */
export function RatingFact({ rating }: { rating: Rating }) {
  useLanguageUpdates();
  return <Fact glyph={GLYPH.rating} text={ratingWords(rating).line} />;
}

/**
 * The pick's reason, in Sylo's words, under its head: led by the pick's own bead of Sylo Light, so
 * it reads as the badge's sentence ("Sylo's pick: the only one by the river you can still cancel").
 */
export function Reason({ text }: { text: string }) {
  const { light, colors } = useTheme();
  const down = useFirstLine(typeScale.footnote.lineHeight, 7);
  return (
    <View style={styles.reason}>
      {/* the bead centred in a fact glyph's column, so the reason's words start on the facts' edge */}
      <View style={styles.reasonMark}>
        <LinearGradient
          colors={light.signature.colors as unknown as [string, string, ...string[]]}
          locations={light.signature.locations as unknown as [number, number, ...number[]]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[styles.bead, { marginTop: down }]}
        />
      </View>
      <Text variant="footnote" lineBreakStrategyIOS="push-out" style={[styles.flex, { color: colors.text.secondary }]}>
        {unbroken(text, true)}
      </Text>
    </View>
  );
}

export const levelWord = (level: number): string => ["", t`inexpensive`, t`moderate`, t`pricey`, t`very pricey`][level] ?? "";

/**
 * The price level as its listing says it: all four "$", the place's in ink and the rest faint, so
 * "$$" reads as two of four at a glance. VoiceOver hears the word ("Price: moderate").
 */
export function PriceLevel({ level, align = "right" }: { level: 1 | 2 | 3 | 4; align?: "left" | "right" }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={[styles.level, align === "left" ? styles.levelLeft : null]} accessible accessibilityLabel={t`Price: ${{ level: levelWord(level) }}`}>
      <Text variant="headline" style={shared.tabular}>
        <Text variant="headline">{"$".repeat(level)}</Text>
        <Text variant="headline" style={{ color: colors.text.disabled }}>
          {"$".repeat(4 - level)}
        </Text>
      </Text>
    </View>
  );
}

/** "Oct 12–15" (one month), "Oct 30 – Nov 2" (two), from "Mon, Oct 12" and "Thu, Oct 15". */
export function dateRange(from: string, to: string): string {
  const a = /([A-Z][a-z]{2}) (\d{1,2})$/.exec(from);
  const b = /([A-Z][a-z]{2}) (\d{1,2})$/.exec(to);
  if (!a || !b) return `${from} – ${to}`;
  // a word joiner after the dash: a range never breaks across lines ("Oct 12–" / "15")
  return a[1] === b[1] ? `${a[1]} ${a[2]}–\u2060${b[2]}` : `${a[1]}\u00A0${a[2]}\u00A0–\u2060\u00A0${b[1]}\u00A0${b[2]}`;
}

export const nights = (n: number) => plural(n, { one: "# night", other: "# nights" });

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  headText: { flex: 1, minWidth: 0, gap: 5, alignItems: "flex-start", paddingTop: 1 },
  title: { alignSelf: "stretch" },
  fact: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  factGlyph: { width: FACT_GLYPH, height: FACT_GLYPH },
  reason: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  reasonMark: { width: FACT_GLYPH, alignItems: "center" },
  bead: { width: 7, height: 7, borderRadius: 4 },
  level: { alignItems: "flex-end", paddingTop: 1 },
  levelLeft: { alignItems: "flex-start", paddingTop: 0 },
});
