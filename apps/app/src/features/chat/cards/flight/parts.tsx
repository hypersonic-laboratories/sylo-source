/**
 * The pieces every flight card design shares, so the designs differ in layout and never in facts:
 * the spoken label, the stop words, city names, the price, Sylo's pick chip, the choose button
 * (and its two after-states) and the route arc.
 *
 * Facts only: everything here is read from the card the agent sent; the city
 * names are the app's own lookup of the airport codes. Prices are data being weighed: static,
 * tabular, never animated.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import Svg, { Circle, Path } from "react-native-svg";
import { cssEase, distance, duration, material, radius, useReducedMotion, useTheme, type ViewStyleProp } from "@/design";
import { useAutonomy } from "@/features/onboarding/autonomy/promise";
import type { ChatCard } from "@/mock/events";
import { PressableScale, siteFill, Text } from "@/ui";

export type FlightCardState = "open" | "chosen" | "spent";

export type FlightCardProps = {
  card: ChatCard;
  /** Sylo's pick: the solid chip. */
  pick?: boolean;
  /** Agent name for the chip ("Sylo's pick"). */
  name: string;
  state?: FlightCardState;
  onChoose?: () => void;
  /** A non-interactive twin for the deal's flight layer. */
  ghost?: boolean;
  /** "Option 1 of 4". */
  position?: string;
};

type Flight = NonNullable<ChatCard["flight"]>;

/** Airport codes the app can name (the rest show their code). */
const CITY: Record<string, string> = { YYZ: "Toronto", YTZ: "Toronto", LIS: "Lisbon", PDL: "Ponta Delgada", OPO: "Porto", YUL: "Montreal" };
export const city = (code: string) => CITY[code] ?? code;

/** "Nonstop", "1 stop · PDL". */
export function stopWords(f: Flight): string {
  const leg = f.out;
  if (leg.stops === 0) return t`Nonstop`;
  const via = leg.via;
  return via ? plural(leg.stops, { one: `# stop · ${via}`, other: `# stops · ${via}` }) : plural(leg.stops, { one: "# stop", other: "# stops" });
}

/** The whole card in one sentence for VoiceOver, the same for every design. */
export function spoken(card: ChatCard, pick: boolean, name: string): string {
  const f = card.flight!;
  const leg = f.out;
  const via = leg.via;
  const duration = leg.duration;
  return [
    `${f.airline}, ${f.flight}`,
    pick ? t`${name}’s pick` : null,
    `${card.price?.display ?? ""} ${card.price?.note ?? ""}`.trim(),
    [leg.date, t`leaves ${{ city: city(leg.from.code) }} ${{ time: leg.from.time }}`, t`lands ${{ city: city(leg.to.code) }} ${{ time: leg.to.time }}`]
      .filter(Boolean)
      .join(", "),
    via ? plural(leg.stops, { one: `${duration}, # stop via ${via}`, other: `${duration}, # stops via ${via}` }) : `${leg.duration}, ${stopWords(f)}`,
    f.seat ?? null,
  ]
    .filter(Boolean)
    .join(". ");
}

/** The airline as a clay letter disc (the site's own colour, never a fetched logo). */
export function AirlineDisc({ flight, size = 36 }: { flight: Flight; size?: number }) {
  return (
    <View style={[styles.disc, { width: size, height: size, borderRadius: size / 2, backgroundColor: siteFill(flight.domain) }]}>
      <Text variant="footnote" maxFontSizeMultiplier={1.2} style={[styles.discText, { fontSize: Math.round(size * 0.36) }]}>
        {flight.code}
      </Text>
    </View>
  );
}

export function Price({
  price,
  align = "right",
  size = "title.2",
}: {
  price: NonNullable<ChatCard["price"]>;
  align?: "left" | "right";
  size?: "title.2" | "headline" | "numeric.display";
}) {
  return (
    <View style={align === "right" ? styles.priceTrail : styles.priceLeft}>
      <Text variant={size} style={styles.tabular}>
        {price.display}
      </Text>
      {price.note ? (
        <Text variant="caption" color="tertiary" align={align}>
          {price.note}
        </Text>
      ) : null}
    </View>
  );
}

