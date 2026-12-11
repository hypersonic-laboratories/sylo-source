/**
 * Flight card B · Pass: the flight as a boarding pass (Apple Wallet's grammar). The airports are the
 * hero, the date, seat and price sit on a stub below a perforation, and the act closes the stub.
 *
 *   ┌───────────────────────────────────────┐
 *   │ (TP) TAP Air Portugal    ● Sylo's pick │
 *   │      TAP 1331                          │
 *   │ YYZ  - - - - - ✈ - - - - -  LIS        │  airport codes, 34 pt bold
 *   │ Toronto   7h 30m · Nonstop   Lisbon    │
 *   │ Departs 9:05 AM        Arrives 9:35 PM │
 *   ◖- - - - - - - - - - - - - - - - - - - -◗  the tear line, notched at both edges
 *   │ Mon, Oct 12                    $620    │  the stub
 *   │ Aisle 14C both ways       round trip   │
 *   │ [        Choose this flight        ]   │
 *   └───────────────────────────────────────┘
 *
 * The notches are canvas-coloured discs over the card's edge with the bite's own hairline, so the
 * pass reads as cut in both themes. No moving light laps it (the notches would break the lap): the
 * pick is its chip.
 */

import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { useFontScale } from "../../../../ui/useFontScale";
import { AirlineDisc, ChooseButton, city, type FlightCardProps, PickBadge, styles as shared, spoken, stopWords } from "./parts";

const PAD = 18;
/** The notch's radius (pt): a bite big enough to read, small enough to stay a ticket. */
const NOTCH = 10;

