/**
 * Legal info (the founder's tab): what the replies are, the site's privacy policy and terms, and
 * About Sylo (the version, the credits and notices that ship inside the app).
 *
 *   Sylo's replies are made by AI, and some can be wrong. Check what matters before you rely on it.
 *   ┌ Privacy Policy   ↗ ┐   the app's own pages (sylo.im/app/privacy, /app/terms; links.ts), in the browser
 *   │ Terms            ↗ │
 *   └────────────────────┘
 *   Who receives what      (a card per company, with Computer use on a Mac where this Mac has it)
 *   ┌ About Sylo · Credits and notices   1.0.0 › ┐
 *   © 2026 Hypersonic Laboratories
 */

import { t } from "@lingui/core/macro";
import type { Href } from "expo-router";
import { StyleSheet } from "react-native";
import { AI_CONSENT_ASKED } from "@/features/onboarding/ai-consent";
import { useMacLine, usePcLine } from "@/features/privacy/macLine";
import { Recipients } from "@/features/privacy/Recipients";
import { useLanguageUpdates } from "@/i18n/Provider";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { lastWordsTogether, Text } from "@/ui";
import { AI_CONSENT_WORDS } from "./AiConsentScreen";
import { ABOUT, AI_DATA, PRIVACY, TERMS } from "./glyphs";
import { openSite, SITE } from "./links";
import { LEDE } from "./page-air";
import { Group, GroupTitle, Row, SettingsPage } from "./parts";
import { VERSION } from "./words";

/** The list of who receives what, below the links: the one quiet place in the app that names the companies and says what each gets. */
export const whoReceives = () => ({ title: t`Who receives what` });

export function LegalScreen() {
  useLanguageUpdates();
  const name = useAgentName();
  const mac = useMacLine();
  const pc = usePcLine();
  return (
    <SettingsPage title={t`Legal info`} footer={t`© 2026 Hypersonic Laboratories`}>
      <Text variant="body" color="secondary" style={styles.lede}>
        {lastWordsTogether(t`${sentenceCase(name)}’s replies are made by AI, and some can be wrong. Check what matters before you rely on it.`)}
      </Text>
      <Group>
        <Row icon={PRIVACY} title={t`Privacy Policy`} external onPress={() => openSite(SITE.privacy)} />
        <Row icon={TERMS} title={t`Terms`} external onPress={() => openSite(SITE.terms)} />
        <Row icon={AI_DATA} title={t`AI & your data`} href={"/settings/ai-data" as Href} />
        {/* the iPhone app's yes to what is sent to the AI services, and the way to withdraw it */}
        {AI_CONSENT_ASKED ? <Row icon={AI_DATA} title={AI_CONSENT_WORDS.title} line={AI_CONSENT_WORDS.row} href={"/settings/ai-consent" as Href} /> : null}
      </Group>
      <GroupTitle>{whoReceives().title}</GroupTitle>
      <Recipients ground="grouped" mac={mac} pc={pc} />
      <Group>
        <Row icon={ABOUT} title={t`About Sylo`} line={t`Credits and notices`} detail={VERSION} href={"/settings/about" as Href} />
      </Group>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  lede: LEDE,
});