/** Sylo's pick: the one solid chip, lit with a bead of Sylo Light (KyKu CardBadge). */
export function PickBadge({ name, style }: { name: string; style?: ViewStyleProp }) {
  const { colors, light } = useTheme();
  return (
    <View style={[styles.badge, { backgroundColor: colors.bg.inverse }, style]}>
      <LinearGradient
        colors={light.signature.colors as unknown as [string, string, ...string[]]}
        locations={light.signature.locations as unknown as [number, number, ...number[]]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.bead}
      />
      <Text variant="caption.strong" maxFontSizeMultiplier={1.3} style={{ color: colors.text.inverse }} numberOfLines={1}>
        {t`${name}’s pick`}
      </Text>
    </View>
  );
}

/**
 * The card's one act. `block`: the full-width ink pill; `compact`: a short ink capsule for designs
 * that keep the act quiet. Chosen: "✓ Your choice". Spent (you chose another): dimmed, inert.
 *
 * One pill in every state, so choosing swaps its words in place: "Choose this
 * flight" rises 4 pt and fades in `quick`, "✓ Your choice" rises in after the 50 ms gap; the pill
 * keeps the wider face's size. A spent pill fades to its dimmed look with the step back. CSS
 * transitions, so a card that mounts chosen or spent (seeded, scrolled back) simply is.
 */
export function ChooseButton({
  state,
  ghost,
  onChoose,
  flight,
  compact = false,
  label = t`Choose this flight`,
  spoken,
}: {
  state: FlightCardState;
  ghost: boolean;
  onChoose?: () => void;
  flight: string;
  compact?: boolean;
  label?: string;
  /** What VoiceOver says for the act and for the choice made (a stay, a table): flights by default. */
  spoken?: { act: string; chosen: string };
}) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const hint = useAutonomy().cardHint;
  const shape = compact ? styles.ctaCompact : styles.cta;
  const chosen = state === "chosen";
  const spent = state === "spent";
  const ink = { color: colors.text.inverse };
  // Reanimated 4.5's style types predate numeric delays and easing objects in CSS transitions, which it runs; 4.7's types take them.
  const swap = (delay: number) =>
    ({
      transitionProperty: ["opacity", "transform"],
      transitionDuration: duration.quick,
      transitionDelay: delay,
      transitionTimingFunction: cssEase.swap,
    }) as object;
  const choose = (
    <Text variant="subheadline.strong" align="center" style={ink}>
      {label}
    </Text>
  );
  if (ghost) return <View style={[shape, { backgroundColor: colors.bg.inverse }]}>{choose}</View>;
  const chosenFace = (
    <>
      <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={13} weight="bold" tintColor={colors.text.inverse} />
      <Text variant="subheadline.strong" style={ink}>
        <Trans>Your choice</Trans>
      </Text>
    </>
  );
  const leaves = { opacity: chosen ? 0 : 1, transform: [{ translateY: chosen && !reduced ? -distance.micro : 0 }], ...swap(chosen ? 0 : duration.swapGap) };
  const arrives = { opacity: chosen ? 1 : 0, transform: [{ translateY: !chosen && !reduced ? distance.micro : 0 }], ...swap(chosen ? duration.swapGap : 0) };
  return (
    <Animated.View
      style={[
        compact ? styles.ctaWrapCompact : null,
        { opacity: spent ? 0.45 : 1, transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out },
      ]}
    >
      <PressableScale
        onPress={chosen || spent ? undefined : onChoose}
        disabled={chosen || spent}
        haptic={chosen || spent ? undefined : "select"}
        accessibilityRole={chosen ? "text" : "button"}
        accessibilityLabel={chosen ? (spoken?.chosen ?? t`You chose this flight`) : (spoken?.act ?? `Choose ${flight}`)}
        // chosen reads "selected", never "dimmed" (it's inert because it's done, not unavailable)
        accessibilityState={chosen ? { selected: true, disabled: false } : undefined}
        accessibilityHint={chosen || spent ? undefined : hint}
        hitSlop={compact ? 6 : 0}
        style={[shape, { backgroundColor: colors.bg.inverse }]}
      >
        <View>
          <Animated.View style={leaves}>{choose}</Animated.View>
          {/* the wider of the two faces holds the pill's width (a zero-height copy), so the swap never
              twitches it ("Choose" on a compact act is narrower than "✓ Your choice") */}
          <View style={[styles.chosenFace, styles.holdWidth]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {chosenFace}
          </View>
          <Animated.View style={[StyleSheet.absoluteFill, styles.chosenFace, arrives]} pointerEvents="none">
            {chosenFace}
          </Animated.View>
        </View>
      </PressableScale>
    </Animated.View>
  );
}

