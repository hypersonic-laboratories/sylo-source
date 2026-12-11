/**
 * Connect a messaging channel, as this preview can stand in for it (the connect sheet's pattern): a
 * form sheet on the phone, a dialog on the web, over Messaging channels.
 *
 *   [W]
 *   Connect WhatsApp
 *   Message Sylo this code from WhatsApp, and that chat is yours: Sylo answers there.
 *   ⓘ Prototype: there's no number to message yet. “I sent it” connects a sample chat.
 *   ┌ Sylo's number   +1 (555) 010‑0174   Copy ┐
 *   │ The code         4821                Copy │
 *   └──────────────────────────────────────────┘
 *   [ I sent it ]
 *   [ Cancel    ]
 *
 * - Consent surface: no mascot, nothing that persuades; the two answers are the same
 *   size. Swiping the sheet away, Escape or the backdrop is Cancel.
 * - Copy puts the number or the code on the clipboard and says "Copied" in its place for a moment.
 *
 * Dev: /settings/channel?id=whatsapp · &autoplay=sent|cancel answers after a beat.
 */

import { t } from "@lingui/core/macro";
import { useLocalSearchParams } from "expo-router";
import { Fragment, useEffect, useLayoutEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { copiedWord, copyLabel, copyRoom } from "@/core/platform/copy-feedback";
import { useCopy } from "@/core/platform/use-copy";
import { haptic, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { Button, DeclineButton, lastWordsTogether, PressableScale, SwapWords, Text, useSheetClose } from "@/ui";
import { CHANNEL, type ChannelId, LINK_CODE, SYLO_NUMBER, useChannels } from "./messaging";
import { LetterPlate } from "./Plate";
import { ProtoNote } from "./ProtoNote";
import { SettingsDialog } from "./shell/dialog";

const IDS: readonly ChannelId[] = ["messages", "whatsapp", "telegram"];

export function ChannelSheet() {
  useLanguageUpdates();
  const { colors: c } = useTheme();
  const name = useAgentName();
  const params = useLocalSearchParams<{ id?: string; autoplay?: string }>();
  const pending = useChannels((s) => s.pending);
  const id: ChannelId = pending?.channel ?? IDS.find((x) => x === params.id) ?? "whatsapp";
  const ch = CHANNEL[id];
  const answered = useRef(false);
  // an answer: the sheet fades (150 ms, every platform), then its route goes
  const { leaving, close } = useSheetClose();

  // opened straight from a link (a dev launch, the address bar), the sheet stands in for a Connect tap
  useLayoutEffect(() => {
    if (!useChannels.getState().pending) useChannels.getState().begin(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sent = () => {
    if (answered.current) return;
    answered.current = true;
    useChannels.getState().sent();
    close();
  };
  const cancel = () => {
    if (answered.current) return;
    answered.current = true;
    useChannels.getState().cancel();
    close();
  };

  // swiping the sheet away is an answer too: nothing is connected
  useEffect(
    () => () => {
      if (!answered.current) useChannels.getState().cancel();
    },
    [],
  );

  useEffect(() => {
    if (!__DEV__ || !params.autoplay) return;
    const t = setTimeout(() => {
      if (params.autoplay === "sent") {
        haptic("commit");
        sent();
      } else if (params.autoplay === "cancel") cancel();
    }, 2200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chName = ch.name;
  const sentenceName = sentenceCase(name);
  const lede =
    ch.id === "messages"
      ? t`Text ${name} this code from ${chName}, and that chat is linked to your pod. ${sentenceName} answers you there.`
      : t`Message ${name} this code from ${chName}, and that chat is linked to your pod. ${sentenceName} answers you there.`;
  return (
    <SettingsDialog label={t`Connect ${chName}`} leaving={leaving} onDismiss={cancel}>
      <View style={styles.head}>
        <LetterPlate letter={ch.letter} ink={ch.ink} />
        <Text variant="title.1" accessibilityRole="header" style={styles.title}>
          {t`Connect ${chName}`}
        </Text>
        <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
          {lastWordsTogether(lede)}
        </Text>
      </View>

      <ProtoNote lead={t`Prototype: there’s no number to message yet.`} rest={t`“I sent it” connects a sample chat.`} />

      <View style={[styles.codes, { backgroundColor: c.bg.surface, borderColor: c.border.subtle }]}>
        {[
          { label: t`${sentenceName}’s number`, value: SYLO_NUMBER },
          { label: t`The code`, value: LINK_CODE },
        ].map((x, i) => (
          <Fragment key={x.label}>
            {i > 0 ? <View style={[styles.hairline, { backgroundColor: c.separator }]} /> : null}
            <CopyRow label={x.label} value={x.value} />
          </Fragment>
        ))}
      </View>

      <View style={styles.actions}>
        <Button label={t`I sent it`} onPress={sent} haptic="commit" accessibilityHint={t`${sentenceName} looks for the code, then connects ${chName}`} />
        {/* the decline is smaller and lighter than the act, and no haptic: closing the sheet changes nothing */}
        <DeclineButton label={t`Cancel`} onPress={cancel} accessibilityHint={t`Nothing is connected`} />
      </View>
    </SettingsDialog>
  );
}

/** A value to send, and Copy (it says "Copied" in its own place for a moment). */
function CopyRow({ label, value }: { label: string; value: string }) {
  useLanguageUpdates();
  const { colors: c } = useTheme();
  // useCopy says what happened to a screen reader ("Copied", or "Tap to copy" over a refusal)
  const { phase, copy: write } = useCopy();
  const lowerLabel = label.toLowerCase();
  const idle = t`Copy`;
  return (
    <View style={styles.copyRow}>
      <View style={styles.flex} accessible accessibilityLabel={t`${label}, ${value}`}>
        <Text variant="footnote" color="secondary">
          {label}
        </Text>
        <Text variant="headline" style={styles.tabular} selectable>
          {value}
        </Text>
      </View>
      <PressableScale
        onPress={() => void write(value)}
        haptic="commit"
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={t`Copy ${lowerLabel}`}
        style={styles.copy}
      >
        {/* every word keeps the slot's width (Tap to copy, rare, the widest), so the row never shifts when it changes; Copied is quieter, done */}
        <SwapWords
          words={copyLabel(phase, idle)}
          room={copyRoom(idle)}
          align="end"
          render={(words) => (
            <Text variant="subheadline.strong" style={{ color: words === copiedWord() ? c.text.secondary : c.accent.text }}>
              {words}
            </Text>
          )}
        />
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { gap: 8 },
  title: { marginTop: 8 },
  flex: { flex: 1, minWidth: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  codes: { borderRadius: radius.row, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  hairline: { height: StyleSheet.hairlineWidth, marginStart: 14 },
  copyRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingStart: 14, paddingEnd: 6, paddingVertical: 10 },
  copy: { minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: "center", justifyContent: "center" },
  actions: { gap: 10, marginTop: 4 },
});
