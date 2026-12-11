/**
 * LiveCallCard: a phone call your Sylo makes for you, as one card in the chat that changes with the call (features/call/model.ts says
 * every word of it). Everything about the call is here, from the moment it is proposed to how it went.
 *
 *   ╭────────────────────────────────────────╮
 *   │ (clay) On the phone with BlueWave …    │  the desk phone's clay picture (./art)
 *   │        ● Live · 1:24                   │  one status line, its dot in the call's light: live, needs you, done, a problem;
 *   │                                        │  "Placed under Transcendence" under it when the envelope placed it
 *   │ ┃ Dana: Let me look…                   │  the latest line while it is up
 *   │ ( Listen )  ( Tell Sylo )  (  End  )   │  even, one row
 *   ╰────────────────────────────────────────╯
 *
 *   asking     the call as it is ("Live · 2:10", the amber glyph): "Sylo needs you", the question and its replies are drawn once, at the
 *              foot of the chat (CallAskBlock), which a tap on the card scrolls to
 *   ended      how it went, the length and Sparks, the summary, the facts, each ask and its answer; "Play the recording" when it was
 *              recorded and "Read the transcript" once it has lines, each opening the call's detail (features/calls), where it plays
 *              (as a waveform) and can be deleted
 *   refused    why, in plain words, and the call handed to you: Call (your phone's call prompt) or Copy, with what to say
 *
 * - The card's own head opens the call's screen while it is up, and its detail once it ended.
 * - The needs-you light laps it only while it waits on its approval; while it asks, the light is on the ask block.
 * - Over a picture or the Sylo sky the card is glass (../ground), and its wells and quiet buttons take the glass's faint ink.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Image } from "expo-image";
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { tapToCopyWord } from "@/core/platform/copy-feedback";
import { concentric, space, useTheme } from "@/design";
import { type CallCard, type CallTone, callCard, playLabel, playLength } from "@/features/call/model";
import { useCall } from "@/features/call/store";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { HIT_TARGET } from "@/ui/hit-area";
import { useOwnsLight } from "../../light";
import { CardShell } from "../CardShell";
import { useCardGround } from "../ground";
import { Detail, unbroken } from "../parts";
import { PHONE_ART } from "./art";
import { scrollToAsk } from "./ask-scroll";
import { copyText, openLink, phoneApps, telLink } from "./handoff";

/** The current time, ticking each second while `ticking`. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

export function LiveCallCard({ callId, turnId, name }: { callId: string; turnId: string; name: string }) {
  useLanguageUpdates();
  const held = useCall((s) => s.calls[callId]);
  const listening = useCall((s) => (s.current === callId ? s.listening : "off"));
  const moving = useOwnsLight("approval", turnId);
  const state = held?.call.state;
  const ticking = state === "live" || state === "hold" || state === "voicemail" || state === "asking";
  const now = useNow(ticking);
  if (!held) return null;
  const card = callCard(held, { now, sylo: name });
  const open = (tell = false) => {
    useCall.getState().open(callId);
    router.push({ pathname: "/call", params: { id: callId, ...(tell ? { tell: "1" } : {}) } });
  };
  // an ended call is a kept one: its detail plays the recording beside the transcript (features/calls)
  const openKept = (play = false) => openSettingsPage(`calls/${callId}`, play ? { play: "1" } : undefined);
  return (
    <CardShell outcome={null} receipts={{}} beam={{ active: card.phase === "approving", moving }} shape="panel" glass accessibilityLabel={card.label}>
      <Head
        card={card}
        onOpen={
          card.phase === "asking"
            ? () => scrollToAsk(callId, () => open())
            : card.phase === "ended" && card.can.open
              ? () => openKept()
              : card.can.open
                ? () => open()
                : undefined
        }
      />
      {card.last && (card.phase === "live" || card.phase === "calling") ? <LastLine text={card.last} /> : null}
      {card.phase === "ended" ? <Outcome card={card} /> : null}
      {card.phase === "refused" ? <Handoff card={card} name={held.call.name} number={held.call.number} /> : null}
      {card.phase === "calling" || card.phase === "live" ? (
        <Row>
          {card.can.listen ? (
            <CallButton
              variant={listening === "off" ? "secondary" : "ink"}
              label={listening === "on" ? t`Listening` : listening === "connecting" ? t`Connecting…` : t`Listen`}
              onPress={() => {
                useCall.getState().open(callId);
                useCall.getState().toggleListening();
              }}
              haptic="select"
              accessibilityHint={t`Plays the call here. The other side never hears you.`}
            />
          ) : (
            <CallButton variant="secondary" label={t`Open`} onPress={() => open()} haptic="select" accessibilityHint={t`Opens the call`} />
          )}
          {card.can.tell ? (
            <CallButton variant="secondary" label={t`Tell ${name}`} onPress={() => open(true)} haptic="select" accessibilityHint={t`Only your Sylo hears it`} />
          ) : null}
          <CallButton
            variant="danger"
            label={t`End`}
            onPress={() => useCall.getState().hangUp(callId)}
            haptic="commit"
            accessibilityHint={t`Your Sylo says goodbye and hangs up`}
          />
        </Row>
      ) : null}
      {card.phase === "asking" ? (
        <Row>
          <CallButton variant="secondary" label={t`Open`} onPress={() => open()} haptic="select" accessibilityHint={t`Opens the call`} />
          <CallButton variant="danger" label={t`End`} onPress={() => useCall.getState().hangUp(callId)} haptic="commit" />
        </Row>
      ) : null}
      {card.phase === "ended" && held.call.recording ? <PlayPill seconds={held.call.seconds} onPress={() => openKept(true)} /> : null}
      {card.phase === "ended" && card.can.transcript ? (
        <PressableScale
          onPress={() => openKept()}
          pressScale="pressSmall"
          haptic="select"
          accessibilityRole="button"
          accessibilityLabel={t`Read the transcript`}
          accessibilityHint={t`Opens what was said on the call`}
          style={styles.link}
        >
          <Text variant="subheadline.strong" color="accent">
            <Trans>Read the transcript</Trans>
          </Text>
        </PressableScale>
      ) : null}
    </CardShell>
  );
}

/** The status dot's colour for the call's light: live, needs you, settled well, a problem; a quiet call (ended by you, not yet placed) has none. */
function toneDot(tone: CallTone, colors: ReturnType<typeof useTheme>["colors"]): string | null {
  switch (tone) {
    case "live":
      return colors.status.successSolid;
    case "needs":
      return colors.status.warningSolid;
    case "good":
      return colors.status.successSolid;
    case "problem":
      return colors.status.dangerSolid;
    default:
      return null;
  }
}

