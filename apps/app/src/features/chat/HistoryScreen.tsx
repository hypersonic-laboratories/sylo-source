/**
 * Chat history: your conversations, newest first, and New chat. A sheet that fits its words on the
 * phone, a dialog on the web (the same shell as Log out), opened from Chat's header.
 *
 *   Chats
 *   [ New chat ]
 *   ┌ Plan a weekend in Lisbon           9:41 PM ✓ ┐
 *   │ Explain how vaccines work             Mon     │
 *   └───────────────────────────────────────────────┘
 *
 * The data is `useChatHistory` (features/chat/history.ts); this screen only draws it. Picking a row
 * or starting a new chat closes the sheet and Chat shows the result. While a reply is being written
 * neither can happen (a conversation is never left mid-answer), and the screen says so.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { duration, ms, useTheme } from "@/design";
import { Group, Row } from "@/features/settings/parts";
import { SettingsDialog } from "@/features/settings/shell/dialog";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, Text } from "@/ui";
import { type ChatSummary, useChatHistory } from "./history";
import { whenWords } from "./history-words";
import { useChat } from "./store";

export function HistoryScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const { conversations, activeId, loading, open, startNew } = useChatHistory();
  const writing = useChat((s) => !!s.activeTurnId);
  const [leaving, setLeaving] = useState(false);
  const answered = useRef(false);

  const close = (then?: () => void) => {
    if (answered.current) return;
    answered.current = true;
    const go = () => {
      then?.();
      // a link that brought the sheet up alone has nothing under it: Chat
      if (router.canGoBack()) router.back();
      else router.replace("/chat" as Href);
    };
    if (Platform.OS !== "web") return go();
    // the web: the dialog fades (150 ms), then the change
    setLeaving(true);
    setTimeout(go, ms(duration.quick));
  };

  return (
    <SettingsDialog label={t`Chats`} leaving={leaving} onDismiss={() => close()}>
      <View style={styles.head}>
        <Text variant="title.1" accessibilityRole="header">
          <Trans>Chats</Trans>
        </Text>
        <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
          {writing ? t`${name} is writing a reply. You can switch chats when it’s done.` : t`Your conversations with ${name}.`}
        </Text>
      </View>
      <Button label={t`New chat`} onPress={() => close(startNew)} disabled={writing} accessibilityHint={t`Starts an empty conversation`} testID="history-new" />
      {loading ? (
        <Text variant="subheadline" color="secondary">
          <Trans>Loading your chats…</Trans>
        </Text>
      ) : conversations.length ? (
        <Group plain>
          {conversations.map((c) => (
            <ConversationRow key={c.id} c={c} active={c.id === activeId} disabled={writing} onPress={() => close(() => open(c.id))} tint={colors.accent.text} />
          ))}
        </Group>
      ) : (
        <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
          <Trans>No conversations yet. Say hello to start one.</Trans>
        </Text>
      )}
    </SettingsDialog>
  );
}

function ConversationRow({ c, active, disabled, onPress, tint }: { c: ChatSummary; active: boolean; disabled: boolean; onPress: () => void; tint: string }) {
  useLanguageUpdates();
  return (
    <Row
      title={c.title}
      detail={whenWords(c.updatedAt)}
      disabled={disabled && !active}
      onPress={onPress}
      trailing={active ? <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={14} weight="semibold" tintColor={tint} /> : undefined}
      accessibilityHint={active ? t`The chat you are in` : t`Opens this chat`}
    />
  );
}

const styles = StyleSheet.create({
  head: { gap: 8 },
});
