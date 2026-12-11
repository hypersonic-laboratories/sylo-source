/**
 * The new-device page: a device signed in to an account it isn't on yet. Its own code shows at once, in a card ("Your code"), for a device on
 * the account to type, or to scan as a QR (shown at once in a wide window, where a phone scans a computer; a tap away on a phone). Under it,
 * where things stand in three steps. At the foot, "Use my recovery words instead", the way to Join: quiet at first, promoted after a minute
 * with nobody answering, and only ever taken when pressed. "Use another email" signs out, as on Join.
 *
 * Everything shown comes from the pairing's hook (core/pairing/use-pairing.ts `useJoinPairing`, started as the side that shows) and the
 * offer (new-device.ts); this page decides nothing and keeps nothing.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { JoinPairingState } from "@/core/pairing/use-pairing";
import { codeLabel } from "@/core/pairing/words";
import { distance, layout, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { StepMascot } from "@/features/onboarding/StepMascot";
import { StepTop } from "@/features/onboarding/StepTop";
import { swapEnter } from "@/features/onboarding/swap";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { PairingQr } from "@/features/pairing/PairingQr";
import { useLanguageUpdates } from "@/i18n/Provider";
import { BrandHeading, Button, PressableScale, StatusVeil, Text, useScrolled } from "@/ui";
import { NEVER_INSET } from "@/ui/scroll-inset";
import { useFontScale } from "../../../ui/useFontScale";
import { NEW_DEVICE, newDeviceSteps, rowLabel, type StepRow, type WordsOffer } from "./new-device";

/** What the page shows of the pairing: the join's state, or a stand-in's. */
export type NewDeviceView = Pick<JoinPairingState, "step" | "code" | "link" | "ended" | "isAvailable" | "retry" | "asked">;

export interface NewDeviceProps {
  readonly view: NewDeviceView;
  /** "phone", "Mac", "PC", "computer" or "device". */
  readonly noun: string;
  readonly offer: WordsOffer;
  readonly onOtherEmail: () => void;
  /** The QR shown from the start, whatever the window (a dev state's); a wide window shows it from the start anyway. */
  readonly qrFirst?: boolean;
}

/** The QR a phone's camera reads at arm's length from a computer's screen; a phone held to another phone needs less. */
const QR_WIDE = 216;
const QR_NARROW = 184;
/** The companion a size smaller than on sign-in: the code and the steps are what this page is for. */
const MASCOT = 112;
/** From this wide the code and the steps sit side by side. */
const TWO_UP = 900;

