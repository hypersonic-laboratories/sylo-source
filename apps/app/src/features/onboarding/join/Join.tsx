/**
 * Join, in the Emergency Kit's place on a device the account doesn't list yet: the Kit's look (heading, the card, "I'm not looking." while
 * words are on it) with the 24 words typed into it. Continue rides the keyboard, looks unavailable until there are 24 words and still
 * answers (the line says what's wrong). Suggestions complete the word being typed, laid out evenly (ui/EvenOptions). An account with no words yet is told so first, with a
 * check again and the way src/core offers (sign in with another email). There is no way back to the code: sign-in is behind it.
 *
 * What it does with the words is JoinFlow's (flow.ts), on src/core's Recovery.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, AppState, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { KeyboardAwareScrollView, KeyboardStickyView } from "react-native-keyboard-controller";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSecureScreen } from "@/core/device/secure-screen";
import { distance, layout, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { kitColumn } from "@/features/kit/KitCard";
import { NotLooking } from "@/features/kit/NotLooking";
import { StepTop } from "@/features/onboarding/StepTop";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { WideRoom } from "@/features/onboarding/WideRoom";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { OtherDeviceLink } from "@/features/pairing/OtherDeviceLink";
import { useLanguageUpdates } from "@/i18n/Provider";
import { BrandHeading, Button, EvenOptions, labelWidth, PressableScale, StatusVeil, Text, useScrolled } from "@/ui";
import { NEVER_INSET } from "@/ui/scroll-inset";
import { useFontScale } from "../../../ui/useFontScale";
import { entryHelp, JOIN_LINES, type JoinFlow, type JoinView } from "./flow";

const COPY = {
  get eyebrow() {
    return t`Emergency Kit`;
  },
  get title() {
    return t`Open your\nEmergency Kit.`;
  },
  get lede() {
    return t`Enter your 24 words to add this device.`;
  },
  get lost() {
    return t`Lost them? Make new ones in Settings on a device that’s signed in.`;
  },
  get placeholder() {
    return t`Your 24 words, in order`;
  },
  get waitingTitle() {
    return t`Your Emergency Kit`;
  },
  get foundTitle() {
    return t`I found your\nEmergency Kit.`;
  },
  get foundLede() {
    return t`Use it to add this device?`;
  },
  get foundBody() {
    return t`You saved it earlier. Using it adds this device without typing your 24 words.`;
  },
} as const;

export function useJoinView(flow: JoinFlow): JoinView {
  return useSyncExternalStore(flow.subscribe, flow.getView, flow.getView);
}

export type JoinProps = {
  flow: JoinFlow;
  /** Sign in with another email (src/core's way out of Join). */
  onSignOut: () => void;
  /** Who isn't looking ("Your Sylo" before it has a name). */
  name: string;
};

