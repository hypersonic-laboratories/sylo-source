/**
 * Connect your email (the founder: "Connectors (get email access first)"). After
 * Name, before Autonomy: once it has a name, Sylo asks in its own voice, and how much it does on its
 * own (the next step) reads better once you know what it can reach. Design intent:
 *  1. A plain consent screen: no mascot, no illustration, nothing that persuades. What
 *     Sylo can do with your email comes before the providers, so you read before you grant.
 *  2. Three lines say it: it reads to find bookings, bills and codes; it drafts, and nothing is sent
 *     without your yes; the access is sealed in your pod, and Settings disconnects it.
 *  3. The providers are rows (Gmail, Outlook; others later), each its own way to connect and each
 *     holding its own state in place: Connect · Connecting… · Connected with the account. Nothing is
 *     preselected. Connecting one doesn't hide the other (you can add both).
 *  4. The footer's one button is the way past, never smaller than a provider row: Not now (outline)
 *     until something is connected, then Continue (ink). Not now is fine, and the line under the
 *     providers says so before you choose.
 *  5. A provider's row opens the connect sheet (features/onboarding/connect/ConnectSheet), which asks what Sylo may do. This step
 *     runs on the sample store only (release.ts keeps it off the required path), so the sheet connects a sample account, and
 *     "Prototype: nothing is connected yet." sits over the footer in every state (as Keys' line).
 *  6. One line under the providers carries every outcome (resting · cancelled · failed · skipped),
 *     swapped in place in a slot that keeps its height: nothing jumps. Connected, it goes quiet (the
 *     row says it, and Continue is the way on).
 *  7. Texts and calls get one honest line: Sylo drafts, you tap Send or Call; no app can read them.
 *  8. Reduce Motion: the swaps fade without travel. Haptics: `commit` on a provider (the sheet
 *     opens), `success` when the pod finishes, `error` if it fails; none for Not now.
 *  9. Dev: ?state=idle|connecting|connected|cancelled|failed|skipped|sheet (&provider=outlook),
 *     ?autoplay=1 (Gmail through the sheet, then Continue; carries the whole flow), ?autoplay=gmail|
 *     cancel|fail|skip (&delay=<ms>), &rm=1, &y=<offset>|end.
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type LayoutChangeEvent, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { distance, layout, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { backTo } from "@/features/onboarding/back-to";
import {
  type ConnectAttempt,
  type ConnectSeed,
  connectedProviders,
  EMAIL_PROVIDERS,
  type EmailConnection,
  type EmailProvider,
  PROVIDERS,
  useConnectors,
} from "@/features/onboarding/connect/connectors";
import { PROVIDER_TEXT_INSET, ProviderRow } from "@/features/onboarding/connect/ProviderRow";
import { connectIntent } from "@/features/onboarding/connect/use-connectors";
import { StepBack, StepTop } from "@/features/onboarding/StepTop";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { WideRoom } from "@/features/onboarding/WideRoom";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { STEP_ROUTE, useOnboarding } from "@/state/onboarding";
import { BrandHeading, Button, lastWordsTogether, StatusVeil, Text, useScrolled } from "@/ui";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { NEVER_INSET } from "@/ui/scroll-inset";
import { useFontScale } from "../../ui/useFontScale";

type Glyph = SymbolViewProps["name"];

// why functions: words read at import would stay English; each draw asks the language again
const points = (): { glyph: Glyph; text: string }[] => [
  { glyph: { ios: "envelope.open", android: "drafts", web: "drafts" }, text: t`I read it to find bookings, bills and codes.` },
  { glyph: { ios: "square.and.pencil", android: "edit", web: "edit" }, text: t`I draft replies. Nothing is sent without your yes.` },
  { glyph: { ios: "lock", android: "lock", web: "lock" }, text: t`Your access is sealed in your pod. Disconnect it anytime in Settings.` },
];

const copy = () => ({
  resting: t`Not now is fine. You can connect it later in Settings.`,
  cancelled: t`Nothing was connected.`,
  // a second sign-in closed while the first is connected ("nothing" would read as if that one weren't)
  cancelledOther: (provider: string) => t`${provider} wasn’t connected.`,
  failed: (provider: string) => t`Couldn’t connect ${provider}. Try again.`,
  skipped: t`Skipped for now. You can connect it later in Settings.`,
  calls: t`For texts and calls, I draft and you tap Send or Call. No app can read your messages or call history.`,
  prototype: t`Prototype: nothing is connected yet.`,
});

const DEV_SEEDS: Record<string, ConnectSeed> = {
  idle: "none",
  connecting: "connecting",
  connected: "gmail",
  cancelled: "cancelled",
  failed: "failed",
  skipped: "skipped",
  sheet: "none",
};
const GLYPH = 20;

/** A provider's row from the sample store: Connect · Connecting… · Connected, with the account. */
function stepRow(p: EmailProvider, connection: EmailConnection | undefined, attempt: ConnectAttempt | null) {
  const { name, covers, company } = PROVIDERS[p];
  const account = connection?.account ?? "";
  const under = attempt?.phase === "signing-in" || attempt?.phase === "connecting";
  if (connection)
    return { provider: p, name, line: connection.account, lineKey: "account", state: "connected" as const, label: t`${name}, connected, ${account}` };
  if (under && attempt?.provider === p)
    return { provider: p, name, line: t`Connecting…`, lineKey: "connecting", state: "busy" as const, label: t`Connecting ${name}` };
  // another provider's sign-in is under way: this one waits its turn
  const state = under ? ("waiting" as const) : ("idle" as const);
  return { provider: p, name, line: covers, lineKey: "covers", state, label: t`Connect ${name}, ${covers}`, hint: t`Opens ${company}’s sign-in` };
}

