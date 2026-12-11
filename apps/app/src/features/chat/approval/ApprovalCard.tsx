/**
 * ApprovalCard (KyKu PurchaseCard + ApprovalCard).
 *
 * One last look before money moves: exactly what, where, for how much, with which card, and until
 * when your yes holds. Paying is a slide and then a biometric check, never a tap.
 *
 *   ╭──────────────────────────────────────╮  radius 28 panel (bg.surface, card elevation); the
 *   │     Sylo wants to book a flight      │  centred over the amount; the needs-you comet laps
 *   │           (T) on tap.pt              │  the card (top of the light arbiter)
 *   │          ╭────── $620 ──────╮        │  the amount sits in a shield whose outline traces
 *   │           ╲ TAP 1331 · Oct 12╱       │  with the slide (one number: the slide's progress)
 *   │ Flight  TAP 1331 · Oct 12            │
 *   │ Price   $620 round trip              │
 *   │ Card    Visa ···· 4242               │
 *   │         🔒 Filled from your Vault…   │  the model never sees it (our privacy wording)
 *   │ ◷ Your yes holds until 6:20 PM       │
 *   │ [(🛡)     Slide to pay $620        ] │
 *   │ [            Not now               ] │  a step smaller
 *   ╰──────────────────────────────────────╯
 *
 * The mascot is NOT on this card: the header bust holds the static guard pose (needs-you still,
 * ring still) while the approval waits, never smiling, never moving toward Allow.
 * Money never animates.
 *
 * The decision MORPHS the card into its receipt capsule: content leaves first
 * (150 ms, 4 pt up), the shell (a childless absolute layer, so animating its size re-lays out
 * nothing else) settles from the panel to the capsule's measured size on `settle`, and the receipt's
 * words arrive as the shell lands. When the spring rests, one commit swaps the held
 * layout for the capsule itself, at the identical size, so the swap is invisible.
 * Approved: "Booked · TAP 1331 · $620 · Receipt in your record". Not now: "You said not now." (a
 * neutral receipt; the header hedgehog nods, calmly). Reduce Motion: a 150 ms crossfade.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { duration, ease, ms, radius, springs, typeScale, useReducedMotion, useTheme } from "@/design";
import { Beam, ShieldTrace } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { ApprovalRequest } from "@/mock/events";
import { LetterDisc, PressableScale, Text } from "@/ui";
import { type SlidePhase, SlideToApprove } from "@/ui/SlideToApprove";
import { useFontScale } from "../../../ui/useFontScale";
import { unbroken, useFirstLine } from "../cards/parts";
import { Receipt, receiptCorner } from "../cards/Receipt";
import { useOwnsLight } from "../light";
import { appearStyle } from "../motion";
import { type AssistantItem, useChat } from "../store";
import { useChatColumn } from "../useChatColumn";

const PAD = 20;
const FRESH = 2500;

/** Dev only: headless scripts drive the card's real paths. */
export const approvalDev = { decline: () => {} };

type Stage = "card" | "morph" | "receipt";
type Size = { w: number; h: number };