/** The path of the flight: a dashed arc from end to end, the plane at its height (KyKu RouteArc). */
export function RouteArc({ stops, height = 22 }: { stops: number; height?: number }) {
  const { colors } = useTheme();
  const [w, setW] = useState(0);
  const h = height;
  const s = { x: 4, y: h - 3 };
  const e = { x: w - 4, y: h - 3 };
  const c = { x: w / 2, y: -h * 0.45 };
  // the quadratic's apex, where the plane sits
  const apexY = 0.25 * s.y + 0.5 * c.y + 0.25 * e.y;
  return (
    <View
      style={{ alignSelf: "stretch", height: h }}
      onLayout={(ev) => setW(ev.nativeEvent.layout.width)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {w > 0 ? (
        <>
          <Svg width={w} height={h}>
            <Path
              d={`M${s.x} ${s.y} Q${c.x} ${c.y} ${e.x} ${e.y}`}
              stroke={colors.text.tertiary}
              strokeOpacity={0.55}
              strokeWidth={1.5}
              strokeDasharray="2 4"
              strokeLinecap="round"
              fill="none"
            />
            <Circle cx={s.x} cy={s.y} r={2.6} fill={colors.text.tertiary} />
            <Circle cx={e.x} cy={e.y} r={2.8} stroke={colors.text.tertiary} strokeWidth={1.4} fill={colors.bg.surface} />
            {stops > 0 ? <Circle cx={w * 0.72} cy={0.0784 * s.y + 0.4032 * c.y + 0.5184 * e.y} r={2.4} fill={colors.text.tertiary} /> : null}
          </Svg>
          <View style={[styles.plane, { left: w / 2 - 9, top: apexY - 9, backgroundColor: colors.bg.surface }]}>
            <SymbolView name={{ ios: "airplane", android: "flight", web: "flight" }} size={12} tintColor={colors.text.primary} weight="semibold" />
          </View>
        </>
      ) : null}
    </View>
  );
}

export const styles = StyleSheet.create({
  disc: { alignItems: "center", justifyContent: "center" },
  // ink on the clay-pastel disc (>= 7:1 on every fill, as LetterDisc)
  discText: { color: material.text.onLight, fontWeight: "700" },
  // the price beside a name: what it is for ("total for 2 nights") wraps under the amount instead of widening the column, so the name keeps its room
  priceTrail: { alignItems: "flex-end", flexShrink: 1, maxWidth: "42%" },
  priceLeft: { alignItems: "flex-start" },
  tabular: { fontVariant: ["tabular-nums"] },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingStart: 7,
    paddingEnd: 9,
    paddingVertical: 3,
    borderRadius: radius.full,
    borderCurve: "continuous",
    alignSelf: "flex-start",
  },
  bead: { width: 7, height: 7, borderRadius: 4 },
  // paddingVertical: at large text the label wraps, and its lines keep air inside the pill
  cta: {
    minHeight: 44,
    borderRadius: radius.full,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  ctaCompact: {
    minHeight: 36,
    borderRadius: radius.full,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 8,
    alignSelf: "flex-start",
  },
  ctaWrapCompact: { alignSelf: "flex-start" },
  // "✓ Your choice", laid over the pill's own face (which holds the size)
  chosenFace: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  holdWidth: { height: 0, overflow: "hidden" },
  plane: { position: "absolute", width: 18, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center" },
});
