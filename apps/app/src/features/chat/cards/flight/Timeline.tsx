/**
 * Flight card C · Timeline: the flight as an itinerary you read top to bottom (Flighty's grammar).
 * Times sit in their own column, the journey is a rail between the two airports, and a stop is a
 * stop on the rail.
 *
 *   ┌───────────────────────────────────────┐
 *   │ (TP) TAP Air Portugal           $620   │
 *   │      TAP 1331              round trip  │
 *   │ ● Sylo's pick                          │
 *   │ 9:05 AM  ●  Toronto                    │
 *   │          │  YYZ · Mon, Oct 12          │
 *   │          ✈  7h 30m · Nonstop           │
 *   │          │                             │
 *   │ 9:35 PM  ○  Lisbon                     │
 *   │             LIS                        │
 *   │ Aisle 14C both ways                    │
 *   │ [        Choose this flight        ]   │
 *   └───────────────────────────────────────┘
 */

import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";

import { AirlineDisc, ChooseButton, city, type FlightCardProps, PickBadge, Price, styles as shared, spoken, stopWords } from "./parts";

const PAD = 18;
const TIME_W = 72;
const RAIL_W = 22;
/** Where a stop's dot sits from its row's top: on the headline's x-height. */
const DOT_Y = 9;

export function FlightTimeline({ card, pick = false, name, state = "open", onChoose, ghost = false, position }: FlightCardProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const f = card.flight;
  if (!f) return null;
  const leg = f.out;
  const green = leg.stops === 0 ? colors.status.successText : colors.text.tertiary;

  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
      <View accessible={!ghost} accessibilityLabel={spoken(card, pick, name)} accessibilityHint={position}>
        <View style={styles.head}>
          <AirlineDisc flight={f} />
          <View style={styles.headText}>
            <Text variant="headline" numberOfLines={1}>
              {f.airline}
            </Text>
            <Text variant="footnote" color="tertiary" style={shared.tabular}>
              {f.flight}
            </Text>
          </View>
          {card.price ? <Price price={card.price} /> : null}
        </View>
        {pick ? <PickBadge name={name} style={styles.pick} /> : null}

        <View style={styles.itinerary}>
          <Stop time={leg.from.time} place={city(leg.from.code)} sub={`${leg.from.code} · ${leg.date}`} first filled />
          <View style={styles.row}>
            <View style={styles.timeCol} />
            <View style={styles.railCol}>
              <View style={[styles.seg, { top: 0, bottom: 0, backgroundColor: colors.border.default }]} />
              <View style={[styles.plane, { backgroundColor: colors.bg.surface }]}>
                <SymbolView
                  name={{ ios: "airplane", android: "flight", web: "flight" }}
                  size={13}
                  weight="semibold"
                  tintColor={colors.text.secondary}
                  style={styles.planeIcon}
                />
              </View>
            </View>
            <Text variant="footnote" style={[styles.legText, { color: green }]}>
              {`${leg.duration} · ${stopWords(f)}`}
            </Text>
          </View>
          <Stop time={leg.to.time} place={city(leg.to.code)} sub={leg.to.code} last />
        </View>

        {f.seat ? (
          <Text variant="footnote" color="tertiary" style={styles.seat}>
            {f.seat}
          </Text>
        ) : null}
      </View>

      <View style={styles.flex} />
      <ChooseButton state={state} ghost={ghost} onChoose={onChoose} flight={f.flight} />
    </View>
  );
}

function Stop({
  time,
  place,
  sub,
  first = false,
  last = false,
  filled = false,
}: {
  time: string;
  place: string;
  sub: string;
  first?: boolean;
  last?: boolean;
  filled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <Text variant="headline" numberOfLines={1} style={[styles.timeCol, shared.tabular]}>
        {time}
      </Text>
      <View style={styles.railCol}>
        {!first ? <View style={[styles.seg, { top: 0, height: DOT_Y, backgroundColor: colors.border.default }]} /> : null}
        {!last ? <View style={[styles.seg, { top: DOT_Y, bottom: 0, backgroundColor: colors.border.default }]} /> : null}
        <View
          style={[
            styles.dot,
            filled ? { backgroundColor: colors.text.primary } : { backgroundColor: colors.bg.surface, borderWidth: 2, borderColor: colors.text.primary },
          ]}
        />
      </View>
      <View style={styles.place}>
        <Text variant="headline" numberOfLines={1}>
          {place}
        </Text>
        <Text variant="footnote" color="secondary" numberOfLines={1} style={shared.tabular}>
          {sub}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flex: 1, padding: PAD, borderRadius: radius.card, borderCurve: "continuous" },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  headText: { flex: 1, minWidth: 0, gap: 1, paddingTop: 1 },
  pick: { marginTop: 12 },
  itinerary: { marginTop: 18 },
  row: { flexDirection: "row", alignItems: "stretch" },
  timeCol: { width: TIME_W, paddingTop: 0 },
  railCol: { width: RAIL_W, alignItems: "center", marginEnd: 10 },
  seg: { position: "absolute", width: 2, borderRadius: 1 },
  dot: { position: "absolute", top: DOT_Y - 5, width: 10, height: 10, borderRadius: 5 },
  plane: { marginTop: 10, marginBottom: 10, width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  planeIcon: { transform: [{ rotate: "90deg" }] },
  legText: { flex: 1, alignSelf: "center", fontWeight: "600" },
  place: { flex: 1, minWidth: 0, paddingBottom: 2 },
  seat: { marginTop: 14 },
  flex: { flexGrow: 1, minHeight: 16 },
});
