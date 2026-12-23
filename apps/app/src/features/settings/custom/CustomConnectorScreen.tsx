/**
 * A custom connector's page (Settings → Connectors → Custom connectors → View): the server, where it runs, its accounts and its tools.
 *
 *   QUOLL                                   [Q]  mcp.quoll.example
 *   Where it runs   Sylo's cloud            Signs in at   accounts.quoll.example
 *   Accounts
 *   ┌ QUOLL #1                       Read only [switch]  Disconnect ┐   a switch writes the level: Read only / Can make changes
 *   └ QUOLL #2   (Connect again)                         Disconnect ┘
 *   [ Connect another account ]
 *   Tools                               first 20, then Show all
 *   publish_world  Publishes a world…                 Changes · New
 *   Added by your Sylo on 20 Nov 2026, found at quoll.example
 *   Remove connector                                                    (asks first: /settings/custom-remove)
 *
 * - Every word the server gave (title, tool names, descriptions) is plain text, cut: never markup, never a link.
 * - A server that could not be reached shows the snapshot of its tools with a line saying so. A lapsed account says "Connect again".
 *
 * Dev (the sample-data build): /settings/custom-connector?server=x-quoll&custom=one|many|lapsed|unreachable|hostile.
 */

import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { ProviderPlate } from "@/features/onboarding/connect/ProviderRow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, Switch, Text } from "@/ui";
import { BLOCK_AIR } from "../page-air";
import { Row, SettingsPage } from "../parts";
import { openSettingsPage } from "../shell/open-page";
import {
  addedWords,
  DESCRIPTION_CUT,
  dateWords,
  levelWords,
  markWords,
  namedAccounts,
  packageWords,
  plain,
  runsWords,
  showAllWords,
  shownTools,
  TITLE_CUT,
  toolClassWords,
  toolsCount,
} from "./custom-connectors";
import { useCustomSource, useCustomState, useDevCustom } from "./use-custom";

