/**
 * The Emergency Kit on real recovery words, in the prototype's look (screens/(onboarding)/kit.tsx is the design intent; KitCard is its card):
 * the sealed envelope, peeled; the 24 words under fog, wiped or shown; "I'm not looking." while any is visible; "I've saved it" once
 * they've been looked at. Required on a first device: there is no Not now and no way back. Where this device can't make words it says so
 * truly and Continue goes on; where the account couldn't be read, Try again. The one exception is the computer path's offer before the
 * egg, whose route passes `onNotNow`: only there does it say Not now.
 *
 * Everything it does with the words is KitFlow's (flow.ts), on src/core's Recovery. The words are drawn only inside KitCard, under the fog.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Alert, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSecureScreen } from "@/core/device/secure-screen";
import { distance, layout, radius, useReducedMotion, useTheme } from "@/design";
import { KitCard, kitColumn } from "@/features/kit/KitCard";
import { saveCopy, sweepKitCopy } from "@/features/kit/kitCopy";
import { sweepsOnLeaving } from "@/features/kit/kitCopyLinger";
import { StepBack, StepTop } from "@/features/onboarding/StepTop";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { WideRoom } from "@/features/onboarding/WideRoom";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { BrandHeading, Button, StatusVeil, Text, useScrolled } from "@/ui";
import { copyWarning, KEEP_LINES, KIT_LINES, type KitFlow, type KitView } from "./flow";

const COPY = {
  get eyebrow() {
    return t`Emergency Kit`;
  },
  get title() {
    return t`Save your\nEmergency Kit.`;
  },
  // the designed lede names a passkey this build doesn't have, and "not even us" is an open wording question: the true sentence of the same shape
  get lede() {
    return t`Your way back in if you lose this device. You’ll only see them once.`;
  },
  get keep() {
    return t`Write them down in order. Anyone who has them can open your Sylo.`;
  },
  get look() {
    return t`Wipe the fog or tap Show words.`;
  },
  get cannotTitle() {
    return t`Your Emergency Kit`;
  },
} as const;

export function useKitView(flow: KitFlow): KitView {
  return useSyncExternalStore(flow.subscribe, flow.getView, flow.getView);
}

export type EmergencyKitProps = {
  flow: KitFlow;
  /** Who isn't looking ("Your Sylo" before it has a name). */
  name: string;
  /** Dev: "Show words" on from the start. */
  showAllAtStart?: boolean;
  /** Dev, sample words only (KitCard `devKeepOnHide`). */
  devKeepOnHide?: boolean;
  /** A way back, where the Kit is opened from the app (Tasks) rather than being the sign-in walk's required step. */
  onBack?: () => void;
  /** Wide web in a pane of fixed height (Settings' modal): the actions stay pinned under the scrolling Kit instead of riding under its words, so the button is never cut by the pane's edge. */
  pinFooter?: boolean;
  /** The computer path's offer only: a Not now under the actions, which answers the offer unsaved (KitFlow `notNow`). */
  onNotNow?: () => void;
};