export default function ConnectStep() {
  useLanguageUpdates();
  const COPY = copy();
  const theme = useTheme();
  const { colors: c } = theme;
  const insets = useSafeAreaInsets();
  // at large sizes a step outgrows the window and its words scroll under the clock: the veil covers them
  const [scrolled, onScroll] = useScrolled();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  const params = useLocalSearchParams<{ state?: string; autoplay?: string; rm?: string; y?: string; provider?: string; delay?: string }>();
  const dev = __DEV__ ? params.state : undefined;
  const autoplay = __DEV__ ? params.autoplay : undefined;
  useDevReduceMotion(params.rm);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const devScroll = useDevScroll(dev === "sheet" ? undefined : params.y, scrollRef);
  // a wide web window: one centred composition, the button under the words (features/onboarding/wide)
  const wide = useWideStep();

  // dev: seed the store before the first paint (each state renders headlessly); a layout effect, so a
  // store write never lands while another screen is rendering
  useLayoutEffect(() => {
    if (!__DEV__) return;
    if (dev && DEV_SEEDS[dev]) useConnectors.getState().seed(DEV_SEEDS[dev]);
    else if (autoplay) useConnectors.getState().seed("none");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connections = useConnectors((s) => s.connections);
  const attempt = useConnectors((s) => s.attempt);
  const skippedAt = useConnectors((s) => s.skippedAt);
  const connected = connectedProviders(connections).length > 0;

  // connected, the row says so (the account, Connected) and Continue is the way on: the caption goes
  // quiet, its slot keeping its height so nothing under it moves ("Not now is fine" would be stale)
  const line: { key: string; text: string; tone: "tertiary" | "danger" } | null =
    attempt?.phase === "failed"
      ? { key: "failed", text: COPY.failed(PROVIDERS[attempt.provider].name), tone: "danger" }
      : attempt?.phase === "cancelled"
        ? connected
          ? { key: "cancelled-other", text: COPY.cancelledOther(PROVIDERS[attempt.provider].name), tone: "tertiary" }
          : { key: "cancelled", text: COPY.cancelled, tone: "tertiary" }
        : connected
          ? null
          : skippedAt
            ? { key: "skipped", text: COPY.skipped, tone: "tertiary" }
            : { key: "resting", text: COPY.resting, tone: "tertiary" };

  // one press, one move: a second tap as the sheet or the next step comes in would push it twice
  const movedAt = useRef(Number.NEGATIVE_INFINITY);
  const mayMove = () => {
    if (Date.now() - movedAt.current < 800) return false;
    movedAt.current = Date.now();
    return true;
  };
  const open = (provider: EmailProvider, answer?: "connect" | "cancel") => {
    if (!mayMove()) return;
    connectIntent.set({ provider });
    router.push(`/connect-sheet${answer ? `?autoplay=${answer}` : ""}` as Href);
  };
  const next = () => {
    if (!mayMove()) return;
    const step = useOnboarding.getState().advance("connect");
    router.push(`${STEP_ROUTE[step]}${autoplay === "1" ? "?autoplay=1" : ""}` as Href);
  };
  const notNow = () => {
    useConnectors.getState().skip();
    next();
  };
  const back = () => (router.canGoBack() ? router.back() : backTo("/name"));

  // the dev script calls the latest handlers
  const openRef = useRef(open);
  const nextRef = useRef(next);
  const notNowRef = useRef(notNow);
  useEffect(() => {
    openRef.current = open;
    nextRef.current = next;
    notNowRef.current = notNow;
  });

  // ── dev: the sheet over the step, and the scripts
  useEffect(() => {
    if (!__DEV__) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    // `&delay=<ms>`: the script starts later (a film starts recording once the step is up)
    const later = Number(params.delay) || 0;
    const at = (t: number, fn: () => void) => timers.push(setTimeout(fn, t + later));
    const provider: EmailProvider = params.provider === "outlook" ? "outlook" : "gmail";
    if (dev === "sheet") at(700, () => openRef.current(provider));
    if (autoplay === "1" || autoplay === "gmail") at(1400, () => openRef.current("gmail", "connect"));
    if (autoplay === "1") at(7000, () => nextRef.current());
    if (autoplay === "cancel") at(1400, () => openRef.current("gmail", "cancel"));
    if (autoplay === "fail") {
      useConnectors.setState({ failNext: true });
      at(1400, () => openRef.current("gmail", "connect"));
    }
    if (autoplay === "skip") at(1800, () => notNowRef.current());
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const travel = reduced ? 0 : distance.base;
  // the outcome slot keeps the tallest of its lines' height (measured on unseen copies at this width
  // and text size), so a swap from one line to two never pushes what's under it
  const lines = [COPY.resting, COPY.cancelled, COPY.failed(PROVIDERS.outlook.name), COPY.skipped, COPY.cancelledOther(PROVIDERS.outlook.name)];
  const room = useTallest(lines.join("|"));
  const glyphTop = Math.max(0, (typeScale.callout.lineHeight * fontScale - GLYPH) / 2);

  const footer = (
    <>
      {/* every state: "sealed in your pod" isn't true in this build, as Keys' line */}
      <Text variant="footnote" color="tertiary" align="center" style={styles.proto} maxFontSizeMultiplier={1.6}>
        {COPY.prototype}
      </Text>
      {/* the way past: Not now until something is connected, then Continue (the old one leaves as the new arrives) */}
      <View style={styles.cta}>
        <LayoutAnimationConfig skipEntering>
          <Animated.View key={connected ? "continue" : "not-now"} entering={swapEnter(travel)} exiting={swapExit(travel)}>
            {connected ? (
              <Button label={t`Continue`} onPress={next} accessibilityHint={t`Next: how much I do on my own`} />
            ) : (
              <Button
                variant="secondary"
                label={t`Not now`}
                onPress={notNow}
                haptic={null}
                disabled={attempt?.phase === "connecting" || attempt?.phase === "signing-in"}
                accessibilityHint={t`Skips email for now. You can connect it later in Settings.`}
              />
            )}
          </Animated.View>
        </LayoutAnimationConfig>
      </View>
    </>
  );

  return (
    <View style={[styles.fill, { backgroundColor: c.bg.canvas }]}>
      <ScrollView
        ref={scrollRef}
        {...devScroll}
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentInsetAdjustmentBehavior={NEVER_INSET}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.scroll, wide && WIDE.scroll]}
      >
        <WideRoom above padded={WIDE.scroll.paddingVertical + insets.top} />
        <View style={[wide ? styles.contentWide : styles.content, { paddingTop: insets.top, paddingBottom: wide ? 0 : 24 }]}>
          <View style={styles.column}>
            <StepTop onBack={back} />
            {/* "your email?" held together: the title never ends on a lone word */}
            <BrandHeading eyebrow={t`Email`} title={t`Can I read your email?`} lede={t`Most errands start in your inbox.`} />

            <View style={styles.points}>
              {points().map((p) => (
                <View key={p.text} style={styles.point}>
                  <SymbolView name={p.glyph} size={GLYPH} weight="regular" tintColor={c.text.secondary} style={[styles.glyph, { marginTop: glyphTop }]} />
                  <Text variant="callout" color="secondary" lineBreakStrategyIOS="push-out" style={styles.pointText}>
                    {lastWordsTogether(p.text)}
                  </Text>
                </View>
              ))}
            </View>

            <View
              style={[styles.card, { backgroundColor: c.bg.surface, boxShadow: theme.elevation.card }]}
              accessibilityRole="list"
              accessibilityLabel={t`Email providers`}
            >
              {EMAIL_PROVIDERS.map((p, i) => (
                <Fragment key={p}>
                  {i > 0 ? <View style={[styles.hairline, { backgroundColor: c.separator }]} /> : null}
                  <ProviderRow {...stepRow(p, connections[p], attempt)} onConnect={() => open(p)} />
                </Fragment>
              ))}
            </View>

            <View style={[styles.line, { minHeight: room.h }]}>
              {lines.map((text, i) => (
                <View
                  key={text}
                  onLayout={room.onLayout}
                  style={styles.measure}
                  pointerEvents="none"
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  aria-hidden
                >
                  <View style={styles.lineRow}>
                    {/* the failed line is the one with a glyph */}
                    {i === 2 ? <View style={styles.lineGlyphRoom} /> : null}
                    <Text variant="footnote" lineBreakStrategyIOS="push-out" style={styles.lineText}>
                      {lastWordsTogether(text)}
                    </Text>
                  </View>
                </View>
              ))}
              {/* the first line is there at mount: it sits still (only a change swaps) */}
              <LayoutAnimationConfig skipEntering>
                {line ? (
                  <Animated.View key={line.key} entering={swapEnter(travel)} exiting={swapExit(travel)} style={styles.lineRow}>
                    {line.tone === "danger" ? (
                      <SymbolView
                        name={{ ios: "exclamationmark.circle.fill", android: "error", web: "error" }}
                        size={14}
                        tintColor={c.status.dangerText}
                        style={styles.lineIcon}
                      />
                    ) : null}
                    <Text
                      variant="footnote"
                      color={line.tone}
                      accessibilityRole={line.tone === "danger" ? "alert" : undefined}
                      lineBreakStrategyIOS="push-out"
                      style={styles.lineText}
                    >
                      {lastWordsTogether(line.text)}
                    </Text>
                  </Animated.View>
                ) : null}
              </LayoutAnimationConfig>
            </View>

            <View style={styles.calls}>
              <SymbolView
                name={{ ios: "message", android: "sms", web: "sms" }}
                size={16}
                tintColor={c.text.tertiary}
                style={{ marginTop: Math.max(0, (typeScale.footnote.lineHeight * fontScale - 16) / 2) }}
              />
              <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.lineText}>
                {lastWordsTogether(COPY.calls)}
              </Text>
            </View>
            {wide ? <View style={WIDE.under}>{footer}</View> : null}
          </View>
        </View>
        <WideRoom />
      </ScrollView>
      <StatusVeil shown={scrolled} />
      <StepBack onBack={back} />

      {wide ? null : (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View style={styles.column}>{footer}</View>
        </View>
      )}
    </View>
  );
}

/** The tallest of a few unseen copies (they report in one layout pass; a new text size or set starts over). */
function useTallest(key: string) {
  const { width } = useWindowDimensions();
  const fontScale = useFontScale();
  const id = `${fontScale}|${width}|${key}`;
  const [tallest, setTallest] = useState({ id, h: 0 });
  if (tallest.id !== id) setTallest({ id, h: 0 });
  return {
    h: tallest.id === id ? tallest.h : 0,
    onLayout: (e: LayoutChangeEvent) => {
      const next = e.nativeEvent.layout.height;
      setTallest((t) => (t.id !== id ? { id, h: next } : next > t.h + 0.5 ? { id, h: next } : t));
    },
  };
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1 },
  content: { flex: 1, paddingHorizontal: layout.gutter.compact },
  contentWide: { paddingHorizontal: layout.gutter.compact },
  column: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center" },
  points: { marginTop: 28, gap: 14 },
  point: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  glyph: { width: 24, height: GLYPH },
  pointText: { flex: 1 },
  card: { marginTop: 28, borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  // after the plate: the rows read as one list
  hairline: { height: StyleSheet.hairlineWidth, marginStart: PROVIDER_TEXT_INSET },
  line: { marginTop: 12 },
  // the unseen copies that size the slot
  measure: { position: "absolute", top: 0, left: 0, right: 0, opacity: 0 },
  lineGlyphRoom: { width: 14 },
  // on the card's inner edge, so the line reads as the providers' caption
  lineRow: { flexDirection: "row", alignItems: "flex-start", gap: 6, paddingHorizontal: 16 },
  lineIcon: { marginTop: 2 },
  lineText: { flex: 1 },
  calls: { marginTop: 16, flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 16 },
  proto: { marginBottom: 12 },
  footer: { paddingHorizontal: layout.gutter.compact, paddingTop: 12 },
  cta: { minHeight: layout.control, justifyContent: "flex-end" },
});
