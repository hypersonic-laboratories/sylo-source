/**
 * Report a reply: a small sheet on the phone, a dialog on the web (the app's one dialog, SettingsDialog).
 * Google Play's AI-generated-content policy and App Store 1.2 ask for this inside the app, without
 * leaving it.
 *
 *   Report this reply
 *   "The first two lines of what it said…"
 *   ○ Offensive            Rude, hateful or sexual
 *   ○ Harmful or dangerous Could hurt someone, or help someone hurt others
 *   ○ Inaccurate           Wrong, made up or misleading
 *   ○ Something else
 *   Add a note (optional)  ┌──────────┐
 *   [ Send report ]  [ Cancel ]            →   Thanks — we’ll review this reply.   [ Done ]
 *
 * One POST /v1/feedback { kind: 'reply', reason, reply, note? } through the session's report sender
 * (./report.ts, src/core/feedback). The reply's words go with it, and the sheet says so under the quote.
 * Words of the person's own are never needed; a reason is (said under the options on Send, never a
 * disabled button). The thanks is said only once the backend has taken it.
 *
 * Route: /report-reply?id=<turn id>. Dev: ?state=sent shows the thanks.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { MOCK } from "@/api";
import { announce, duration, ms, radius, useReducedMotion, useTheme } from "@/design";
import { ErrorLine } from "@/features/settings/parts";
import { SettingsDialog } from "@/features/settings/shell/dialog";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Button, Field, lastWordsTogether, PressableScale, Text } from "@/ui";
import { quoteOf } from "./reply";
import {
  NOTE_MAX,
  REPORT_FAILED,
  REPORT_NEEDS_REASON,
  REPORT_SENDS_REPLY,
  REPORT_THANKS,
  type ReportReason,
  replyReport,
  reportProblem,
  reportReasons,
} from "./report";
import { type AssistantItem, useChat } from "./store";

export function ReportReplySheet() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ id?: string; state?: string }>();
  const { colors } = useTheme();
  const turn = useChat((s) => s.items.find((it) => it.id === params.id && it.kind === "assistant")) as AssistantItem | undefined;
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState("");
  const [needs, setNeeds] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(__DEV__ && params.state === "sent");
  const [leaving, setLeaving] = useState(false);
  const closing = useRef(false);

  const close = () => {
    if (closing.current) return;
    closing.current = true;
    const go = () => {
      if (router.canGoBack()) router.back();
      else router.replace("/chat");
    };
    if (Platform.OS !== "web") return go();
    // the web: the dialog fades (150 ms), then its route goes
    setLeaving(true);
    setTimeout(go, ms(duration.quick));
  };

  const submit = async () => {
    if (sending) return;
    if (!reason) {
      setNeeds(true);
      announce(REPORT_NEEDS_REASON(), { assertive: true, shownIn: "alert" });
      return;
    }
    setSending(true);
    setError(null);
    try {
      // the sample build (dev only) sends nothing; a store build always does
      if (!MOCK) {
        const sender = useSession.getState().feedback;
        const sent = sender ? await sender.reportReply(replyReport({ reason, note, reply: turn?.text ?? "" })) : undefined;
        if (!sent?.ok) {
          const problem = reportProblem(sent?.reason ?? "failed");
          setError(problem);
          announce(problem, { assertive: true, shownIn: "alert" });
          return;
        }
      }
      setSent(true);
      announce(REPORT_THANKS(), { shownIn: "live-region" });
    } catch {
      setError(REPORT_FAILED());
    } finally {
      setSending(false);
    }
  };

  // the web: the reasons come first, so focus starts on the safe answer (react-native-web's trap would take the first control)
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const t = setTimeout(() => (document.querySelector('[data-testid="report-cancel"], [data-testid="report-done"]') as HTMLElement | null)?.focus(), 60);
    return () => clearTimeout(t);
  }, [sent]);

  // a glimpse of which reply, in the words a reply quotes (links as their words, no markdown marks)
  const preview = turn ? quoteOf(turn.text) : undefined;
  return (
    <SettingsDialog label={t`Report this reply`} leaving={leaving} onDismiss={close}>
      {sent ? (
        <ReportThanks />
      ) : (
        <>
          <View style={styles.head}>
            <Text variant="title.2" accessibilityRole="header">
              <Trans>Report this reply</Trans>
            </Text>
            {preview ? (
              <Text variant="footnote" color="tertiary" numberOfLines={2} accessibilityLabel={t`The reply: ${preview}`}>
                {`“${preview}”`}
              </Text>
            ) : null}
            <Text variant="footnote" color="secondary" testID="report-sends-reply">
              {REPORT_SENDS_REPLY()}
            </Text>
          </View>
          <View role="radiogroup" aria-label={t`What’s wrong with it`} style={styles.reasons}>
            {reportReasons().map((r) => {
              const on = r.id === reason;
              return (
                <PressableScale
                  key={r.id}
                  onPress={() => {
                    setReason(r.id);
                    setNeeds(false);
                  }}
                  haptic="select"
                  pressScale="pressLarge"
                  accessibilityRole="radio"
                  accessibilityLabel={r.title}
                  accessibilityHint={r.line}
                  accessibilityState={{ checked: on }}
                  aria-checked={on}
                  style={[
                    styles.reason,
                    { backgroundColor: on ? colors.accent.subtle : colors.bg.sunken, boxShadow: on ? `inset 0 0 0 1.5px ${colors.accent.border}` : undefined },
                  ]}
                >
                  <SymbolView
                    name={
                      on
                        ? { ios: "largecircle.fill.circle", android: "radio_button_checked", web: "radio_button_checked" }
                        : { ios: "circle", android: "radio_button_unchecked", web: "radio_button_unchecked" }
                    }
                    size={20}
                    tintColor={on ? colors.accent.text : colors.text.tertiary}
                  />
                  <View style={styles.words}>
                    <Text variant="body" style={on ? { color: colors.accent.text } : null}>
                      {r.title}
                    </Text>
                    <Text variant="footnote" color="secondary">
                      {r.line}
                    </Text>
                  </View>
                </PressableScale>
              );
            })}
            {needs ? <ErrorLine text={REPORT_NEEDS_REASON()} /> : null}
          </View>
          <Field
            label={t`Add a note (optional)`}
            value={note}
            onChangeText={setNote}
            maxLength={NOTE_MAX}
            multiline
            textAlignVertical="top"
            accessibilityLabel={t`Add a note (optional)`}
            inputStyle={styles.note}
          />
          {error ? <ErrorLine text={error} /> : null}
          <View style={styles.actions}>
            <Button
              label={t`Send report`}
              onPress={() => void submit()}
              loading={sending}
              accessibilityHint={t`Sends this reply to the people who review reports`}
              testID="report-send"
            />
            <Button variant="secondary" label={t`Cancel`} onPress={close} haptic={null} testID="report-cancel" />
          </View>
        </>
      )}
      {sent ? <Button label={t`Done`} onPress={close} testID="report-done" /> : null}
    </SettingsDialog>
  );
}

function ReportThanks() {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  return (
    <Animated.View entering={FadeIn.duration(ms(reduced ? duration.crossfade : duration.fast))} style={styles.thanks}>
      <View style={[styles.check, { backgroundColor: colors.status.successSubtle }]}>
        <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={20} weight="semibold" tintColor={colors.status.successText} />
      </View>
      <Text variant="title.3" accessibilityRole="header" accessibilityLiveRegion="polite">
        {REPORT_THANKS()}
      </Text>
      <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
        {lastWordsTogether(t`Thank you for helping keep Sylo safe.`)}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  head: { gap: 8 },
  reasons: { gap: 8 },
  reason: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 52,
    borderRadius: radius.row,
    borderCurve: "continuous",
  },
  words: { flex: 1, minWidth: 0, gap: 1 },
  note: { minHeight: 72 },
  actions: { gap: 10 },
  thanks: { gap: 8, paddingVertical: 8 },
  check: { width: 40, height: 40, borderRadius: radius.full, alignItems: "center", justifyContent: "center", marginBottom: 4 },
});