function Head({ card, onOpen }: { card: CallCard; onOpen?: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const dot = toneDot(card.tone, colors);
  const words = (
    <View style={styles.headRow}>
      <Image source={PHONE_ART.call} style={styles.art} contentFit="contain" accessible={false} />
      <View style={styles.headWords}>
        <Text variant="headline" accessibilityRole="header" lineBreakStrategyIOS="push-out">
          {unbroken(card.title, true)}
        </Text>
        <View style={styles.statusRow}>
          {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
          <Text variant="footnote" color={card.tone === "problem" && card.phase === "refused" ? "secondary" : "tertiary"} style={[styles.tabular, styles.flex]}>
            {unbroken(card.status, true)}
          </Text>
        </View>
        {card.placed ? (
          <Text variant="caption" style={{ color: colors.accent.text }}>
            {card.placed}
          </Text>
        ) : null}
      </View>
      {onOpen ? (
        <SymbolView name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }} size={13} tintColor={colors.text.tertiary} />
      ) : null}
    </View>
  );
  if (!onOpen) return words;
  return (
    <PressableScale
      onPress={onOpen}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={t`${{ title: card.title }}. ${{ status: card.status }}`}
      accessibilityHint={card.phase === "asking" ? t`Goes to the question` : t`Opens the call`}
      haptic="select"
    >
      {words}
    </PressableScale>
  );
}

/** Play the recording: a pill with a play mark and the length, opening the call's detail playing. The card holds no recording of its own (it is opened there, with the player). */
function PlayPill({ seconds, onPress }: { seconds: number | undefined; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { well } = useCardGround("surface");
  // the length is the call's own, not read back out of the status line's words ("Didn't connect · …" for a call with no length)
  const time = playLength(seconds);
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={playLabel(seconds)}
      accessibilityHint={t`Opens the call and plays its recording`}
      style={[styles.pill, { backgroundColor: well }]}
    >
      <View style={[styles.pillPlay, { backgroundColor: colors.accent.solid }]}>
        <SymbolView name={{ ios: "play.fill", android: "play_arrow", web: "play_arrow" }} size={14} tintColor={colors.text.inverse} />
      </View>
      <Text variant="subheadline.strong" style={styles.pillWords}>
        <Trans>Play the recording</Trans>
      </Text>
      <SymbolView name={{ ios: "waveform", android: "graphic_eq", web: "graphic_eq" }} size={18} tintColor={colors.text.tertiary} />
      {time ? (
        <Text variant="footnote" color="secondary" style={styles.tabular}>
          {time}
        </Text>
      ) : null}
    </PressableScale>
  );
}

/** The last thing said: a quote, so a recessed well in the card (never a bar down its side). */
function LastLine({ text }: { text: string }) {
  const { well } = useCardGround("surface");
  return (
    <View style={[styles.last, { backgroundColor: well }]}>
      <Text variant="subheadline" color="secondary" numberOfLines={2}>
        {text}
      </Text>
    </View>
  );
}