export function ApprovalCard({ turn, name }: { turn: AssistantItem; name: string }) {
  useLanguageUpdates();
  const approval = turn.approval!;
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const decision = turn.decision;
  const [stage, setStage] = useState<Stage>(() => (decision ? "receipt" : "card"));
  const [outcome, setOutcome] = useState<"approved" | "declined">(decision?.outcome ?? "approved");
  const [fresh] = useState(() => !decision && !!turn.approvalAt && Date.now() - turn.approvalAt < FRESH);
  const [phase, setPhase] = useState<SlidePhase>("idle");
  const card = useRef<Size>({ w: 0, h: 0 });
  const [held, setHeld] = useState<Size | null>(null);
  const capsules = useRef<Record<"approved" | "declined", Size>>({ approved: { w: 0, h: 0 }, declined: { w: 0, h: 0 } });
  const progress = useSharedValue(0);
  const ownsLight = useOwnsLight("approval", turn.id);
  // the clock and the lock ride the first line of words that wrap at large text sizes
  const clockDown = useFirstLine(typeScale.footnote.lineHeight, 12);
  // where the morph's corner lands: the receipt's own at this text size
  const landing = receiptCorner(useFontScale());
  const lockDown = useFirstLine(typeScale.caption.lineHeight, 10);

  // morph readings: m (shell), c (old content), r (receipt words)
  const m = useSharedValue(0);
  const c = useSharedValue(1);
  const r = useSharedValue(0);
  const from = useSharedValue<Size>({ w: 0, h: 0 });
  const to = useSharedValue<Size>({ w: 0, h: 0 });

  const morph = (o: "approved" | "declined") => {
    const size = card.current;
    const target = capsules.current[o];
    setOutcome(o);
    useChat.getState().decide(turn.id, o);
    if (!size.w || !target.w) {
      setStage("receipt");
      return;
    }
    to.set(target);
    setHeld(size);
    setStage("morph");
    const landed = (done?: boolean) => {
      "worklet";
      if (done) scheduleOnRN(setStage, "receipt");
    };
    if (reduced) {
      c.set(withTiming(0, { duration: ms(duration.quick), easing: ease.out }));
      r.set(withTiming(1, { duration: ms(duration.quick), easing: ease.out }));
      m.set(withTiming(1, { duration: ms(duration.quick), easing: ease.out }, landed));
      return;
    }
    // content leaves first and fast (exits ~60% of enters); the shell settles; the words arrive as it lands
    c.set(withTiming(0, { duration: ms(duration.quick), easing: ease.out }));
    m.set(withSpring(1, springs.settle, landed));
    // why 100 ms: the old words are mostly gone; the new ones arrive while the shell is still settling
    r.set(withDelay(ms(100), withTiming(1, { duration: ms(duration.fast), easing: ease.out })));
  };

  useEffect(() => {
    if (!__DEV__) return;
    approvalDev.decline = () => morph("declined");
    return () => {
      approvalDev.decline = () => {};
    };
  });

  const shellStyle = useAnimatedStyle(() => {
    const k = m.get();
    const a = from.get();
    const b = to.get();
    if (!a.w) return { opacity: 0 };
    return {
      opacity: 1,
      width: a.w + (b.w - a.w) * k,
      height: a.h + (b.h - a.h) * k,
      // the corner eases from the panel's 28 to the receipt's (radius never springs past)
      borderRadius: radius.panel + (Math.min(b.h / 2, landing) - radius.panel) * Math.min(1, k),
    };
  });
  const contentStyle = useAnimatedStyle(() => ({
    opacity: c.get(),
    transform: [{ translateY: reduced ? 0 : -4 * (1 - c.get()) }],
  }));
  const receiptStyle = useAnimatedStyle(() => ({ opacity: r.get() }));

  if (stage === "receipt") {
    return (
      // the room the receipt frees at the end of the chat stays: the turn holds its height (Messages)
      <ReceiptCapsule approval={approval} outcome={decision?.outcome ?? outcome} />
    );
  }

  const pending = stage === "card" && !decision;
  return (
    <Animated.View style={fresh ? appearStyle(reduced, 0) : null}>
      <View
        style={[styles.outer, held ? { height: held.h } : null]}
        onLayout={(e) => {
          if (stage !== "card") return;
          card.current = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
          // the shell IS the card's surface at rest, so the morph's first frame mounts nothing new
          from.set(card.current);
        }}
      >
        {/* the shell: panel at rest, the receipt capsule at the end of the morph */}
        <Animated.View pointerEvents="none" style={[styles.shell, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }, shellStyle]} />

        <Animated.View style={contentStyle} pointerEvents={stage === "card" ? "auto" : "none"}>
          <Beam
            variant="comet"
            radius={radius.panel}
            active={pending || stage === "morph"}
            // needs-you is the top light. While your hand owns the slide (dragging, checking,
            // done) the trail and the shield trace are the light, so the lap holds its phase; it
            // resumes from there if the thumb goes home
            moving={pending && ownsLight && (phase === "idle" || phase === "failed")}
            style={styles.panel}
          >
            <View style={styles.body} accessibilityRole="summary">
              {/* centred over the centred amount (the founder's call): the ask, then the site with its disc */}
              <View style={styles.head}>
                <Text variant="headline" align="center" accessibilityRole="header">{t`${name} wants to ${{ ask: approval.ask }}`}</Text>
                {approval.site ? (
                  <View style={styles.site}>
                    <LetterDisc domain={approval.site.domain} size={16} />
                    <Text variant="footnote" color="tertiary">
                      {t`on ${{ domain: approval.site.domain }}`}
                    </Text>
                  </View>
                ) : null}
              </View>

              {approval.amount ? <Amount approval={approval} progress={progress} /> : null}

              <View style={[styles.rows, { borderColor: colors.separator }]}>
                {approval.rows?.map((row, i) => (
                  <View
                    key={`${row.label}-${i}`}
                    style={[styles.row, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator } : null]}
                    accessible
                    accessibilityLabel={`${row.label}: ${row.value}${row.note ? `. ${row.note}` : ""}`}
                  >
                    <View style={styles.rowLine}>
                      <Text variant="footnote" color="tertiary" style={styles.rowLabel}>
                        {row.label}
                      </Text>
                      <Text variant="subheadline" style={[styles.rowValue, styles.tabular]}>
                        {row.value}
                      </Text>
                    </View>
                    {row.note ? (
                      // the note takes the row's full width: the claim reads as one line, no widow
                      <View style={styles.vault}>
                        {row.vault ? (
                          <SymbolView
                            name={{ ios: "lock.fill", android: "lock", web: "lock" }}
                            size={10}
                            tintColor={colors.text.tertiary}
                            style={{ marginTop: lockDown }}
                          />
                        ) : null}
                        <Text variant="caption" color="tertiary" style={styles.flex}>
                          {row.note}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ))}
              </View>

              {approval.holdsUntil ? (
                <View style={styles.deadline} accessible accessibilityLabel={t`Your yes holds until ${{ holdsUntil: approval.holdsUntil }}`}>
                  <SymbolView
                    name={{ ios: "clock", android: "schedule", web: "schedule" }}
                    size={12}
                    tintColor={colors.text.tertiary}
                    style={{ marginTop: clockDown }}
                  />
                  <Text variant="footnote" color="tertiary" style={styles.flex}>
                    {unbroken(t`Your yes holds until ${{ holdsUntil: approval.holdsUntil }}`)}
                  </Text>
                </View>
              ) : null}

              <View style={styles.actions}>
                <SlideToApprove
                  label={approval.action ?? t`Slide to ${{ ask: approval.ask }}`}
                  progress={progress}
                  reason={payReason(approval)}
                  onApproved={() => morph("approved")}
                  onPhase={setPhase}
                  disabled={!pending}
                />
                <NotNow disabled={!pending || phase === "checking" || phase === "done"} onPress={() => morph("declined")} />
              </View>
            </View>
          </Beam>
        </Animated.View>

        {stage === "morph" ? (
          <Animated.View style={[styles.receiptOver, receiptStyle]} pointerEvents="none">
            <ReceiptCapsule approval={approval} outcome={outcome} bare />
          </Animated.View>
        ) : null}

        {/* measure both receipts up front, so the morph knows where it’s going on its first frame */}
        {stage === "card"
          ? (["approved", "declined"] as const).map((o) => (
              <View
                key={o}
                style={styles.measure}
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                onLayout={(e) => {
                  capsules.current[o] = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
                }}
              >
                <ReceiptCapsule approval={approval} outcome={o} />
              </View>
            ))
          : null}
      </View>
    </Animated.View>
  );
}

