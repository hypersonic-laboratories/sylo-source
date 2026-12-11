/**
 * StepFrame: the page every simple onboarding step stands on (Look, Consent): the shared top (back
 * button, then the heading on the same line as every other step), a body, and the button, pinned
 * above the home indicator on a phone and under the words in one centred composition on a wide web
 * window (features/onboarding/wide). The same structure the Autonomy step draws by hand.
 *
 *   <StepFrame eyebrow="Look" title="Pick how I look." lede="…" footer={<Button label="Continue" />} onBack={back}>
 *     …body…
 *   </StepFrame>
 */
import type { ReactNode, RefObject } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { type SharedValue, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout, useTheme } from "@/design";
import { BrandHeading, StatusVeil, useScrolled } from "@/ui";
import { NEVER_INSET } from "@/ui/scroll-inset";

import { StepMascot } from "./StepMascot";
import { StepBack, StepTop } from "./StepTop";
import { useWideStep, WIDE } from "./wide";

export function StepFrame({
  eyebrow,
  title,
  lede,
  footer,
  onBack,
  scrollRef,
  mascot,
  children,
}: {
  eyebrow: string;
  title: string;
  lede?: string;
  footer: ReactNode;
  onBack?: () => void;
  /** For a step that brings something below the fold into view (Consent's agreements). */
  scrollRef?: RefObject<ScrollView | null>;
  /** The companion, front and centre over the heading (the heading then centres and is a size smaller): `hop` is its reaction, `badge` a mark on its corner. */
  mascot?: { hop?: SharedValue<number>; badge?: ReactNode };
  children?: ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // at large sizes a step outgrows the window and its words scroll under the clock: the veil covers them
  const [scrolled, onScroll] = useScrolled();
  const wide = useWideStep();
  const tilt = useSharedValue(0);
  return (
    <View style={[styles.fill, { backgroundColor: theme.colors.bg.canvas }]}>
      <ScrollView
        ref={scrollRef}
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentInsetAdjustmentBehavior={NEVER_INSET}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.scroll, wide && WIDE.top]}
      >
        <View style={[wide ? styles.contentWide : styles.content, { paddingTop: insets.top, paddingBottom: wide ? 0 : 24 }]}>
          <View style={styles.column}>
            <StepTop onBack={onBack} />
            {mascot ? <StepMascot tilt={tilt} hop={mascot.hop} badge={mascot.badge} /> : null}
            <BrandHeading eyebrow={eyebrow} title={title} lede={lede} size={mascot ? "compact" : "default"} align={mascot ? "center" : "start"} />
            <View style={[styles.body, mascot && styles.bodyUnder]}>{children}</View>
            {wide ? <View style={WIDE.under}>{footer}</View> : null}
          </View>
        </View>
      </ScrollView>
      <StatusVeil shown={scrolled} />
      {onBack ? <StepBack onBack={onBack} /> : null}
      {wide ? null : (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View style={styles.column}>{footer}</View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1 },
  content: { flex: 1, paddingHorizontal: layout.gutter.compact },
  contentWide: { paddingHorizontal: layout.gutter.compact },
  column: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center" },
  body: { marginTop: 32, gap: 12 },
  bodyUnder: { marginTop: 22 },
  footer: { paddingHorizontal: layout.gutter.compact, paddingTop: 12 },
});