export function EmergencyKit({ flow, name, showAllAtStart, devKeepOnHide, onBack, pinFooter, onNotNow }: EmergencyKitProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [scrolled, onScroll] = useScrolled();
  const { width: winW } = useWindowDimensions();
  const wide = useWideStep();
  const view = useKitView(flow);
  const column = kitColumn(winW);
  const travel = reduced ? 0 : distance.base;
  // the words are on this screen: out of screenshots and the recents list (Android), and a copy of the PDF is not left in the cache (iOS sweeps on leaving; Android waits for the linger and the next launch)
  useSecureScreen(view.phase === "kit" && view.words !== null);
  useEffect(() => (sweepsOnLeaving(Platform.OS) ? sweepKitCopy : undefined), []);

  // the heading of the last settled read: Try again reads the account again and keeps it until the answer comes, rather than jumping to the
  // Kit's heading and back (the first read shows the Kit's, which is what it nearly always is)
  const settledPlain = view.phase === "cannot" || view.phase === "unreachable";
  const [plain, setPlain] = useState(settledPlain);
  if (view.phase !== "checking" && view.phase !== "answered" && settledPlain !== plain) setPlain(settledPlain);
  const retrying = view.phase === "checking" && plain;
  // answered, the page is on its way out (a replace slides it away on a phone): the card stays as it was, its words gone, instead of turning
  // into the spinner of a check
  const card = view.phase === "kit" || (view.phase === "answered" && view.opened);

  const footer = <Footer flow={flow} view={view} retrying={retrying} onNotNow={onNotNow} />;
  // under the words (one centred composition), or pinned to the bottom as on a phone
  const inline = wide && !pinFooter;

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
        {/* no way back on the walk: sign-in is behind it, and words can't be shown again */}
        <StepTop onBack={onBack} />
        <BrandHeading eyebrow={COPY.eyebrow} title={plain ? COPY.cannotTitle : COPY.title} lede={plain ? undefined : COPY.lede} />

        {card ? (
          <KitCard
            // new words after a refusal come on a fresh card: fogged again, and told as seen again once looked at ("I've saved it" waits on it)
            key={view.batch}
            width={column}
            words={view.words}
            opened={view.opened}
            onPeel={() => void flow.peel()}
            name={name}
            onSeen={() => flow.seen()}
            showAllAtStart={showAllAtStart}
            devKeepOnHide={devKeepOnHide}
          />
        ) : view.phase === "cannot" || view.phase === "unreachable" ? (
          <Animated.View entering={swapEnter(travel)} style={[styles.panel, { backgroundColor: c.bg.surface, boxShadow: theme.elevation.card }]}>
            <Text variant="body" color="secondary" accessibilityRole={view.phase === "unreachable" ? "alert" : undefined}>
              {view.line}
            </Text>
          </Animated.View>
        ) : (
          <View style={[styles.panel, styles.waiting, { backgroundColor: c.bg.surface }]} accessible accessibilityLabel={t`Checking your account`}>
            <ActivityIndicator color={c.text.tertiary} />
          </View>
        )}

        {card ? (
          <View style={styles.under}>
            {view.making ? (
              <ActivityIndicator color={c.text.tertiary} accessibilityLabel={t`Making your words`} />
            ) : view.line ? null : (
              <Text variant="footnote" color="tertiary" align="center">
                {view.opened && !view.seen ? COPY.look : COPY.keep}
              </Text>
            )}
          </View>
        ) : null}
        {inline ? <View style={WIDE.under}>{footer}</View> : null}
        <WideRoom />
      </ScrollView>
      <StatusVeil shown={scrolled} />
      {onBack ? <StepBack onBack={onBack} /> : null}
      {inline ? null : <View style={[styles.footer, styles.column, { width: column, paddingBottom: Math.max(insets.bottom, 16) }]}>{footer}</View>}
    </View>
  );
}

/** What can be done from here, and only that: the Kit has no Not now, but where the computer path's offer passes one. */
function Footer({ flow, view, retrying, onNotNow }: { flow: KitFlow; view: KitView; retrying: boolean; onNotNow?: () => void }) {
  const reduced = useReducedMotion();
  const travel = reduced ? 0 : distance.base;
  // what went wrong sits right over what to do about it, so it's never scrolled away under the card
  const problem =
    view.phase === "kit" && view.line ? (
      <Animated.View key={view.line} entering={swapEnter(travel)} exiting={swapExit(travel)} style={styles.problem}>
        <Text variant="footnote" color="danger" align="center" accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {view.line}
        </Text>
      </Animated.View>
    ) : null;
  // it stays while a save is under way (held, not gone), so the button just pressed never drops under the finger
  const later = onNotNow !== undefined && (view.phase === "kit" || view.phase === "unreachable" || retrying);
  const held = view.saving || retrying;
  return (
    <View style={later ? styles.pair : undefined}>
      {problem}
      <Actions flow={flow} view={view} retrying={retrying} />
      {later ? <Button label={t`Not now`} variant="ghost" haptic={null} disabled={held} onPress={onNotNow} /> : null}
    </View>
  );
}

/**
 * The phone's store answers in a blink, and the screen moves on while a busy button is still fading: iOS's
 * view mounting asserts on a view that leaves mid-fade (the app closed on the tap, seen on a simulator).
 * So "Save it for me" shows its spinner only for a save that is really taking time.
 */
const KEEP_SPINNER_AFTER_MS = 300;

/** The share sheet would not open for "Save a copy": the words went nowhere, and the other ways stay. */
const copyFailedLine = () => t`Couldn’t open the share sheet. Try again.`;

