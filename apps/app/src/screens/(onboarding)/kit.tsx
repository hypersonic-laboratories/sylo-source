/**
 * Emergency Kit, with "peel and fog". Design intent:
 *  1. The Kit arrives sealed: an envelope with the same wax seal that stamped your keys, and a coral
 *     pull tab (the Kit's key was coral too). Nothing to read until you choose to open it.
 *  2. Peel is a real peel: the flap folds back along a crease that sits halfway between the tab and
 *     the edge, 1:1 under the finger, with the paper's shadow on the Kit. 60% or a flick commits.
 *  3. Inside, the 24 words lie in two numbered columns under fog. You wipe to read; each patch stays
 *     clear for 3 s, then the fog closes from its edges. Words are only visible while you look.
 *  4. While any word is visible, Sylo's window closes to a half-moon: "I'm not looking." It tracks
 *     the fog, not a timer (truthful mascot), and it isn't a consent surface.
 *  5. Calm and serious register: no bounce on the Kit itself; the only spring with momentum is the
 *     peel release, because your hand threw it.
 *  6. Honest actions: no placebo "Save as PDF" button; a line says PDF export comes with the real
 *     keys. "I’ve saved it" is ink. The words are mock words and the card says so.
 *  7. Hygiene: words live in component state only; the fog refogs and the card is covered whenever the
 *     app leaves the foreground (app-switcher snapshot). Copy is not offered (a secure pasteboard
 *     isn't in this binary).
 *  8. "Show words" is always there (the wipe is the delightful path, never the only one: Voice
 *     Control, Switch Control and anyone who can't drag): it lifts the fog with no timer until "Hide
 *     words" (or the app leaves the foreground). The peel is one button action for VoiceOver.
 *  8b. Accessibility sizes: the screen scrolls with the footer pinned; at fontScale ≥ 1.3 the words
 *     become one column; rows and the card are computed from the scaled line height, never clamped.
 *  9. Web: the fog is a CSS frost and the wipe becomes tap-to-reveal (Fog.web.tsx).
 * 10. Dev: ?state=sealed|open · &show=1 (words shown by the toggle) · ?autoplay=peel|wipe|1 · &rm=1.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { distance, layout, useReducedMotion, useTheme } from "@/design";
import { KitCard, kitColumn } from "@/features/kit/KitCard";
import { StepTop } from "@/features/onboarding/StepTop";
import { swapEnter } from "@/features/onboarding/swap";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { WideRoom } from "@/features/onboarding/WideRoom";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { unnamedSylo } from "@/i18n/words";
import { keys } from "@/keys/mock";
import { ONBOARDING_STEPS, STEP_ROUTE, sentenceCase, useOnboarding } from "@/state/onboarding";
import { BrandHeading, Button, StatusVeil, Text, useScrolled } from "@/ui";

type DevState = "sealed" | "open";

export default function Kit() {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const insets = useSafeAreaInsets();
  // at large sizes a step outgrows the window and its words scroll under the clock: the veil covers them
  const [scrolled, onScroll] = useScrolled();
  const { width: winW } = useWindowDimensions();
  const params = useLocalSearchParams<{ state?: string; autoplay?: string; rm?: string; show?: string }>();
  const dev = __DEV__ ? (params.state as DevState | undefined) : undefined;
  const autoplay = __DEV__ ? params.autoplay : undefined;
  useDevReduceMotion(params.rm);
  const reduced = useReducedMotion();
  // before the Name step, it's "your Sylo": nobody has named it yet
  const named = useOnboarding((s) => ONBOARDING_STEPS.indexOf(s.step) > ONBOARDING_STEPS.indexOf("name"));
  const agentName = useOnboarding((s) => s.agentName);
  const name = named ? agentName : sentenceCase(unnamedSylo());

  const startOpen = dev === "open" || autoplay === "wipe" || autoplay === "pdf";
  const [opened, setOpened] = useState(startOpen);
  // words exist only here, in component state, from the moment the envelope opens
  const [words, setWords] = useState<string[] | null>(() => (startOpen ? keys.generateKit() : null));

  const column = kitColumn(winW);
  // a wide web window: one centred composition, the button under the Kit (features/onboarding/wide)
  const wide = useWideStep();

  const open = useCallback(() => {
    setWords((w) => w ?? keys.generateKit());
    setOpened(true);
  }, []);

  // one press, one move: a second tap as the next step comes in would push it twice
  const movedAt = useRef(0);
  const next = useCallback(() => {
    if (Date.now() - movedAt.current < 800) return;
    movedAt.current = Date.now();
    useOnboarding.getState().set({ kitSavedAt: Date.now() });
    setWords(null);
    const step = useOnboarding.getState().advance("kit");
    router.push(`${STEP_ROUTE[step]}${autoplay === "1" ? "?autoplay=1" : ""}` as Href);
  }, [autoplay]);

  // dev: whole flow walks on after a look
  useEffect(() => {
    if (!__DEV__ || autoplay !== "1" || !opened) return;
    const t = setTimeout(next, 3200);
    return () => clearTimeout(t);
  }, [autoplay, opened, next]);

  const footer = opened ? (
    <Animated.View entering={swapEnter(reduced ? 0 : distance.base)}>
      <Button label={t`I’ve saved it`} onPress={next} />
    </Animated.View>
  ) : (
    <View style={styles.actionsPlaceholder} />
  );

  return (
    <View style={[styles.fill, { backgroundColor: c.bg.canvas }]}>
      <ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentContainerStyle={[styles.column, { width: column, paddingTop: insets.top, paddingBottom: 16 }, wide && WIDE.scroll]}
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical={false}
      >
        <WideRoom above padded={insets.top} />
        <StepTop />
        <BrandHeading
          eyebrow={t`Emergency Kit`}
          title={t`Save your
Emergency Kit.`}
          lede={t`These 24 words open your pod if you lose your passkey. Lose both, and nobody can recover your data, not even us.`}
        />

        <KitCard
          width={column}
          words={words}
          opened={opened}
          onPeel={open}
          name={name}
          showAllAtStart={__DEV__ && params.show === "1"}
          autoplay={autoplay === "1" ? "both" : autoplay === "peel" || autoplay === "wipe" ? autoplay : null}
        />

        <Text variant="footnote" color="tertiary" align="center" style={styles.proto}>
          <Trans>Prototype: sample words. They don’t open anything yet.</Trans>
        </Text>
        {wide ? <View style={WIDE.under}>{footer}</View> : null}
        <WideRoom />
      </ScrollView>
      <StatusVeil shown={scrolled} />

      {wide ? null : <View style={[styles.footer, styles.column, { width: column, paddingBottom: Math.max(insets.bottom, 16) }]}>{footer}</View>}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { alignSelf: "center" },
  proto: { marginTop: 10 },
  footer: { paddingTop: 12 },
  actionsPlaceholder: { minHeight: layout.control },
});