function Outcome({ card }: { card: CallCard }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { well } = useCardGround("surface");
  if (!card.summary && card.facts.length === 0 && card.asks.length === 0) return null;
  return (
    <View style={styles.outcome}>
      {card.summary ? <Text variant="body">{card.summary}</Text> : null}
      {card.facts.length > 0 ? (
        <View style={[styles.facts, { backgroundColor: well }]}>
          {card.facts.map((fact, i) => (
            <View key={`${i}:${fact}`} style={styles.fact}>
              <View style={[styles.bullet, { backgroundColor: colors.text.tertiary }]} />
              <Text variant="subheadline" style={styles.flex} selectable>
                {unbroken(fact)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {card.asks.map((ask) => (
        <View key={ask.question} style={styles.asked} accessible accessibilityLabel={`${ask.question} ${ask.answer}`}>
          <Text variant="footnote" color="tertiary">
            {ask.question}
          </Text>
          <Text variant="subheadline">{ask.answer}</Text>
        </View>
      ))}
    </View>
  );
}

function Handoff({ card, name, number }: { card: CallCard; name: string; number: string }) {
  useLanguageUpdates();
  const [device] = useState(phoneApps);
  const [note, setNote] = useState<string | null>(null);
  // the device refused the copy: the button then says Tap to copy, and the next tap writes again
  const [refused, setRefused] = useState(false);
  const call = async () => {
    if (!(await openLink(telLink(number)))) setNote(t`This device couldn’t open a call. Copy the number instead.`);
  };
  const copy = async () => {
    const landed = await copyText(card.number);
    setRefused(!landed);
    if (landed) setNote(t`Copied ${name}’s number`);
  };
  return (
    <View style={styles.handoff}>
      <Text variant="subheadline" color="secondary">
        {device === "desktop" ? t`You can call them from your phone: ${{ number: card.number }}.` : t`You can call them yourself: ${{ number: card.number }}.`}
      </Text>
      {card.script ? <Detail text={card.script} /> : null}
      <Row>
        {device === "phone" ? (
          <CallButton label={t`Call`} onPress={() => void call()} haptic="commit" accessibilityHint={t`Opens your phone’s call prompt for ${name}`} />
        ) : null}
        <CallButton variant="secondary" label={refused ? tapToCopyWord() : t`Copy number`} onPress={() => void copy()} haptic="select" />
      </Row>
      {note ? (
        <Text variant="footnote" color="tertiary" accessibilityLiveRegion="polite">
          {note}
        </Text>
      ) : null}
    </View>
  );
}

/** One of the card's buttons: every one the same 44 pt height, so a row of them is even; a quiet face, the ink face, or End's red. */
function CallButton({
  label,
  onPress,
  variant = "ink",
  haptic: feel,
  accessibilityHint,
}: {
  label: string;
  onPress: () => void;
  variant?: "ink" | "secondary" | "danger";
  haptic?: "select" | "commit";
  accessibilityHint?: string;
}) {
  const { colors } = useTheme();
  const { well } = useCardGround("surface");
  const face =
    variant === "danger"
      ? { backgroundColor: colors.status.dangerSubtle, ink: colors.status.dangerText }
      : variant === "ink"
        ? { backgroundColor: colors.text.primary, ink: colors.text.inverse }
        : { backgroundColor: well, ink: colors.text.primary };
  return (
    <PressableScale
      onPress={onPress}
      haptic={feel}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      style={[styles.button, { backgroundColor: face.backgroundColor }]}
    >
      <Text variant="subheadline.strong" align="center" numberOfLines={1} style={{ color: face.ink }}>
        {label}
      </Text>
    </PressableScale>
  );
}

/** Buttons on one row, each the same width. */
function Row({ children }: { children: React.ReactNode }) {
  const items = (Array.isArray(children) ? children : [children]).filter(Boolean);
  return (
    <View style={styles.row}>
      {items.map((child, i) => (
        <View key={i} style={styles.cell}>
          {child}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  headRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  headWords: { flex: 1, minWidth: 0, gap: 2 },
  art: { width: 40, height: 40 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  // concentric with the card's panel (CardShell: radius.panel, 16 in)
  last: { borderRadius: concentric("panel", space[16]), borderCurve: "continuous", paddingHorizontal: space[12], paddingVertical: space[8] },
  outcome: { gap: 10 },
  facts: { borderRadius: 16, borderCurve: "continuous", paddingHorizontal: 14, paddingVertical: 10, gap: 6 },
  fact: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  bullet: { width: 5, height: 5, borderRadius: 3, transform: [{ translateY: -2 }] },
  asked: { gap: 2 },
  handoff: { gap: 10 },
  row: { flexDirection: "row", gap: 8 },
  pill: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, padding: 8, paddingEnd: 16, borderRadius: 999 },
  pillPlay: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  pillWords: { flex: 1, minWidth: 0 },
  link: { minHeight: HIT_TARGET, justifyContent: "center", alignSelf: "flex-start" },
  button: { minHeight: HIT_TARGET, borderRadius: 999, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  cell: { flex: 1, minWidth: 0 },
});