export function NewDevice({ view, noun, offer, onOtherEmail, qrFirst = false }: NewDeviceProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const wide = useWideStep();
  const { width } = useWindowDimensions();
  const fontScale = useFontScale();
  // a computer's window: the code on one side, where it stands and the way to the words on the other, all in view at once
  const twoUp = wide && width >= TWO_UP;
  const [scrolled, onScroll] = useScrolled();
  const tilt = useSharedValue(0);
  const promoted = useSyncExternalStore(offer.subscribe, offer.isPromoted, offer.isPromoted);
  // where a computer shows the code a phone scans it, so the QR is up from the start; on a phone it's a tap away
  const [qr, setQr] = useState(wide || qrFirst);
  useEffect(() => {
    offer.start();
    return () => offer.stop();
  }, [offer]);

  const shows = !view.isAvailable || (promoted && offer.shows(view.step) === "promoted") ? "promoted" : "quiet";
  const steps = newDeviceSteps(view.step, noun, view.asked);
  const travel = reduced ? 0 : distance.base;

  const footer = (
    <View style={styles.footerStack}>
      {shows === "promoted" ? (
        <Animated.View entering={swapEnter(travel)} style={styles.footerStack}>
          <Text variant="subheadline" color="secondary" align="center">
            {NEW_DEVICE.nearby}
          </Text>
          <Button label={NEW_DEVICE.words} variant="secondary" onPress={() => offer.choose()} accessibilityHint={t`Opens the page to enter your 24 words`} />
        </Animated.View>
      ) : (
        <Button
          label={NEW_DEVICE.words}
          variant="ghost"
          haptic={null}
          onPress={() => offer.choose()}
          accessibilityHint={t`Opens the page to enter your 24 words`}
        />
      )}
      <PressableScale onPress={onOtherEmail} accessibilityRole="button" accessibilityLabel={NEW_DEVICE.otherEmail} style={styles.quiet}>
        <Text variant="footnote" color="tertiary" align="center">
          {NEW_DEVICE.otherEmail}
        </Text>
      </PressableScale>
    </View>
  );

  return (
    <View style={[styles.fill, { backgroundColor: c.bg.canvas }]}>
      <ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: insets.top, paddingBottom: 24 }, wide && WIDE.top]}
        contentInsetAdjustmentBehavior={NEVER_INSET}
      >
        <View style={[styles.column, twoUp && styles.columnWide]}>
          <StepTop />
          <StepMascot tilt={tilt} size={MASCOT} />
          <BrandHeading title={NEW_DEVICE.title(noun)} lede={NEW_DEVICE.lede(noun)} size="compact" align="center" />
          <View style={twoUp ? styles.twoUp : null}>
            <View style={[styles.card, twoUp && styles.half, { backgroundColor: c.bg.surface, borderColor: c.border.subtle, boxShadow: theme.elevation.card }]}>
              <CodeCard view={view} qr={qr && view.link !== undefined} wide={wide} fontScale={fontScale} />
              {view.step === "showing" && view.link !== undefined ? (
                <PressableScale onPress={() => setQr((on) => !on)} accessibilityRole="button" style={styles.toggle}>
                  <Text variant="subheadline.strong" color="accent" align="center">
                    {qr ? NEW_DEVICE.showCode : NEW_DEVICE.showQr}
                  </Text>
                </PressableScale>
              ) : null}
            </View>
            <View style={twoUp ? styles.half : null}>
              {/* a device that can't show a code has nothing to wait for: the words are its way on */}
              {view.isAvailable ? (
                <View style={styles.steps} accessibilityRole="list">
                  {steps.map((row, index) => (
                    <Row key={row.key} row={row} last={index === steps.length - 1} />
                  ))}
                </View>
              ) : null}
              {wide ? <View style={twoUp ? styles.sideFooter : WIDE.under}>{footer}</View> : null}
            </View>
          </View>
        </View>
      </ScrollView>
      <StatusVeil shown={scrolled} />
      {wide ? null : (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 8), backgroundColor: c.bg.canvas }]}>
          <View style={styles.column}>{footer}</View>
        </View>
      )}
    </View>
  );
}

/** The card's inside: the code (or its QR), a wait while one is made, or how the pairing ended and a new code offered. */
function CodeCard({ view, qr, wide, fontScale }: { view: NewDeviceView; qr: boolean; wide: boolean; fontScale: number }) {
  if (!view.isAvailable) {
    return (
      <Text variant="body" color="secondary" align="center">
        {NEW_DEVICE.cannot}
      </Text>
    );
  }
  if (view.step === "ended") {
    return (
      <View style={styles.ended}>
        <Text variant="body" color="danger" align="center" accessibilityRole="alert">
          {view.ended?.line ?? ""}
        </Text>
        <Button label={NEW_DEVICE.newCode} onPress={view.retry} />
      </View>
    );
  }
  if (view.step === "showing" && view.code !== undefined) {
    // the code at the largest size its 11 characters fit the card in one line, never above the type's own cap
    const size = Math.min(34, 34 / Math.max(1, fontScale * 0.85));
    return (
      <View style={styles.shown}>
        <Text variant="eyebrow" color="tertiary" align="center">
          {NEW_DEVICE.codeLabel}
        </Text>
        {qr && view.link !== undefined ? (
          <View style={[styles.qr, { backgroundColor: "#FFFFFF", boxShadow: "0 0 0 1px rgba(0,0,0,.06)" }]}>
            <PairingQr link={view.link} size={wide ? QR_WIDE : QR_NARROW} />
          </View>
        ) : null}
        {/* no live region: a new code replaces this one every minute, and a screen reader would read each over whatever the person is on */}
        <View accessible accessibilityLabel={codeLabel(view.code)}>
          <Text
            selectable
            align="center"
            numberOfLines={1}
            adjustsFontSizeToFit
            style={[
              styles.code,
              {
                fontFamily: typeScale["mono.words"].fontFamily,
                fontSize: qr ? typeScale["title.1"].fontSize : size,
                lineHeight: (qr ? typeScale["title.1"].fontSize : size) * 1.25,
              },
            ]}
          >
            {view.code}
          </Text>
        </View>
        <Text variant="footnote" color="tertiary" align="center">
          {qr ? NEW_DEVICE.qrLine : NEW_DEVICE.codeLine}
        </Text>
      </View>
    );
  }
  // making a code, or the other device has it: the card keeps its shape, so nothing jumps
  return (
    <View style={styles.making} accessible accessibilityLabel={view.step === "starting" || view.step === "idle" ? NEW_DEVICE.gettingCode : undefined}>
      <ActivityIndicator />
    </View>
  );
}