/** The amount inside the shield; the outline traces with the slide. Money never animates. */
function payReason(approval: ApprovalRequest): string {
  const amount = approval.amount?.display ?? "";
  const site = approval.site?.domain ?? t`the site`;
  return t`Pay ${amount} on ${site}`.replace("  ", " ");
}

function Amount({ approval, progress }: { approval: ApprovalRequest; progress: SharedValue<number> }) {
  useLanguageUpdates();
  // computed, not measured, so the card's height is right on its first frame
  const width = Math.min(useChatColumn() - PAD * 2, 232);
  return (
    <View style={styles.amountRow} accessible accessibilityLabel={`${t`Total ${{ display: approval.amount!.display }}`}, ${approval.subject ?? ""}`}>
      {width > 0 ? (
        <ShieldTrace width={width} height={94} progress={progress}>
          <Text variant="numeric.display" style={styles.amount} maxFontSizeMultiplier={1.2}>
            {approval.amount!.display}
          </Text>
          {approval.subject ? (
            <Text variant="footnote" color="secondary" maxFontSizeMultiplier={1.2} style={styles.tabular}>
              {approval.subject}
            </Text>
          ) : null}
        </ShieldTrace>
      ) : null}
    </View>
  );
}

/** "Not now": under the slide, a step smaller and plainer than it (never the yes's equal). No haptic. */
function NotNow({ onPress, disabled }: { onPress: () => void; disabled: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={disabled ? undefined : onPress}
      disabled={disabled}
      accessibilityLabel={t`Not now`}
      accessibilityHint={t`Nothing is booked or paid.`}
      style={[styles.notNow, { borderColor: colors.border.default, opacity: disabled ? 0.5 : 1 }]}
    >
      <Text variant="subheadline.strong" color="secondary" maxFontSizeMultiplier={1.3}>
        <Trans>Not now</Trans>
      </Text>
    </PressableScale>
  );
}

