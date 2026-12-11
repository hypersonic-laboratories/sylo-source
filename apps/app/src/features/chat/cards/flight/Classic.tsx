/**
 * Flight card A · Classic (the first design; KyKu FlightCardBody).
 *
 *   ┌──────────────────────────────────────────┐
 *   │ (TP) TAP Air Portugal              $620   │  airline disc · name · price
 *   │      ● Sylo's pick            round trip  │
 *   │ 9:05 AM  ·····✈·····  9:35 PM            │  times · the route as a dashed arc
 *   │ YYZ    7h 30m · Nonstop    LIS           │
 *   │ Mon, Oct 12 · Aisle 14C both ways        │
 *   │ [        Choose this flight        ]     │
 *   └──────────────────────────────────────────┘
 *
 * Equal-height in the strip: it fills its slot and the button sits on the bottom edge. From xxxL
 * text the leg stacks (STACK_AT: times can't sit side by side). Below that, at larger text (XL,
 * xxL), facts wrap rather than truncate: the airline's name takes a second line, and the
 * duration and stops break only after a dot ("7h 30m ·" / "Nonstop"); "Nons…" and "TAP Air Portu…"
 * hid what the card is for (and "1 stop · P…" did on the one-stop card at the default size).
 */

import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { useFontScale } from "../../../../ui/useFontScale";
import { unbroken } from "../parts";
import { AirlineDisc, ChooseButton, type FlightCardProps, PickBadge, Price, RouteArc, styles as shared, spoken, stopWords } from "./parts";

export const CLASSIC_PAD = 18;
/**
 * The leg stacks from xxxL text (1.35): there the column between the times was narrower than
 * "10h 25m" on the one-stop card, which broke inside the duration and cut "1 stop…". The strip
 * itself turns into a column of full-width cards later (CardsStrip, 1.6).
 */
const STACK_AT = 1.3;

export function FlightClassic({ card, pick = false, name, state = "open", onChoose, ghost = false, position }: FlightCardProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const fontScale = useFontScale();
  const f = card.flight;
  if (!f) return null;
  const leg = f.out;
  const stacked = fontScale >= STACK_AT;
  const stops = stopWords(f);
  const green = leg.stops === 0 ? colors.status.successText : colors.text.tertiary;

  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
      <View accessible={!ghost} accessibilityLabel={spoken(card, pick, name)} accessibilityHint={position} style={styles.body}>
        <View style={styles.head}>
          <AirlineDisc flight={f} />
          <View style={styles.headText}>
            <Text variant="headline" numberOfLines={2}>
              {f.airline}
            </Text>
            {pick ? <PickBadge name={name} /> : null}
          </View>
          {card.price && !stacked ? <Price price={card.price} /> : null}
        </View>
        {card.price && stacked ? <Price price={card.price} align="left" /> : null}

        <View style={styles.leg}>
          {stacked ? (
            <View style={styles.stack}>
              {/* no-break spaces before each "·": a wrapped line never starts with one */}
              <Text variant="title.3" style={shared.tabular}>{`${leg.from.time}\u00A0· ${leg.from.code}`}</Text>
              <Text variant="caption.strong" style={{ color: green }}>
                {`${leg.duration}\u00A0· ${stops}`}
              </Text>
              <Text variant="title.3" style={shared.tabular}>{`${leg.to.time}\u00A0· ${leg.to.code}`}</Text>
            </View>
          ) : (
            <>
              <End time={leg.from.time} code={leg.from.code} />
              <View style={styles.middle}>
                {/* breaks only after a dot, never inside a part ("10h 25m ·" / "1 stop ·" / "PDL") */}
                <Text variant="caption.strong" align="center" numberOfLines={3} style={{ color: green }}>
                  {[leg.duration, ...stops.split(" · ")].map(whole).join("\u00A0· ")}
                </Text>
                <RouteArc stops={leg.stops} />
              </View>
              <End time={leg.to.time} code={leg.to.code} trailing />
            </>
          )}
        </View>

        <Text variant="footnote" color="tertiary" style={styles.note} lineBreakStrategyIOS="push-out">
          {unbroken([leg.date, f.seat].filter(Boolean).join(" · "), true)}
        </Text>
      </View>

      <View style={styles.flex} />
      <ChooseButton state={state} ghost={ghost} onChoose={onChoose} flight={f.flight} />
    </View>
  );
}

/** Words that never break inside ("10h 25m", "1 stop · PDL"). */
const whole = (s: string) => s.replace(/ /g, "\u00A0");

function End({ time, code, trailing = false }: { time: string; code: string; trailing?: boolean }) {
  return (
    <View style={trailing ? styles.endTrailing : styles.endLeading}>
      <Text variant="headline" numberOfLines={2} style={shared.tabular}>
        {time}
      </Text>
      <Text variant="footnote" color="tertiary" style={styles.code}>
        {code}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flex: 1, padding: CLASSIC_PAD, borderRadius: radius.card, borderCurve: "continuous" },
  body: { gap: 16 },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  headText: { flex: 1, minWidth: 0, gap: 5, alignItems: "flex-start", paddingTop: 1 },
  leg: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  stack: { gap: 4 },
  endLeading: { alignItems: "flex-start" },
  endTrailing: { alignItems: "flex-end" },
  code: { fontWeight: "600", marginTop: 1 },
  middle: { flex: 1, minWidth: 0, alignItems: "center", paddingBottom: 2, gap: 2 },
  note: { marginTop: -4 },
  flex: { flexGrow: 1, minHeight: 16 },
});
