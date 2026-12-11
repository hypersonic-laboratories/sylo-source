/**
 * Flight card E · Compact: every option at once, one row each, in a single card (Google Flights'
 * grammar), so you compare without swiping. Sylo's pick comes first and open; tap any other row to
 * open it (one open at a time).
 *
 *   ┌───────────────────────────────────────┐
 *   │ (TP) 9:05 AM – 9:35 PM          $620   │  times · price
 *   │      TAP Air Portugal · Nonstop · 7h 30m│
 *   │      ● Sylo's pick                     │
 *   │      Mon, Oct 12 · Aisle 14C both ways │  open: the date, the seat and the act
 *   │      [      Choose this flight      ]  │
 *   ├───────────────────────────────────────┤
 *   │ 7:15 AM – 10:40 PM         $694 ⌄ │  closed: one line of facts, a chevron
 *   │      Azores Airlines · 1 stop · PDL · 10h 25m
 *   ├───────────────────────────────────────┤
 *   │ …                                      │
 *   └───────────────────────────────────────┘
 *
 * Opening a row is a reflow on `settle` with its details fading in (`fast`); the chevron turns on
 * `snap`. After you choose, your row keeps "✓ Your choice" and the others step back. No moving light
 * (nothing laps a list); the pick is its chip and its place at the top.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { duration, haptic, radius, spring, useTheme } from "@/design";
import { useListMotion } from "@/features/things/motion";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { ChatCard } from "@/mock/events";
import { Text } from "@/ui";

import { AirlineDisc, ChooseButton, PickBadge, styles as shared, spoken, stopWords } from "./parts";

const PAD = 16;

export type FlightListProps = {
  cards: ChatCard[];
  pickId?: string;
  chosenId?: string;
  name: string;
  onChoose: (id: string) => void;
};

export function FlightList({ cards, pickId, chosenId, name, onChoose }: FlightListProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const motion = useListMotion();
  const [open, setOpen] = useState<string | undefined>(chosenId ?? pickId ?? cards[0]?.id);
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
      {cards.map((c, i) => (
        <Animated.View key={c.id} layout={motion.settle}>
          {i > 0 ? <View style={[styles.separator, { backgroundColor: colors.separator }]} /> : null}
          <Row
            card={c}
            pick={c.id === pickId}
            name={name}
            open={open === c.id}
            onToggle={() => {
              haptic("select");
              setOpen(open === c.id ? undefined : c.id);
            }}
            state={c.id === chosenId ? "chosen" : chosenId ? "spent" : "open"}
            onChoose={() => onChoose(c.id)}
            position={t`Option ${{ index: i + 1 }} of ${{ count: cards.length }}`}
          />
        </Animated.View>
      ))}
    </View>
  );
}

function Row({
  card,
  pick,
  name,
  open,
  onToggle,
  state,
  onChoose,
  position,
}: {
  card: ChatCard;
  pick: boolean;
  name: string;
  open: boolean;
  onToggle: () => void;
  state: "open" | "chosen" | "spent";
  onChoose: () => void;
  position: string;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const turn = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    turn.set(withSpring(open ? 1 : 0, spring("snap")));
  }, [open, turn]);
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: `${180 * turn.get()}deg` }] }));
  const f = card.flight;
  if (!f) return null;
  const leg = f.out;
  const nonstop = leg.stops === 0;
  const stepsBack = state === "spent";

  return (
    <View style={[styles.row, stepsBack && styles.back]}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        aria-expanded={open}
        accessibilityLabel={spoken(card, pick, name)}
        accessibilityHint={position}
        style={styles.head}
      >
        <AirlineDisc flight={f} size={32} />
        <View style={styles.main}>
          <View style={styles.line}>
            <Text variant="headline" numberOfLines={1} style={[styles.times, shared.tabular]}>
              {`${leg.from.time} – ${leg.to.time}`}
            </Text>
            {card.price ? (
              <Text variant="headline" style={shared.tabular}>
                {card.price.display}
              </Text>
            ) : null}
            <Animated.View style={[styles.chevron, chevron]}>
              <SymbolView
                name={{ ios: "chevron.down", android: "expand_more", web: "expand_more" }}
                size={12}
                weight="semibold"
                tintColor={colors.text.tertiary}
              />
            </Animated.View>
          </View>
          <Text variant="footnote" color="secondary" numberOfLines={2}>
            {`${f.airline} · `}
            <Text variant="footnote" style={{ color: nonstop ? colors.status.successText : colors.text.secondary, fontWeight: nonstop ? "600" : "400" }}>
              {stopWords(f)}
            </Text>
            {` · ${leg.duration}`}
          </Text>
          {pick ? <PickBadge name={name} style={styles.pick} /> : null}
        </View>
      </Pressable>

      {open ? (
        <Animated.View entering={FadeIn.duration(duration.fast)} style={styles.detail}>
          <Text variant="footnote" color="tertiary" style={shared.tabular}>
            {[`${leg.from.code} → ${leg.to.code}`, leg.date, f.seat, card.price?.note].filter(Boolean).join(" · ")}
          </Text>
          <ChooseButton state={state} ghost={false} onChoose={onChoose} flight={f.flight} />
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  separator: { height: StyleSheet.hairlineWidth, marginStart: PAD + 32 + 12 },
  row: { paddingHorizontal: PAD, paddingVertical: 14 },
  back: { opacity: 0.55 },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  main: { flex: 1, minWidth: 0, gap: 3 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  times: { flex: 1, minWidth: 0 },
  chevron: { width: 14, alignItems: "center" },
  pick: { marginTop: 6 },
  detail: { marginStart: 32 + 12, marginTop: 12, gap: 12 },
});
