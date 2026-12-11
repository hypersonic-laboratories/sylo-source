/**
 * Disconnect an account (from its row in Settings → Connectors). It asks first, because a disconnect is final: your Sylo deletes the
 * access it kept and asks the provider to take its permission back, and only connecting again brings the account back. So there is no
 * Undo to offer, and nothing is removed until the person says so here. A sheet that fits its words on the phone, a dialog on the web.
 *
 *   Disconnect Gmail?
 *   you@example.com
 *   Sylo stops using this account. It asks Google to take back the permission you gave, and deletes the access it kept.
 *   This can’t be undone: to use the account again, you connect it again.
 *   [ Disconnect ]
 *   [ Not now    ]      the same size and weight; Escape, the backdrop, a swipe: Not now
 *
 * - The words say only what this build knows (features/onboarding/connect/view `disconnectWords`): the provider is said to be asked
 *   only where it takes its permission back, and an account that already lapsed is only said to leave the list.
 * - After Disconnect the sheet closes and the account's row says "Disconnecting…" until your Sylo answers. If it refused, the row says
 *   it couldn't and the account stays; if no answer came, the row says only that it wasn't confirmed, because the removal may still land.
 * - Which account it is about comes from the row's press, in memory (use-connectors `disconnectIntent`), never from the address: a link
 *   straight here has nothing to ask and goes back.
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { disconnectIntent, useConnectorsSource, useConnectorsState } from "@/features/onboarding/connect/use-connectors";
import { disconnectWords, sharesGrant } from "@/features/onboarding/connect/view";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, DeclineButton, lastWordsTogether, Text, useSheetClose } from "@/ui";
import { leaveSheet } from "@/ui/leave-sheet";
import { SettingsDialog } from "./shell/dialog";

const CONNECTORS = "/settings/connectors" as Href;

export function DisconnectScreen() {
  useLanguageUpdates();
  const name = useAgentName();
  const source = useConnectorsSource();
  const state = useConnectorsState(source);
  const [id] = useState(() => disconnectIntent.get());
  const account = state.accounts.find((a) => a.id === id);
  const words = account
    ? disconnectWords(
        account,
        state.providers.find((p) => p.id === account.provider),
        name,
        sharesGrant(account, state.accounts, state.providers),
      )
    : undefined;
  // an answer: the sheet fades (150 ms, every platform), then its route goes (back, or to the list when a link brought it up alone)
  const { leaving, close } = useSheetClose(CONNECTORS);
  const answered = useRef(false);

  const keep = () => {
    if (answered.current) return;
    answered.current = true;
    close();
  };
  const disconnect = () => {
    if (answered.current || !account) return;
    answered.current = true;
    source.disconnect(account.id);
    close();
  };

  // what the row asked about is this question's alone
  useEffect(() => () => disconnectIntent.clear(), []);
  // nothing to ask about (a link straight here, or the account went meanwhile): back to the list
  const nothing = !account;
  useEffect(() => {
    // (nothing is drawn, so nothing fades)
    if (nothing && !answered.current) leaveSheet(router, CONNECTORS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nothing]);
  // the safer answer has focus first on the web (a confirm focuses the least drastic action)
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const t = setTimeout(() => (document.querySelector('[data-testid="disconnect-keep"]') as HTMLElement | null)?.focus(), 60);
    return () => clearTimeout(t);
  }, []);

  if (!words) return null;
  return (
    <SettingsDialog label={words.title} leaving={leaving} onDismiss={keep}>
      <View style={styles.head}>
        <Text variant="title.1" accessibilityRole="header">
          {words.title}
        </Text>
        {/* the account in full: which one this is must never be a guess */}
        <Text variant="headline" wholeWords style={styles.tabular}>
          {words.address}
        </Text>
        <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
          {lastWordsTogether(words.body)}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button label={words.confirm} onPress={disconnect} accessibilityHint={t`Removes this account. It can’t be undone.`} testID="disconnect-confirm" />
        {/* the decline is smaller and lighter than the act, and no haptic: keeping things as they are changes nothing */}
        <DeclineButton label={words.keep} onPress={keep} accessibilityHint={t`The account stays connected`} testID="disconnect-keep" />
      </View>
    </SettingsDialog>
  );
}

const styles = StyleSheet.create({
  head: { gap: 8 },
  tabular: { fontVariant: ["tabular-nums"] },
  actions: { gap: 10, marginTop: 4 },
});