export function FlightPass({ card, pick = false, name, state = "open", onChoose, ghost = false, position }: FlightCardProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const fontScale = useFontScale();
  const f = card.flight;
  if (!f) return null;
  const leg = f.out;
  const big = fontScale < 1.4;
  const green = leg.stops === 0 ? colors.status.successText : colors.text.tertiary;

  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
      <View accessible={!ghost} accessibilityLabel={spoken(card, pick, name)} accessibilityHint={position} style={styles.top}>
        <View style={styles.head}>
          <AirlineDisc flight={f} size={28} />
          <View style={styles.headText}>
            <Text variant="subheadline.strong" numberOfLines={1}>
              {f.airline}
            </Text>
            <Text variant="caption" color="tertiary" style={shared.tabular}>
              {f.flight}
            </Text>
          </View>
          {pick ? <PickBadge name={name} /> : null}
        </View>

        <View style={styles.codes}>
          <Text style={[styles.code, !big && styles.codeSmall, { color: colors.text.primary }]}>{leg.from.code}</Text>
          <Track stops={leg.stops} />
          <Text style={[styles.code, !big && styles.codeSmall, { color: colors.text.primary }]}>{leg.to.code}</Text>
        </View>
        <View style={styles.cities}>
          <Text variant="caption" color="secondary" numberOfLines={1} style={styles.cityStart}>
            {city(leg.from.code)}
          </Text>
          <Text variant="caption.strong" numberOfLines={1} style={[styles.via, { color: green }]}>
            {`${leg.duration} · ${stopWords(f)}`}
          </Text>
          <Text variant="caption" color="secondary" numberOfLines={1} style={styles.cityEnd}>
            {city(leg.to.code)}
          </Text>
        </View>

        <View style={styles.times}>
          <View>
            <Text variant="caption" color="tertiary">
              <Trans>Departs</Trans>
            </Text>
            <Text variant="headline" style={shared.tabular}>
              {leg.from.time}
            </Text>
          </View>
          <View style={styles.timeEnd}>
            <Text variant="caption" color="tertiary">
              <Trans>Arrives</Trans>
            </Text>
            <Text variant="headline" style={shared.tabular}>
              {leg.to.time}
            </Text>
          </View>
        </View>
      </View>

      <Perforation />

      <View style={styles.stub}>
        <View style={styles.stubRow}>
          <View style={styles.stubFacts}>
            <Text variant="subheadline.strong">{leg.date}</Text>
            {f.seat ? (
              <Text variant="footnote" color="secondary" numberOfLines={2}>
                {f.seat}
              </Text>
            ) : null}
          </View>
          {card.price ? (
            <View style={styles.price}>
              <Text variant="title.2" style={shared.tabular}>
                {card.price.display}
              </Text>
              {card.price.note ? (
                <Text variant="caption" color="tertiary">
                  {card.price.note}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
        <View style={styles.flex} />
        <ChooseButton state={state} ghost={ghost} onChoose={onChoose} flight={f.flight} />
      </View>
    </View>
  );
}

/** Between the codes: a dashed track with the plane in its middle (a stop is a dot on it). */
function Track({ stops }: { stops: number }) {
  const { colors } = useTheme();
  const [w, setW] = useState(0);
  return (
    <View style={styles.track} onLayout={(e) => setW(e.nativeEvent.layout.width)} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {w > 0 ? (
        <Svg width={w} height={14} style={StyleSheet.absoluteFill}>
          <Line
            x1={2}
            y1={7}
            x2={w - 2}
            y2={7}
            stroke={colors.text.tertiary}
            strokeOpacity={0.6}
            strokeWidth={1.5}
            strokeDasharray="3 4"
            strokeLinecap="round"
          />
          {stops > 0 ? <Circle cx={w * 0.74} cy={7} r={3} fill={colors.text.tertiary} /> : null}
        </Svg>
      ) : null}
      <View style={[styles.plane, { backgroundColor: colors.bg.surface }]}>
        <SymbolView name={{ ios: "airplane", android: "flight", web: "flight" }} size={15} weight="semibold" tintColor={colors.text.primary} />
      </View>
    </View>
  );
}

/** The tear line: a dashed rule between two bites out of the card's edges. */
function Perforation() {
  const { colors } = useTheme();
  const [w, setW] = useState(0);
  const edge = colors.border.default;
  return (
    <View style={styles.perf} onLayout={(e) => setW(e.nativeEvent.layout.width)} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {w > 0 ? (
        <Svg width={w} height={NOTCH * 2} style={StyleSheet.absoluteFill}>
          <Line x1={NOTCH + 6} y1={NOTCH} x2={w - NOTCH - 6} y2={NOTCH} stroke={edge} strokeWidth={1} strokeDasharray="5 5" />
        </Svg>
      ) : null}
      {/* the bites: canvas over the card's edge, with the cut's own hairline on the card side */}
      <Svg width={NOTCH * 2} height={NOTCH * 2} style={[styles.notch, { left: -NOTCH }]}>
        <Circle cx={NOTCH} cy={NOTCH} r={NOTCH} fill={colors.bg.canvas} />
        <Path d={`M${NOTCH} 0 A${NOTCH} ${NOTCH} 0 0 1 ${NOTCH} ${NOTCH * 2}`} stroke={edge} strokeWidth={1} fill="none" />
      </Svg>
      <Svg width={NOTCH * 2} height={NOTCH * 2} style={[styles.notch, { right: -NOTCH }]}>
        <Circle cx={NOTCH} cy={NOTCH} r={NOTCH} fill={colors.bg.canvas} />
        <Path d={`M${NOTCH} 0 A${NOTCH} ${NOTCH} 0 0 0 ${NOTCH} ${NOTCH * 2}`} stroke={edge} strokeWidth={1} fill="none" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flex: 1, borderRadius: radius.card, borderCurve: "continuous" },
  top: { paddingHorizontal: PAD, paddingTop: PAD, paddingBottom: 14 },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  headText: { flex: 1, minWidth: 0 },
  codes: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 18 },
  code: { fontSize: 34, lineHeight: 38, fontWeight: "700", letterSpacing: 0.5, fontVariant: ["tabular-nums"] },
  codeSmall: { fontSize: 26, lineHeight: 30 },
  track: { flex: 1, height: 14, alignItems: "center", justifyContent: "center" },
  plane: { width: 24, height: 18, alignItems: "center", justifyContent: "center" },
  cities: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 },
  cityStart: { flexShrink: 1 },
  via: { flex: 1, textAlign: "center" },
  cityEnd: { flexShrink: 1, textAlign: "right" },
  times: { flexDirection: "row", justifyContent: "space-between", marginTop: 14 },
  timeEnd: { alignItems: "flex-end" },
  perf: { height: NOTCH * 2 },
  notch: { position: "absolute", top: 0 },
  stub: { flexGrow: 1, paddingHorizontal: PAD, paddingTop: 10, paddingBottom: PAD },
  stubRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  stubFacts: { flex: 1, minWidth: 0, gap: 2 },
  price: { alignItems: "flex-end" },
  flex: { flexGrow: 1, minHeight: 14 },
});
