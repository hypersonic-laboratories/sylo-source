/**
 * A connector's detail (Settings → Connectors → View): the accounts connected to it, what each allows, and a way to connect another.
 *
 *   Gmail
 *   [logo]  Gmail and Google Workspace
 *           2 accounts connected
 *   Accounts
 *   ┌ ✓ you@example.com                 Permissions  Disconnect ┐   each account: its address, what it allows
 *   │   Read and draft                                          │   (Read only, Read and draft, Read, draft and send: the classes on)
 *   │ ✓ home@example.com                Permissions  Disconnect │
 *   │   Read only                                               │
 *   └───────────────────────────────────────────────────────────┘
 *   [ Connect another account ]                                      "Connect Gmail" while there is none
 *
 * - The words come from ./view (`connectorDetail`) over the same source as the list; nothing here knows where the accounts are kept.
 * - The connector is named by the route's `provider` param, so a reload of the page stays on it.
 * - Disconnect asks first (/settings/disconnect); Permissions opens the connector's classes, each on or off (/settings/connector-permissions);
 *   a lapsed account offers Connect again; the command connects another account (the sheet asks what your Sylo may do, then opens the sign-in).
 * - A phase under way, or how a connection ended, is said under the command.
 *
 * Dev (the sample-data build): /settings/connector?provider=gmail&state=one|two|many|lapsed|composio|twins|… (the list's states).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useLayoutEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, LayoutAnimationConfig } from "react-native-reanimated";
import { duration, ms, radius, useTheme } from "@/design";
import { AccountRow, ProviderPlate } from "@/features/onboarding/connect/ProviderRow";
import {
  connectIntent,
  disconnectIntent,
  permissionsIntent,
  setDevConnectors,
  useConnectorsSource,
  useConnectorsState,
} from "@/features/onboarding/connect/use-connectors";
import { connectorDetail } from "@/features/onboarding/connect/view";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";
import { ObsidianPage } from "./ObsidianVaults";
import { BLOCK_AIR } from "./page-air";
import { SettingsPage } from "./parts";

export function ConnectorDetailScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ provider?: string; state?: string }>();
  // dev: the state is in place before the first paint (a layout effect: never a store write during a render); opened from the list, there is none to set
  useLayoutEffect(() => {
    if (__DEV__ && params.state !== undefined) setDevConnectors(params.state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const provider = typeof params.provider === "string" ? params.provider : "";
  const { colors } = useTheme();
  const source = useConnectorsSource();
  const state = useConnectorsState(source);
  const detail = connectorDetail(state, provider);
  const detailName = detail.name;
  const fade = { entering: FadeIn.duration(ms(duration.quick)), exiting: FadeOut.duration(ms(duration.quick)) };

  const connect = (again?: string) => {
    connectIntent.set({ provider, again });
    router.push("/settings/connect-sheet" as Href);
  };
  const askToDisconnect = (account: string) => {
    disconnectIntent.set(account);
    router.push("/settings/disconnect" as Href);
  };
  const openPermissions = (account: string) => {
    permissionsIntent.set(provider, { account });
    router.push("/settings/connector-permissions" as Href);
  };

  if (provider === "obsidian") {
    return (
      <SettingsPage title="Obsidian">
        <View style={styles.head}>
          <ProviderPlate provider="obsidian" name="Obsidian" size={56} />
          <View style={styles.headText}>
            <Text variant="body" color="secondary">
              <Trans>Your notes, from a vault on a Mac</Trans>
            </Text>
          </View>
        </View>
        <View style={styles.group}>
          <ObsidianPage />
        </View>
      </SettingsPage>
    );
  }

  return (
    <SettingsPage title={detail.name}>
      {detail.unknown && state.status === "ready" ? (
        <View style={[styles.group, styles.card, styles.empty, { backgroundColor: colors.bg.surface }]}>
          <Text variant="body" color="secondary">
            <Trans>This connector isn’t here.</Trans>
          </Text>
        </View>
      ) : (
        <>
          <View style={styles.head}>
            <ProviderPlate provider={provider} name={detail.name} size={56} />
            <View style={styles.headText}>
              {detail.covers ? (
                <Text variant="body" color="secondary">
                  {detail.covers}
                </Text>
              ) : null}
              {detail.status ? (
                <Text variant="subheadline.strong" accessibilityLiveRegion="polite">
                  {detail.status}
                </Text>
              ) : null}
            </View>
          </View>
          {detail.accounts.length > 0 ? (
            <View style={styles.group}>
              <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.groupTitle}>
                <Trans>Accounts</Trans>
              </Text>
              <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
                <LayoutAnimationConfig skipEntering>
                  {detail.accounts.map((row, i) => (
                    <Animated.View key={row.key} {...fade}>
                      {i > 0 ? <View style={[styles.hairline, { backgroundColor: colors.separator }]} /> : null}
                      <AccountRow
                        bare
                        row={row}
                        onDisconnect={() => askToDisconnect(row.id)}
                        onReconnect={() => connect(row.id)}
                        {...(source.setPermissions === undefined ? {} : { onPermissions: () => openPermissions(row.id) })}
                      />
                    </Animated.View>
                  ))}
                </LayoutAnimationConfig>
              </View>
            </View>
          ) : null}
          {detail.add ? (
            <View style={styles.add}>
              <Button
                variant={detail.accounts.length > 0 || detail.add.cancel ? "secondary" : "ink"}
                label={detail.add.cancel ? t`Cancel` : detail.add.label}
                accessibilityLabel={detail.add.cancel ? t`Cancel connecting ${detailName}` : detail.add.name}
                loading={detail.add.state === "busy" && !detail.add.cancel}
                disabled={detail.add.state === "waiting"}
                onPress={() => (detail.add?.cancel ? source.cancel() : connect())}
              />
              {detail.add.again ? (
                <Button
                  variant="ink"
                  label={t`Connect again`}
                  accessibilityLabel={t`Connect ${detailName} again`}
                  onPress={() => {
                    // the wait ends first (and the edge is told), then the sheet asks again
                    source.cancel();
                    connect();
                  }}
                />
              ) : null}
              {detail.add.note ? (
                <Animated.View key={detail.add.noteKey} {...fade}>
                  <Text variant="footnote" color={detail.add.tone} style={styles.note} accessibilityLiveRegion="polite">
                    {detail.add.note}
                  </Text>
                </Animated.View>
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 16, marginHorizontal: 16, marginTop: BLOCK_AIR },
  headText: { flex: 1, minWidth: 0, gap: 2 },
  group: { marginTop: 24 },
  groupTitle: { marginHorizontal: 16, marginBottom: 6 },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  hairline: { height: StyleSheet.hairlineWidth, marginStart: 16 },
  empty: { padding: 16 },
  add: { marginTop: 24, gap: 8 },
  note: { marginHorizontal: 16, textAlign: "center" },
});
