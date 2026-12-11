/**
 * An account's pre-approval, in its connector's permissions panel: off, with the days and the daily limit to pick and Pre-approve; or on,
 * until when, how many a day and how many sent today, with Change and Turn off. Plain rows in the settings style.
 *
 *   PRE-APPROVAL
 *   ┌ Maple sends what you ask for … (about)          ┐
 *   │ For          1 day ✓ · 3 days · 7 days           │
 *   │ Daily limit  5 · 10 · 20 ✓ · 50 · 100            │
 *   └ Pre-approve                                      ┘   asks for Face ID, a fingerprint or the passcode, then signs
 *
 * - Setting it up, and changing the limit, ask this device's presence check and sign a new pre-approval; turning it off sends at once and
 *   signs nothing. Its renewals are the app's own, silent, while the person uses it (core/connect).
 * - It needs sending turned on for the account: without it the section says so and offers nothing.
 */

import { t } from "@lingui/core/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { ConnectorPreapproval, ConnectorsSource } from "@/features/onboarding/connect/source";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { aboutWords, DAYS, DEFAULT_PER_DAY, daysWords, LIMITS, onWords, preapprovalFailure, setUpPrompt } from "./connector-preapproval";
import { ChoiceRow, ErrorLine, Group, RadioRows, Row } from "./parts";

export type PreapprovalSectionProps = {
  source: ConnectorsSource;
  account: { id: string; address: string; lapsed: boolean };
  held: ConnectorPreapproval | undefined;
  /** Sending is on for the account: a pre-approval covers only what its permissions allow. */
  canSend: boolean;
  /** The words of the class that sends, for the line that says to turn it on. */
  sendTitle: string;
  name: string;
  /** Said once a pre-approval this screen showed ended with a change of the account's permissions. */
  ended?: string;
};

export function PreapprovalSection({ source, account, held, canSend, sendTitle, name, ended }: PreapprovalSectionProps) {
  useLanguageUpdates();
  const [days, setDays] = useState<number>(DAYS[0] ?? 1);
  const [perDay, setPerDay] = useState<number>(held?.perDay ?? DEFAULT_PER_DAY);
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const set = (pick: { days: number; perDay: number }) => {
    if (source.setPreapproval === undefined || busy) return;
    setBusy(true);
    setFailed(undefined);
    void source
      .setPreapproval(account.id, pick, setUpPrompt(name, account.address, pick.days))
      .then((end) => {
        setFailed(preapprovalFailure(end));
        if (end.kind === "done") setChanging(false);
      })
      .finally(() => setBusy(false));
  };
  const dismiss = () => {
    if (source.dismissPreapproval === undefined || busy) return;
    setBusy(true);
    setFailed(undefined);
    void source
      .dismissPreapproval(account.id)
      .then((end) => setFailed(preapprovalFailure(end)))
      .finally(() => setBusy(false));
  };
  const off = account.lapsed || source.setPreapproval === undefined;
  const now = Date.now();
  const address = account.address;
  const picks = (
    <>
      {held === undefined ? (
        <RadioRows
          id={`pre-days-${account.id}`}
          label={t`For`}
          title={t`For`}
          values={DAYS.map(String)}
          value={String(days)}
          onChange={(v) => setDays(Number(v))}
        >
          {DAYS.map((d) => (
            <ChoiceRow key={d} id={`pre-days-${account.id}-${d}`} title={daysWords(d)} selected={days === d} onPress={() => setDays(d)} />
          ))}
        </RadioRows>
      ) : null}
      <RadioRows
        id={`pre-limit-${account.id}`}
        label={t`Daily limit`}
        title={t`Daily limit`}
        note={t`Past it, each one asks you again that day.`}
        values={LIMITS.map(String)}
        value={String(perDay)}
        onChange={(v) => setPerDay(Number(v))}
      >
        {LIMITS.map((n) => (
          <ChoiceRow key={n} id={`pre-limit-${account.id}-${n}`} title={t`Up to ${n} a day`} selected={perDay === n} onPress={() => setPerDay(n)} />
        ))}
      </RadioRows>
    </>
  );
  return (
    <View>
      {held !== undefined ? (
        <Group title={t`Pre-approval`} note={t`Renews while you use the app, for 30 days at most; then you set it up again.`}>
          <Row {...onWords(held, now)} />
          <Row
            title={t`Daily limit`}
            detail={`${held.perDay}`}
            action={{
              label: changing ? t`Keep limit` : t`Change limit`,
              name: t`Change the daily limit for ${address}`,
              onPress: () => setChanging(!changing),
              disabled: off,
            }}
          />
          <Row title={t`Turn off`} tone="danger" onPress={dismiss} busy={busy && !changing} disabled={busy} />
        </Group>
      ) : (
        <Group title={t`Pre-approval`}>
          <View style={styles.about}>
            <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out">
              {canSend ? aboutWords(name) : t`Turn on “${sendTitle}” above to pre-approve what ${name} sends from this account.`}
            </Text>
          </View>
        </Group>
      )}
      {(held === undefined && canSend) || changing ? (
        <>
          {picks}
          <Group>
            <Row
              title={held === undefined ? t`Pre-approve` : t`Sign the new limit of ${perDay}`}
              tone="action"
              onPress={() => set({ days: held === undefined ? days : Math.max(1, Math.round(held.period / 86_400_000)), perDay })}
              busy={busy}
              disabled={off}
            />
          </Group>
        </>
      ) : null}
      {ended !== undefined && held === undefined ? <ErrorLine text={ended} style={styles.under} /> : null}
      {failed !== undefined ? <ErrorLine text={failed} style={styles.under} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  about: { paddingHorizontal: 16, paddingVertical: 12 },
  under: { marginHorizontal: 16, marginTop: 8 },
});
