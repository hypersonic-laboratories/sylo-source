/**
 * A connector's permissions (Settings → Connectors → an account's Permissions): what your Sylo may do through each account of that
 * connector, class by class, each on or off, whatever the provider's grant would let it do. Plain switches in the settings style.
 *
 *   Gmail
 *   ANA@EXAMPLE.COM
 *   ┌ Read your mail                        [on]  ┐
 *   │ Write drafts                          [on]  │
 *   └ Send email                            [off] ┘   Each one asks you first, unless pre-approved below
 *   Turning one off takes effect now. Turning one on asks for Face ID, your fingerprint or your passcode.
 *
 * - Turning a class off is sent at once. Turning one on asks this device's presence check first, saying what it lets your Sylo do with
 *   which account; a class the connection's grant lacks is offered as connecting the account again instead.
 * - While a change is on its way its switch is busy; how a change that didn't go through ended is said under the account's switches.
 * - Which connector it is about comes from the row's press, in memory (use-connectors `permissionsIntent`); in the sample-data build a
 *   dev address can name one (`?provider=gmail&state=two`), as Connectors' own dev states do.
 * - An account's Permissions opens on that account alone; the panel of a connector as a whole (an approval card's Always approve) lists them all.
 * - Under each account's classes, its pre-approval (./PreapprovalSection); opened from an approval card's Always approve or the connect
 *   flow's end, the pre-approval comes first. A change of the classes ends one, and the section says so until it is set up again.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { connectorFor } from "@sylo/connectors/providers";
import type { PermissionLevel } from "@sylo/protocol/connectors/record";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useLayoutEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { MOCK } from "@/api/config";
import { connectIntent, permissionsIntent, setDevConnectors, useConnectorsSource, useConnectorsState } from "@/features/onboarding/connect/use-connectors";
import { useLanguageUpdates } from "@/i18n/Provider";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { lastWordsTogether, Text } from "@/ui";
import {
  type AccountPanel,
  askWords,
  type ClassRow,
  failureWords,
  lacksGrant,
  panelOf,
  type StandingFailure,
  standingFailure,
  toggled,
} from "./connector-permissions";
import { ENDED_BY_PERMISSIONS } from "./connector-preapproval";
import { PreapprovalSection } from "./PreapprovalSection";
import { ErrorLine, Group, SettingsPage, TextAction, ToggleRow } from "./parts";

const note = () => t`Turning one off takes effect now. Turning one on asks for Face ID, your fingerprint or your passcode.`;

export function ConnectorPermissionsScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ state?: string; provider?: string; focus?: string }>();
  // dev: the state is in place before the first paint (a layout effect: never a store write during a render); opened from a detail, there is none to
  // set, and an unset one would put the sample accounts back over the dev state the page was opened in
  useLayoutEffect(() => {
    if (__DEV__ && params.state !== undefined) setDevConnectors(params.state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [provider] = useState(() => permissionsIntent.get() ?? (MOCK ? params.provider : undefined));
  const [only] = useState(() => permissionsIntent.account());
  const [preFirst] = useState(() => permissionsIntent.focus() === "preapproval" || (MOCK && params.focus === "preapproval"));
  // accounts whose pre-approval a change of their classes ended here: said until it is set up again
  const [ended, setEnded] = useState<ReadonlySet<string>>(new Set());
  const source = useConnectorsSource();
  const state = useConnectorsState(source);
  const name = useAgentName();
  const accounts = provider === undefined ? [] : panelOf(provider, state.accounts, only);
  const title = (provider === undefined ? undefined : connectorFor(provider)?.name) ?? t`Permissions`;

  return (
    <SettingsPage title={title}>
      {accounts.length === 0 ? (
        <Group>
          <View style={styles.empty}>
            <Text variant="body" color="secondary">
              <Trans>No account of this connector is connected.</Trans>
            </Text>
          </View>
        </Group>
      ) : (
        accounts.map((account) => {
          const held = state.preapprovals?.[account.id];
          const send = account.rows.find((row) => row.cls === "act");
          const classes = (
            <AccountClasses
              account={account}
              name={name}
              appName={title}
              onChanged={() => {
                if (held !== undefined) setEnded(new Set([...ended, account.id]));
              }}
              onConnectAgain={() => {
                if (provider === undefined) return;
                // the same account connected again keeps its id and these permissions, at the level the sheet asks for
                connectIntent.set({ provider, again: account.id });
                router.push("/settings/connect-sheet" as Href);
              }}
            />
          );
          const pre = send ? (
            <PreapprovalSection
              source={source}
              account={account}
              held={held}
              canSend={send.on}
              sendTitle={send.title}
              name={sentenceCase(name)}
              {...(ended.has(account.id) ? { ended: ENDED_BY_PERMISSIONS() } : {})}
            />
          ) : null;
          return (
            <View key={account.id}>
              {preFirst ? pre : classes}
              {preFirst ? classes : pre}
            </View>
          );
        })
      )}
      {accounts.length > 0 ? (
        <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.footnote}>
          {lastWordsTogether(note())}
        </Text>
      ) : null}
    </SettingsPage>
  );
}

function withLevel(said: { text: string; again: boolean } | undefined, account: AccountPanel): StandingFailure | undefined {
  return said === undefined ? undefined : { ...said, level: account.level };
}

/** One account's classes: a switch each, and how the last change that didn't go through ended. */
function AccountClasses({
  account,
  name,
  appName,
  onConnectAgain,
  onChanged,
}: {
  account: AccountPanel;
  name: string;
  appName: string;
  onConnectAgain: () => void;
  onChanged: () => void;
}) {
  useLanguageUpdates();
  const source = useConnectorsSource();
  const [busy, setBusy] = useState<PermissionLevel | undefined>(undefined);
  const [failed, setFailed] = useState<StandingFailure | undefined>(undefined);
  const change = (row: ClassRow, on: boolean) => {
    if (source.setPermissions === undefined || busy !== undefined) return;
    if (on && lacksGrant(account, row.cls)) {
      setFailed(withLevel(failureWords({ kind: "failed", code: "grant_lacks" }, appName), account));
      return;
    }
    setBusy(row.cls);
    setFailed(undefined);
    const words = {
      prompt: askWords(sentenceCase(name), row, account.address),
      label: (cls: PermissionLevel) => account.rows.find((r) => r.cls === cls)?.title ?? cls,
    };
    void source
      .setPermissions(account.id, toggled(account.rows, row.cls, on), words)
      .then((end) => {
        const said = failureWords(end, appName);
        setFailed(withLevel(said, account));
        // any change of the classes ends the account's pre-approval (connectors spec, rule 92)
        if (end.kind === "changed") onChanged();
      })
      .finally(() => setBusy(undefined));
  };
  const standing = standingFailure(failed, account);
  const address = account.address;
  const again = (
    <View style={styles.again}>
      <TextAction label={t`Connect again`} name={t`Connect ${address} again`} onPress={onConnectAgain} />
    </View>
  );
  return (
    <>
      <Group title={account.address}>
        {account.rows.map((row) => (
          <ToggleRow
            key={row.cls}
            title={row.title}
            line={busy === row.cls ? t`Changing…` : row.line}
            value={row.on}
            onChange={(on) => change(row, on)}
            disabled={account.lapsed || source.setPermissions === undefined}
            busy={busy === row.cls}
          />
        ))}
      </Group>
      {account.lapsed ? (
        <View style={styles.under}>
          <ErrorLine text={t`This account needs connecting again before anything here can change.`} />
          {again}
        </View>
      ) : null}
      {standing && !account.lapsed ? (
        <View style={styles.under}>
          <ErrorLine text={standing.text} />
          {standing.again ? again : null}
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  empty: { paddingHorizontal: 16, paddingVertical: 14 },
  under: { marginHorizontal: 16, marginTop: 8 },
  again: { alignSelf: "flex-start", marginStart: -8 },
  footnote: { marginHorizontal: 16, marginTop: 16 },
});
