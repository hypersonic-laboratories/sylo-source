/**
 * Remove a custom connector (the page's last row). It asks first: your Sylo disconnects every account of the server and forgets its tools, and only
 * adding it again brings it back. A sheet on the phone, a dialog on a wide window; Not now is the same size and the safer answer.
 *
 *   Remove QUOLL?
 *   Your Sylo disconnects every account of this server and forgets its tools. To use it again, you add it again.
 *   [ Remove connector ]
 *   [ Not now ]
 */

import { t } from "@lingui/core/macro";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { haptic } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, lastWordsTogether, Text, useSheetClose } from "@/ui";
import { SettingsDialog } from "../shell/dialog";
import { removeWords } from "./custom-connectors";
import { useCustomSource, useCustomState, useDevCustom } from "./use-custom";

const CONNECTORS = "/settings/connectors" as const;

export function CustomRemoveSheet() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ server?: string; custom?: string }>();
  useDevCustom(typeof params.custom === "string" ? params.custom : undefined);
  const source = useCustomSource();
  const state = useCustomState(source);
  const { leaving, close } = useSheetClose(CONNECTORS);
  const answered = useRef(false);
  const server = state.servers.find((s) => s.server === params.server);
  const nothing = server === undefined;
  // nothing to ask about (a link straight here, or it went meanwhile): back to the list
  useEffect(() => {
    if (nothing && !answered.current) close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nothing]);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const timer = setTimeout(() => (document.querySelector('[data-testid="custom-remove-keep"]') as HTMLElement | null)?.focus(), 60);
    return () => clearTimeout(timer);
  }, []);
  if (server === undefined) return null;
  const words = removeWords(server);
  const keep = () => {
    if (answered.current) return;
    answered.current = true;
    close();
  };
  const remove = () => {
    if (answered.current) return;
    answered.current = true;
    haptic("warning");
    void source.remove(server.server);
    close();
  };
  return (
    <SettingsDialog label={words.title} leaving={leaving} onDismiss={keep}>
      <View style={styles.head}>
        <Text variant="title.1" accessibilityRole="header">
          {words.title}
        </Text>
        <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
          {lastWordsTogether(words.body)}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button
          label={words.confirm}
          variant="danger"
          onPress={remove}
          accessibilityHint={t`Removes every account of this server. It can’t be undone.`}
          testID="custom-remove-confirm"
        />
        <DeclineButton label={t`Not now`} onPress={keep} accessibilityHint={t`The connector stays`} testID="custom-remove-keep" />
      </View>
    </SettingsDialog>
  );
}

const styles = StyleSheet.create({
  head: { gap: 10 },
  actions: { gap: 10, marginTop: 4 },
});