/** One step: its mark, its title, and its line while there is one. */
function Row({ row, last }: { row: StepRow; last: boolean }) {
  const { colors: c } = useTheme();
  const mark =
    row.state === "done" ? (
      <SymbolView name={{ ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" }} size={24} tintColor={c.status.successSolid} />
    ) : row.state === "now" ? (
      <ActivityIndicator size="small" color={c.accent.solid} />
    ) : row.state === "stopped" ? (
      <SymbolView name={{ ios: "exclamationmark.circle", android: "error", web: "error" }} size={24} tintColor={c.status.dangerSolid} />
    ) : (
      <View style={[styles.ring, { borderColor: c.border.strong }]} />
    );
  return (
    <View style={styles.row} accessible accessibilityLabel={rowLabel(row)} accessibilityRole="text">
      <View style={styles.mark}>{mark}</View>
      <View style={[styles.rowText, last ? null : { borderBottomColor: c.separator, borderBottomWidth: StyleSheet.hairlineWidth }]}>
        <Text variant="headline" color={row.state === "next" ? "tertiary" : "primary"}>
          {row.title}
        </Text>
        {row.line ? (
          <Text variant="subheadline" color="tertiary">
            {row.line}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact, flexGrow: 1 },
  column: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center" },
  columnWide: { maxWidth: 860 },
  twoUp: { flexDirection: "row", alignItems: "flex-start", gap: 32, marginTop: 8 },
  half: { flex: 1, minWidth: 0 },
  sideFooter: { marginTop: 20 },
  card: {
    marginTop: 20,
    paddingHorizontal: 20,
    paddingVertical: 20,
    borderRadius: radius.panel,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  shown: { alignItems: "center", gap: 10 },
  qr: { padding: 12, borderRadius: radius.row, borderCurve: "continuous", marginTop: 4 },
  code: { letterSpacing: 2, fontWeight: "500" },
  toggle: { minHeight: layout.hit, alignSelf: "center", justifyContent: "center", paddingHorizontal: 8 },
  ended: { gap: 14, paddingVertical: 4 },
  making: { minHeight: 132, alignItems: "center", justifyContent: "center" },
  steps: { marginTop: 20 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 14 },
  mark: { width: 28, minHeight: 52, alignItems: "center", justifyContent: "center" },
  rowText: { flex: 1, paddingVertical: 14, gap: 2 },
  ring: { width: 22, height: 22, borderRadius: 11, borderWidth: 2 },
  footer: { paddingHorizontal: layout.gutter.compact, paddingTop: 12 },
  footerStack: { gap: 4 },
  quiet: { minHeight: layout.hit, alignSelf: "center", justifyContent: "center", paddingHorizontal: 8 },
});
