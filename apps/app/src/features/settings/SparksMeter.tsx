/**
 * SparksMeter and PlanCard: this week's Sparks as a bar, and the card at the top of Settings that
 * carries it ("the honest meter").
 *
 *   Free plan                            2% used  ›
 *   Your weekly Sparks refill tomorrow.
 *   ▰▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱
 *
 * - The whole card is one way in, to Plan & Sparks (the plan, the week, where it went, the plans), read as one: "Free plan, 28% used, refills on
 *   Mon, Nov 24." (./plan-card.ts). No rows under it: they led to the same page, and to a part of it, again.
 * - The fill is Sylo Light (allowed on a Sparks/progress fill), still: one gradient as
 *   wide as the track, revealed up to what's used, so the colour says how far the week has gone
 *   (sky early, lilac, coral near the end). The percentage says it in words too (never
 *   colour alone), and rolls when it changes (RollingNumber).
 * - Near the end and at it, the line takes the design's words: "About 10% of this week's
 *   Sparks left. They refill tomorrow."
 * - A plan with no limit shows no meter: "Unlimited with your own keys".
 */

import { useLingui } from "@lingui/react/macro";
import { LinearGradient } from "expo-linear-gradient";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { plansListed, surfaceOs } from "@/core/billing/plan-surface";
import { usePinned } from "@/core/server/use-pinned";
import { radius, typeScale, useTheme } from "@/design";
import { clockNow } from "@/features/things/time";
import { RollingNumber } from "@/fx";
import { RELEASE } from "@/release";
import { useAgentName } from "@/state/onboarding";
import { FINE_POINTER, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { STACK_AT } from "./parts";
import { noLimitWords, PLAN_CARD_TARGET, planCardHint, planCardLabel } from "./plan-card";
import { planName, refillLine, usedPercent, usePlan } from "./sparks";
import { useLiveSparks } from "./sparks-live";

/** The bar: `percent` used, 0…100. `quiet`: inside something read as one (the plan card says the percent itself), so not a stop of its own. */
export function SparksMeter({ percent, height = 6, quiet = false }: { percent: number; height?: number; quiet?: boolean }) {
  const { colors, light } = useTheme();
  const { t } = useLingui();
  const [w, setW] = useState(0);
  const p = Math.max(0, Math.min(100, percent));
  // a sliver is still visible: never less than the bar is tall while anything is used
  const fill = p === 0 ? 0 : Math.max(height, (w * p) / 100);
  return (
    <View
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      {...(quiet
        ? { accessible: false, importantForAccessibility: "no-hide-descendants" as const }
        : {
            accessible: true,
            accessibilityRole: "progressbar" as const,
            accessibilityLabel: t`This week’s Sparks used`,
            accessibilityValue: { min: 0, max: 100, now: p, text: t`${p} percent` },
          })}
      style={[styles.track, { height, borderRadius: height / 2, backgroundColor: colors.bg.sunken }]}
    >
      <View style={[styles.fill, { width: fill, borderRadius: height / 2 }]}>
        <LinearGradient
          colors={light.signature.colors as [string, string, ...string[]]}
          locations={light.signature.locations as [number, number, ...number[]]}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={{ width: w, height }}
        />
      </View>
    </View>
  );
}

/**
 * The plan card at the top of Settings (the phone) and under General's "Usage" (the web: `flush` under its heading): one way in, the whole card,
 * to Plan & Sparks, where the week's Sparks, where they went and the plans are together.
 */
export function PlanCard({ flush = false }: { flush?: boolean }) {
  const { colors, isDark } = useTheme();
  const { t } = useLingui();
  const fontScale = useFontScale();
  const [hovered, setHovered] = useState(false);
  useLiveSparks();
  const name = useAgentName();
  // undefined until your Sylo says which plan you're on: the card says it is asking, never a plan you may not be on
  const plan = usePlan();
  const pct = plan === undefined ? 0 : usedPercent(plan);
  // a pinned install's server has no plans: the card names the week, and the server's limit or none
  const pinned = usePinned();
  const unlimited = plan !== undefined && plan.sparks.limit === null;
  const planWord = plan === undefined ? "" : planName(plan.tier);
  const now = clockNow();
  const refill = plan === undefined ? "" : refillLine(plan, now);
  const asking = t`Asking ${name} for your plan…`;
  return (
    <PressableScale
      onPress={() => router.push(PLAN_CARD_TARGET as Href)}
      pressScale="pressLarge"
      accessibilityRole="link"
      accessibilityLabel={planCardLabel(plan, now, asking, pinned)}
      accessibilityHint={planCardHint(plansListed(surfaceOs(Platform.OS), RELEASE.store))}
      onHoverIn={FINE_POINTER ? () => setHovered(true) : undefined}
      onHoverOut={FINE_POINTER ? () => setHovered(false) : undefined}
      // the card itself sinks on a press (the face is the card); a pointer over it lights it a step, as a row does
      containerStyle={[styles.place, flush && styles.flush]}
      style={[styles.card, styles.body, { backgroundColor: hovered ? (isDark ? colors.bg.surfaceRaised : colors.bg.muted) : colors.bg.surface }]}
    >
      {/* accessibility sizes: "2% used" goes under the name instead of splitting "Free / plan"; the chevron stays at the end of the first line */}
      <View style={styles.top}>
        <View style={[styles.head, fontScale >= STACK_AT && styles.headStacked]}>
          {plan === undefined ? (
            <Text variant="subheadline" color="secondary" style={styles.name} accessibilityLiveRegion="polite">
              {asking}
            </Text>
          ) : (
            <Text variant="headline" style={styles.name}>
              {pinned ? t`This week` : t`${planWord} plan`}
            </Text>
          )}
          {plan === undefined || unlimited ? null : (
            <View style={styles.used}>
              <RollingNumber value={`${pct}%`} variant="subheadline" color="secondary" />
              <Text variant="subheadline" color="secondary">
                {t` used`}
              </Text>
            </View>
          )}
        </View>
        {/* as tall as the first line, so the chevron sits beside the plan's name at every text size */}
        <View style={[styles.chevron, { height: Math.round(typeScale.headline.lineHeight * fontScale) }]}>
          <SymbolView
            name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
            size={13}
            weight="semibold"
            tintColor={colors.text.tertiary}
          />
        </View>
      </View>
      {plan === undefined ? null : (
        <Text variant="subheadline" color="secondary">
          {unlimited ? noLimitWords(pinned).line : refill}
        </Text>
      )}
      {plan === undefined || unlimited ? null : (
        <View style={styles.meter}>
          <SparksMeter percent={pct} quiet />
        </View>
      )}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  track: { overflow: "hidden", width: "100%" },
  fill: { height: "100%", overflow: "hidden" },
  place: { marginTop: 8, borderRadius: radius.card },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  flush: { marginTop: 0 },
  body: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 16, gap: 4 },
  top: { flexDirection: "row", gap: 8 },
  head: { flex: 1, flexDirection: "row", alignItems: "baseline", gap: 12 },
  headStacked: { flexDirection: "column", alignItems: "flex-start", gap: 0 },
  name: { flexGrow: 1, flexShrink: 1 },
  used: { flexDirection: "row", alignItems: "flex-start" },
  chevron: { alignSelf: "flex-start", justifyContent: "center" },
  meter: { marginTop: 12 },
});
