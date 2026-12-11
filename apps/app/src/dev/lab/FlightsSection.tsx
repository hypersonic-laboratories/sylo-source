/**
 * Lab · flights: every flight card design side by side with the same four flights, so the designs
 * can be judged as a set (the one-stop Azores flight, the long Air Canada fare) and in their states.
 *
 *   /lab?section=flights&flightcard=pass        a design (the chips switch it, and Chat follows)
 *   … &y=900                                    scrolled (headless screenshots)
 */
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { FlightCard } from "@/features/chat/cards/FlightCard";
import { FlightList } from "@/features/chat/cards/flight/Compact";
import { FLIGHT_STYLES, setFlightStyle, useFlightStyle } from "@/features/chat/cards/flight/style";
import { FLIGHT_CARDS, FLIGHT_PICK } from "@/mock/scenarios";
import { useAgentName } from "@/state/onboarding";
import { PressableScale, Text } from "@/ui";

import { Section } from "./LabKit";

export function FlightsSection() {
  const { colors } = useTheme();
  const name = useAgentName();
  const style = useFlightStyle();
  const [pick, ...others] = [...FLIGHT_CARDS].sort((a, b) => Number(b.id === FLIGHT_PICK) - Number(a.id === FLIGHT_PICK));
  const cards = [pick, ...others];

  return (
    <View>
      <View style={styles.chips}>
        {FLIGHT_STYLES.map((s, i) => {
          const on = s === style;
          return (
            <PressableScale
              key={s}
              onPress={() => setFlightStyle(s)}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              style={[styles.chip, { backgroundColor: on ? colors.accent.subtle : colors.bg.sunken }]}
            >
              <Text
                variant="footnote"
                style={{ color: on ? colors.accent.text : colors.text.secondary, fontWeight: "600" }}
              >{`${String.fromCharCode(65 + i)} · ${s}`}</Text>
            </PressableScale>
          );
        })}
      </View>

      <Section title="Four options" note="Sylo’s pick first, then the strip’s order. Chat shows them as a swipeable strip (compact: one list).">
        {style === "compact" ? (
          <FlightList cards={cards} pickId={FLIGHT_PICK} name={name} onChoose={() => {}} />
        ) : (
          <View style={styles.column}>
            {cards.map((c, i) => (
              <View key={c.id} style={styles.slot}>
                <FlightCard card={c} pick={c.id === FLIGHT_PICK} name={name} position={`Option ${i + 1} of ${cards.length}`} />
              </View>
            ))}
          </View>
        )}
      </Section>

      <Section title="After you choose" note="Your choice keeps its act as “Your choice”; the others go quiet.">
        {style === "compact" ? (
          <FlightList cards={cards} pickId={FLIGHT_PICK} chosenId={FLIGHT_PICK} name={name} onChoose={() => {}} />
        ) : (
          <View style={styles.column}>
            <View style={styles.slot}>
              <FlightCard card={pick} pick name={name} state="chosen" />
            </View>
            <View style={[styles.slot, styles.spent]}>
              <FlightCard card={others[0]} name={name} state="spent" />
            </View>
          </View>
        )}
      </Section>
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 16 },
  chip: { height: 32, paddingHorizontal: 12, borderRadius: radius.full, borderCurve: "continuous", justifyContent: "center" },
  column: { gap: 14 },
  slot: { alignSelf: "stretch" },
  // the strip steps the others back (.62); the lab shows the card itself, a little quieter
  spent: { opacity: 0.62 },
});
