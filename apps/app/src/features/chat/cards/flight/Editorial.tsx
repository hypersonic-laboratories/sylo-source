/**
 * Flight card D · Editorial: price first, then the flight as two sentences, set like a page. The
 * airline and the act share a quiet footer, so the card reads as a recommendation, not a form.
 *
 *   ┌───────────────────────────────────────┐
 *   │ ● Sylo's pick                          │  (others: their place among the options)
 *   │ $620                                   │  numeric display, 40 pt
 *   │ round trip                             │
 *   │ 9:05 AM → 9:35 PM                      │  title.2
 *   │ Toronto to Lisbon · Nonstop · 7h 30m   │
 *   │ Mon, Oct 12 · Aisle 14C both ways      │
 *   │ ───────────────────────────────────── │
 *   │ (TP) TAP Air Portugal      [ Choose ]  │  a short ink capsule: the act, kept quiet
 *   └───────────────────────────────────────┘
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { AirlineDisc, ChooseButton, city, type FlightCardProps, PickBadge, styles as shared, spoken, stopWords } from "./parts";

const PAD = 20;

export function FlightEditorial({ card, pick = false, name, state = "open", onChoose, ghost = false, position }: FlightCardProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const f = card.flight;
  if (!f) return null;
  const leg = f.out;
  const nonstop = leg.stops === 0;

  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
      <View accessible={!ghost} accessibilityLabel={spoken(card, pick, name)} accessibilityHint={position} style={styles.body}>
        {/* the same slot on every card, so prices line up across the strip */}
        <View style={styles.flag}>
          {pick ? (
            <PickBadge name={name} />
          ) : (
            <Text variant="caption" color="tertiary">
              {position ?? " "}
            </Text>
          )}
        </View>

        {card.price ? (
          <View>
            <Text variant="numeric.display">{card.price.display}</Text>
            {card.price.note ? (
              <Text variant="footnote" color="tertiary">
                {card.price.note}
              </Text>
            ) : null}
          </View>
        ) : null}

        <View style={styles.flight}>
          <Text variant="title.2" style={shared.tabular}>{`${leg.from.time} → ${leg.to.time}`}</Text>
          <Text variant="subheadline" color="secondary">
            {`${city(leg.from.code)} to ${city(leg.to.code)} · `}
            <Text variant="subheadline" style={{ color: nonstop ? colors.status.successText : colors.text.secondary, fontWeight: nonstop ? "600" : "400" }}>
              {stopWords(f)}
            </Text>
            {` · ${leg.duration}`}
          </Text>
          <Text variant="footnote" color="tertiary">
            {[leg.date, f.seat].filter(Boolean).join(" · ")}
          </Text>
        </View>
      </View>

      <View style={styles.flex} />
      <View style={[styles.footer, { borderTopColor: colors.separator }]}>
        <AirlineDisc flight={f} size={26} />
        <View style={styles.airline}>
          <Text variant="footnote" style={styles.airlineName} numberOfLines={1}>
            {f.airline}
          </Text>
          <Text variant="caption" color="tertiary" style={shared.tabular}>
            {f.flight}
          </Text>
        </View>
        <ChooseButton state={state} ghost={ghost} onChoose={onChoose} flight={f.flight} compact label={t`Choose`} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flex: 1, borderRadius: radius.card, borderCurve: "continuous" },
  body: { paddingHorizontal: PAD, paddingTop: PAD, gap: 14 },
  flag: { minHeight: 22, justifyContent: "center", alignItems: "flex-start" },
  flight: { gap: 3 },
  flex: { flexGrow: 1, minHeight: 16 },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginHorizontal: PAD,
    paddingTop: 12,
    paddingBottom: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  airline: { flex: 1, minWidth: 0 },
  airlineName: { fontWeight: "600" },
});