/** "Save a copy" asks first: the file goes to whatever the share sheet offers, and anyone who gets it can open the Sylo. */
function askCopy(share: () => void) {
  Alert.alert(t`Save a copy`, copyWarning(), [
    { text: t`Cancel`, style: "cancel" },
    { text: t`Share`, onPress: share },
  ]);
}

function useAfter(on: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) {
      setLate(false);
      return;
    }
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return late;
}

function Actions({ flow, view, retrying }: { flow: KitFlow; view: KitView; retrying: boolean }) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  const enter = swapEnter(reduced ? 0 : distance.base);
  const slowKeep = useAfter(view.saving, KEEP_SPINNER_AFTER_MS);
  const [copyFailed, setCopyFailed] = useState(false);
  if (view.phase === "cannot") return <Button label={t`Continue`} onPress={() => flow.goOn()} />;
  if (view.phase === "unreachable") return <Button label={t`Try again`} onPress={() => void flow.retry()} />;
  // reading again after Try again: the same button, busy, until the account answers
  if (retrying) return <Button label={t`Try again`} loading disabled />;
  if (view.phase !== "kit" || !view.opened || view.making) return <View style={styles.placeholder} />;
  if (view.refused) {
    return (
      <Animated.View entering={enter} style={styles.pair}>
        <Button label={t`Make new words`} onPress={() => void flow.makeAgain()} />
        <Button label={t`Continue without them`} variant="ghost" haptic={null} onPress={() => flow.goOn()} />
      </Animated.View>
    );
  }
  if (view.words === null) return <Button label={t`Try again`} onPress={() => void flow.makeAgain()} />;
  const words = view.words;
  // nothing is offered until the words have been looked at once, so a saved Kit is a second copy of words the person has seen, never the only one
  if (!view.seen) return <View style={styles.placeholder} />;
  const keep = view.keeping !== null;
  const keepLines = KEEP_LINES[Platform.OS === "ios" ? "ios" : "android"];
  const copy = Platform.OS !== "web";
  // the account's save failing for the network reads "Try again" on the one button that does only that
  const retry = view.line === KIT_LINES.network && !keep;
  const saved = (
    <Button
      label={retry ? t`Try again` : t`I’ve saved it`}
      variant={keep ? "secondary" : "ink"}
      haptic={keep ? null : undefined}
      loading={view.saving && !keep}
      onPress={() => void flow.save()}
      style={keep ? styles.half : undefined}
    />
  );
  const copyButton = copy ? (
    <Button
      label={t`Save a copy`}
      variant="secondary"
      haptic={null}
      onPress={() => askCopy(() => void saveCopy(words).then((shared) => setCopyFailed(!shared)))}
      style={keep ? styles.half : undefined}
    />
  ) : null;
  return (
    <Animated.View entering={enter} style={styles.pair}>
      {copyFailed ? (
        <Text variant="footnote" color="danger" align="center" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {copyFailedLine()}
        </Text>
      ) : null}
      {keep ? (
        <Text variant="footnote" color="secondary" align="center" style={styles.where}>
          {keepLines.where} {keepLines.risk}
        </Text>
      ) : null}
      {keep ? (
        <Button
          label={t`Save it for me`}
          loading={slowKeep}
          onPress={() => void flow.keepForMe()}
          accessibilityHint={t`Saves your Emergency Kit to your phone's secure store, which syncs if iCloud Keychain or Google backup is on`}
        />
      ) : null}
      {keep ? (
        <View style={styles.row}>
          {copyButton}
          {saved}
        </View>
      ) : (
        <>
          {copyButton}
          {saved}
        </>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { alignSelf: "center" },
  panel: { marginTop: 14, padding: 20, borderRadius: radius.panel, borderCurve: "continuous" },
  waiting: { minHeight: 120, alignItems: "center", justifyContent: "center" },
  under: { marginTop: 12, minHeight: 36, justifyContent: "center", paddingHorizontal: 8 },
  footer: { paddingTop: 12 },
  pair: { gap: 8 },
  row: { flexDirection: "row", gap: 8 },
  half: { flex: 1 },
  problem: { paddingHorizontal: 8, paddingBottom: 12 },
  where: { paddingHorizontal: 8, paddingBottom: 4 },
  placeholder: { minHeight: layout.control },
});