export function Join({ flow, onSignOut, name }: JoinProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [scrolled, onScroll] = useScrolled();
  const { width: winW } = useWindowDimensions();
  const fontScale = useFontScale();
  const wide = useWideStep();
  const view = useJoinView(flow);
  const column = kitColumn(winW);
  const travel = reduced ? 0 : distance.base;
  const { count, offered } = entryHelp(view.text);
  const lineH = Math.ceil(typeScale["mono.words"].lineHeight * Math.max(1, fontScale));
  // the typed words are on the card in the clear: whenever the app leaves the foreground the card is covered (the app-switcher
  // snapshot), as the Kit's is. No platform flag to stop screenshots exists in this app yet.
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setCovered(s !== "active"));
    return () => sub.remove();
  }, []);
  // typed words, and the offer of a saved Kit, stay out of screenshots and the recents list (Android's FLAG_SECURE; iOS has the cover above)
  useSecureScreen(view.phase === "entry" || view.phase === "found");

  const footer =
    view.phase === "found" ? (
      <View style={styles.pair}>
        <Button
          label={t`Use it`}
          loading={view.busy}
          onPress={() => void flow.openWithFound()}
          accessibilityHint={t`Adds this device to your account with the Emergency Kit you saved`}
        />
        <Button label={t`Type my words`} variant="ghost" haptic={null} disabled={view.busy} onPress={() => flow.notNow()} />
      </View>
    ) : view.phase === "entry" ? (
      <Button
        label={t`Continue`}
        loading={view.busy}
        dimmed={count !== 24}
        onPress={() => void flow.join()}
        accessibilityHint={count === 24 ? t`Adds this device to your account` : t`Enter all 24 words first`}
      />
    ) : view.phase === "no-words" ? (
      <View style={styles.pair}>
        <Button label={t`Check again`} loading={view.busy} onPress={() => void flow.recheck()} />
        <Button label={t`Use another email`} variant="ghost" haptic={null} onPress={onSignOut} />
      </View>
    ) : view.phase === "cannot" ? (
      <Button label={t`Use another email`} variant="secondary" onPress={onSignOut} />
    ) : (
      <View style={styles.placeholder} />
    );

  return (
    <View style={[styles.fill, { backgroundColor: c.bg.canvas }]}>
      <KeyboardAwareScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: insets.top, paddingBottom: 24 }, wide && WIDE.scroll]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentInsetAdjustmentBehavior={NEVER_INSET}
        bottomOffset={layout.control + 48}
      >
        <WideRoom above padded={insets.top} />
        <View style={[styles.column, { width: column }]}>
          <StepTop />
          <BrandHeading
            eyebrow={COPY.eyebrow}
            title={view.phase === "entry" ? COPY.title : view.phase === "found" ? COPY.foundTitle : COPY.waitingTitle}
            lede={view.phase === "found" ? COPY.foundLede : view.phase === "entry" || view.phase === "checking" ? COPY.lede : undefined}
          />

          {view.phase === "entry" ? (
            <>
              <View style={[styles.card, { backgroundColor: c.bg.surface, boxShadow: theme.elevation.card }]}>
                <View style={styles.header}>
                  <Text variant="subheadline" color={count === 24 ? "success" : "tertiary"} style={styles.tabular} accessibilityLiveRegion="polite">
                    <Trans>{count} of 24 words</Trans>
                  </Text>
                  {/* the words are on the card as they're typed: Sylo looks away, truthfully, while any is */}
                  <NotLooking looking={view.text.trim() === ""} reduced={reduced} name={name} />
                </View>
                <TextInput
                  accessibilityLabel={t`Recovery words`}
                  placeholder={COPY.placeholder}
                  placeholderTextColor={c.text.tertiary}
                  value={view.text}
                  onChangeText={(text) => flow.type(text)}
                  editable={!view.busy}
                  multiline
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  spellCheck={false}
                  importantForAutofill="no"
                  textContentType="none"
                  keyboardAppearance={theme.isDark ? "dark" : "light"}
                  selectionColor={c.accent.solid}
                  cursorColor={c.accent.solid}
                  style={[
                    styles.words,
                    typeScale["mono.words"],
                    { color: c.text.primary, backgroundColor: c.bg.sunken, minHeight: lineH * 7 + 24, lineHeight: lineH },
                  ]}
                />
                {/* the suggestions' row: once typing has begun its room stays, so the card (and on a wide window the whole column) doesn't
                    grow and shrink with every word; empty before the first letter */}
                {offered.length > 0 || view.text.trim() !== "" ? (
                  <View style={styles.offers}>
                    {offered.length > 0 ? (
                      <EvenOptions
                        widths={offered.map((word) =>
                          labelWidth(word, { size: typeScale["subheadline.strong"].fontSize, scale: fontScale, chrome: CHIP_PAD * 2 }),
                        )}
                        // its first frame guesses the room from the window: the card's inside, not the window's width less a phone's gutters
                        inset={winW - column + CARD_PAD * 2}
                      >
                        {(fill) =>
                          offered.map((word) => (
                            <PressableScale
                              key={word}
                              onPress={() => flow.pick(word)}
                              haptic="select"
                              accessibilityLabel={`Use ${word}`}
                              containerStyle={fill ? styles.cell : null}
                              style={[styles.chip, fill ? styles.cell : null, { backgroundColor: c.bg.sunken, borderColor: c.border.default }]}
                            >
                              <Text variant="subheadline.strong">{word}</Text>
                            </PressableScale>
                          ))
                        }
                      </EvenOptions>
                    ) : null}
                  </View>
                ) : null}
                {covered ? <View style={[StyleSheet.absoluteFill, styles.cover, { backgroundColor: c.bg.surface }]} /> : null}
              </View>
              <View style={styles.under}>
                {/* a problem and the resting line swap in place, one leaving as the other comes (they overlapped as the problem left);
                    the line the page opens on sits still */}
                <LayoutAnimationConfig skipEntering>
                  <Animated.View key={view.problem ?? "lost"} entering={swapEnter(travel)} exiting={swapExit(travel)}>
                    {view.problem ? (
                      <Text variant="footnote" color="danger" accessibilityRole="alert" accessibilityLiveRegion="assertive">
                        {view.problem}
                      </Text>
                    ) : (
                      <Text variant="footnote" color="tertiary">
                        {COPY.lost}
                      </Text>
                    )}
                  </Animated.View>
                </LayoutAnimationConfig>
              </View>
              <PressableScale onPress={onSignOut} accessibilityLabel={t`Use another email`} disabled={view.busy} style={styles.quiet}>
                <Text variant="subheadline.strong" color="secondary">
                  <Trans>Use another email</Trans>
                </Text>
              </PressableScale>
            </>
          ) : view.phase === "found" ? (
            <Animated.View entering={swapEnter(travel)} style={[styles.card, { backgroundColor: c.bg.surface, boxShadow: theme.elevation.card }]}>
              <Text variant="body" color="secondary">
                {COPY.foundBody}
              </Text>
              {view.problem ? (
                <Text variant="footnote" color="danger" accessibilityRole="alert" accessibilityLiveRegion="assertive">
                  {view.problem}
                </Text>
              ) : null}
            </Animated.View>
          ) : view.phase === "checking" ? (
            <View style={[styles.card, styles.waiting, { backgroundColor: c.bg.surface }]} accessible accessibilityLabel={t`Checking your account`}>
              <ActivityIndicator color={c.text.tertiary} />
            </View>
          ) : (
            <Animated.View entering={swapEnter(travel)} style={[styles.card, { backgroundColor: c.bg.surface, boxShadow: theme.elevation.card }]}>
              <Text variant="body" color="secondary">
                {view.phase === "no-words" ? JOIN_LINES.noWords : JOIN_LINES.cannot}
              </Text>
            </Animated.View>
          )}
          <View style={styles.other}>
            <OtherDeviceLink />
          </View>
          {wide ? <View style={WIDE.under}>{footer}</View> : null}
        </View>
        <WideRoom />
      </KeyboardAwareScrollView>
      <StatusVeil shown={scrolled} />
      {wide ? null : (
        <KeyboardStickyView
          offset={{ closed: 0, opened: Math.max(0, insets.bottom - 12) }}
          style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}
        >
          <View style={[styles.column, { width: column }]}>{footer}</View>
        </KeyboardStickyView>
      )}
    </View>
  );
}

/** A suggestion's padding on each side of its word. */
const CHIP_PAD = 14;
/** The card's padding. */
const CARD_PAD = 16;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact, flexGrow: 1 },
  column: { alignSelf: "center" },
  card: { marginTop: 14, padding: CARD_PAD, borderRadius: radius.panel, borderCurve: "continuous", gap: 10 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 44 },
  tabular: { fontVariant: ["tabular-nums"] },
  words: { borderRadius: radius.row, borderCurve: "continuous", paddingHorizontal: 14, paddingVertical: 12, textAlignVertical: "top" },
  chip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: CHIP_PAD,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  // in a grid, a suggestion fills its cell
  cell: { flexGrow: 1 },
  // one row of suggestions (a chip's height)
  offers: { minHeight: 36 },
  under: { marginTop: 12, minHeight: 36, paddingHorizontal: 4 },
  quiet: { minHeight: layout.hit, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: 4 },
  waiting: { minHeight: 120, alignItems: "center", justifyContent: "center" },
  cover: { borderRadius: radius.panel },
  footer: { paddingHorizontal: layout.gutter.compact, paddingTop: 12 },
  pair: { gap: 8 },
  other: { marginTop: 18 },
  placeholder: { minHeight: layout.control },
});