/**
 * What stays in the record where the request was (KyKu ReceiptRow): small, settled, readable later.
 * The chat's one Receipt, so a paid flight and a posted message leave the same mark in the record.
 */
export function ReceiptCapsule({ approval, outcome, bare = false }: { approval: ApprovalRequest; outcome: "approved" | "declined"; bare?: boolean }) {
  useLanguageUpdates();
  const ok = outcome === "approved";
  const text = ok ? (approval.receipt?.approved ?? t`Approved`) : (approval.receipt?.declined ?? t`You said not now.`);
  return <Receipt mark={ok ? "done" : "neutral"} text={text} bare={bare} />;
}

const styles = StyleSheet.create({
  outer: { alignSelf: "stretch" },
  shell: { position: "absolute", top: 0, left: 0, borderCurve: "continuous" },
  panel: { borderRadius: radius.panel, borderCurve: "continuous" },
  body: { padding: PAD, gap: 12 },
  head: { alignItems: "center", gap: 4 },
  site: { flexDirection: "row", alignItems: "center", gap: 6 },
  amountRow: { alignItems: "center", alignSelf: "stretch" },
  amount: { marginTop: 10 },
  tabular: { fontVariant: ["tabular-nums"] },
  rows: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  // the same rhythm and label column as every other card's Facts (parts: 8 over and under, 52 wide)
  row: { paddingVertical: 8, gap: 4 },
  rowLine: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  rowLabel: { width: 52, paddingTop: 1 },
  rowValue: { flex: 1, minWidth: 0 },
  vault: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  flex: { flex: 1 },
  deadline: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: -2 },
  actions: { gap: 8, marginTop: 2 },
  notNow: {
    minHeight: 40,
    borderRadius: radius.full,
    borderCurve: "continuous",
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  receiptOver: { position: "absolute", top: 0, left: 0, maxWidth: "100%" },
  measure: { position: "absolute", top: 0, left: 0, opacity: 0, maxWidth: "100%" },
});