export function CustomConnectorScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ server?: string; custom?: string }>();
  useDevCustom(typeof params.custom === "string" ? params.custom : undefined);
  const { colors } = useTheme();
  const source = useCustomSource();
  const state = useCustomState(source);
  const [all, setAll] = useState(false);
  const server = state.servers.find((s) => s.server === params.server);
  if (server === undefined) {
    return (
      <SettingsPage title={t`Custom connector`}>
        <View style={[styles.group, styles.card, styles.empty, { backgroundColor: colors.bg.surface }]}>
          <Text variant="body" color="secondary">
            <Trans>This connector isn’t here.</Trans>
          </Text>
        </View>
      </SettingsPage>
    );
  }
  const title = plain(server.title, TITLE_CUT);
  const accounts = namedAccounts(server);
  const { shown, hidden } = shownTools(server.tools, all);
  return (
    <SettingsPage title={title}>
      <View style={styles.head}>
        <ProviderPlate provider={server.server} name={title} size={56} />
        <View style={styles.headText}>
          <Text variant="headline" wholeWords>
            {server.host}
          </Text>
          <Text variant="body" color="secondary">
            {toolsCount(server.tools.length)}
          </Text>
        </View>
      </View>

      <View style={styles.group}>
        <View style={[styles.card, styles.facts, { backgroundColor: colors.bg.surface }]}>
          <Fact name={t`Where it runs`} value={runsWords(server.runs)} />
          {server.authHost !== undefined ? <Fact name={t`Signs in at`} value={server.authHost} /> : null}
          {server.pkg !== undefined ? <Fact name={t`Package`} value={packageWords(server.pkg)} /> : null}
        </View>
        {server.reachable ? null : (
          <Text variant="footnote" color="warning" style={styles.note} accessibilityLiveRegion="polite">
            <Trans>Your Sylo couldn’t reach this server just now. These are the tools it knew of last time.</Trans>
          </Text>
        )}
      </View>

      <View style={styles.group}>
        <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.groupTitle}>
          <Trans>Accounts</Trans>
        </Text>
        <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
          {accounts.map((a, i) => {
            const removal = state.removals[a.id];
            const label = plain(a.label, TITLE_CUT);
            const when = dateWords(a.connectedAt, i18n.locale);
            return (
              <View key={a.id}>
                {i > 0 ? <View style={[styles.hairline, { backgroundColor: colors.separator }]} /> : null}
                <View style={styles.account}>
                  <View style={styles.accountText}>
                    <Text variant="body" wholeWords>
                      {label}
                    </Text>
                    <Text variant="footnote" color={a.lapsed || removal === "failed" ? "warning" : "secondary"}>
                      {removal === "removing"
                        ? t`Disconnecting…`
                        : removal === "failed"
                          ? t`Couldn’t disconnect. Try again.`
                          : a.lapsed
                            ? t`Connect again`
                            : t`Connected ${when}`}
                    </Text>
                  </View>
                  <View style={styles.accountEnd}>
                    {source.setLevel === undefined ? (
                      <Text variant="footnote" color="secondary">
                        {levelWords(a.level)}
                      </Text>
                    ) : (
                      <View style={styles.level}>
                        <Text variant="footnote" color="secondary">
                          {levelWords(a.level)}
                        </Text>
                        <Switch
                          value={a.level === "act"}
                          disabled={removal === "removing"}
                          onValueChange={(on) => void source.setLevel?.(a.id, on ? "act" : "read")}
                          accessibilityLabel={t`${label} can make changes`}
                        />
                      </View>
                    )}
                    <PressableScale
                      accessibilityRole="button"
                      accessibilityLabel={t`Disconnect ${label}`}
                      disabled={removal === "removing"}
                      onPress={() => void source.disconnect(a.id)}
                    >
                      <Text variant="subheadline" color="danger">
                        <Trans>Disconnect</Trans>
                      </Text>
                    </PressableScale>
                  </View>
                </View>
              </View>
            );
          })}
        </View>
        <View style={styles.add}>
          <Button variant="secondary" label={t`Connect another account`} onPress={() => openSettingsPage("custom-add", { server: server.server })} />
        </View>
      </View>

      <View style={styles.group}>
        <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.groupTitle}>
          <Trans>Tools</Trans>
        </Text>
        <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
          {shown.map((tool, i) => (
            <View key={tool.name}>
              {i > 0 ? <View style={[styles.hairline, { backgroundColor: colors.separator }]} /> : null}
              <View style={styles.tool}>
                <View style={styles.toolHead}>
                  <Text variant="subheadline.strong" wholeWords style={styles.toolName}>
                    {plain(tool.name, 64)}
                  </Text>
                  <Text variant="footnote" color={tool.mark === undefined ? "secondary" : "accent"}>
                    {tool.mark === undefined ? toolClassWords(tool.class) : `${toolClassWords(tool.class)} · ${markWords(tool.mark)}`}
                  </Text>
                </View>
                {tool.description === "" ? null : (
                  <Text variant="footnote" color="secondary" numberOfLines={2}>
                    {plain(tool.description, DESCRIPTION_CUT)}
                  </Text>
                )}
              </View>
            </View>
          ))}
        </View>
        {hidden > 0 ? (
          <View style={styles.add}>
            <Button variant="secondary" label={showAllWords(server.tools.length)} onPress={() => setAll(true)} />
          </View>
        ) : null}
      </View>

      <Text variant="footnote" color="tertiary" style={styles.note}>
        {addedWords(server.added, dateWords(server.added.at, i18n.locale))}
      </Text>

      <View style={styles.group}>
        <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
          <Row tone="danger" title={t`Remove connector`} onPress={() => openSettingsPage("custom-remove", { server: server.server })} />
        </View>
      </View>
    </SettingsPage>
  );
}

function Fact({ name, value }: { name: string; value: string }) {
  return (
    <View style={styles.fact}>
      <Text variant="footnote" color="secondary">
        {name}
      </Text>
      <Text variant="body" wholeWords>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 16, marginHorizontal: 16, marginTop: BLOCK_AIR },
  headText: { flex: 1, minWidth: 0, gap: 2 },
  group: { marginTop: 24 },
  groupTitle: { marginHorizontal: 16, marginBottom: 6 },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  facts: { padding: 16, gap: 12 },
  fact: { gap: 2 },
  empty: { padding: 16 },
  hairline: { height: StyleSheet.hairlineWidth, marginStart: 16 },
  account: { padding: 16, gap: 10 },
  accountText: { gap: 2 },
  accountEnd: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  level: { flexDirection: "row", alignItems: "center", gap: 8 },
  add: { marginTop: 12 },
  tool: { padding: 16, gap: 4 },
  toolHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
  toolName: { flex: 1, minWidth: 0 },
  note: { marginHorizontal: 16, marginTop: 8 },
});
