/**
 * Sharing with AI services (Settings › Legal info, the iPhone app's): the same list of what is sent and to whom as the consent screen, when the
 * account allowed it, and the way to withdraw (App Store 5.1.1(ii)). Withdrawing deletes the account's yes at the backend and signs the person out,
 * as without a yes nothing may be sent; the consent screen asks again at the next sign-in.
 *
 *   You allowed this on 9 December 2026.
 *   What is sent        • The messages you write to your Sylo …
 *   Sent to: OpenRouter and its model hosts, …
 *   Who receives it     (a card per company)
 *   [ Withdraw and sign out ]
 */
import { t } from "@lingui/core/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { MOCK } from "@/api/config";
import { useTheme } from "@/design";
import { AI_CONSENT_VERSION, type AiConsentRecord, consentAccount } from "@/features/onboarding/ai-consent";
import { withdrawAndSignOut } from "@/features/onboarding/consent-answers";
import { CONSENT } from "@/features/onboarding/consent-words";
import { Recipients } from "@/features/privacy/Recipients";
import { i18n } from "@/i18n";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { deviceAiConsent } from "@/state/ai-consent";
import { useAiConsented } from "@/state/onboarding";
import { Text } from "@/ui";
import { LEDE } from "./page-air";
import { Group, GroupTitle, Row, SettingsPage } from "./parts";

export const AI_CONSENT_WORDS = {
  get title() {
    return t`Sharing with AI services`;
  },
  get row() {
    return t`What is sent, and to whom`;
  },
  allowed: (date: string) => t`You allowed this on ${date}.`,
  get notAllowed() {
    return t`You haven’t allowed this on this account.`;
  },
  get withdraw() {
    return t`Withdraw and sign out`;
  },
  get withdrawHint() {
    return t`Deletes your yes and signs you out`;
  },
  get withdrawNote() {
    return t`Withdrawing deletes your yes and signs you out, so nothing more is sent. You’ll be asked again the next time you sign in.`;
  },
  get withdrawFailed() {
    return t`Your withdrawal didn’t reach Sylo, so nothing changed. Check your connection and try again.`;
  },
};

/** The signed-in account's yes as this device holds it; the sample-data build, which has no account, shows one made today. */
function useRecord(): AiConsentRecord | null {
  useAiConsented();
  const account = consentAccount(useSession((s) => s.credential));
  if (MOCK) return { version: AI_CONSENT_VERSION, at: Date.now() };
  return account === undefined ? null : deviceAiConsent.accepted(account);
}

export function AiConsentScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const record = useRecord();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const withdraw = () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const stayed = () => {
      setBusy(false);
      setFailed(true);
    };
    void withdrawAndSignOut().then((gone) => (gone ? undefined : stayed()), stayed);
  };
  return (
    <SettingsPage title={AI_CONSENT_WORDS.title}>
      <Text variant="body" color="secondary" style={styles.lede} testID="ai-consent-status">
        {record === null ? AI_CONSENT_WORDS.notAllowed : AI_CONSENT_WORDS.allowed(i18n.date(new Date(record.at), { dateStyle: "long" }))}
      </Text>
      <GroupTitle>{CONSENT.sentTitle}</GroupTitle>
      <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
        {CONSENT.sent.map((line) => (
          <View key={line} style={styles.bullet}>
            <Text variant="subheadline" color="secondary">
              {"•"}
            </Text>
            <Text variant="subheadline" style={styles.bulletText}>
              {line}
            </Text>
          </View>
        ))}
      </View>
      <Text variant="footnote" color="secondary" style={styles.sentTo}>
        {CONSENT.sentTo}
      </Text>
      <GroupTitle>{CONSENT.recipientsTitle}</GroupTitle>
      <Recipients only="written" ground="grouped" accounts />
      <Group note={failed ? AI_CONSENT_WORDS.withdrawFailed : AI_CONSENT_WORDS.withdrawNote}>
        <Row title={AI_CONSENT_WORDS.withdraw} tone="danger" onPress={withdraw} busy={busy} disabled={busy} accessibilityHint={AI_CONSENT_WORDS.withdrawHint} />
      </Group>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  lede: LEDE,
  card: { borderRadius: 16, borderCurve: "continuous", padding: 16, gap: 8 },
  bullet: { flexDirection: "row", gap: 8 },
  bulletText: { flex: 1 },
  sentTo: { marginTop: 8, paddingHorizontal: 4 },
});
