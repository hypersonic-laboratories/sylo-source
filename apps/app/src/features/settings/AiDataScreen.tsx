/**
 * AI & your data (Settings → Data controls): one short, calm section on who helps run Sylo, and the way out. No vendor, model or
 * infrastructure names: the Privacy Policy carries the full list. App Store 5.1.1(ii) asks for an easy way to withdraw: here that is Delete
 * account, one row away, which stops all of it and removes what we hold.
 *
 *   Who helps run Sylo
 *   Replies          AI providers get what they need to write a reply, and are asked not to keep it or train on it.
 *   Your chats       Stored encrypted, but not end-to-end: the AI has to read them to answer.
 *   Linked accounts  Accounts like Gmail go through a service that may keep what passes through for up to a year.
 *   Privacy Policy ↗      Delete account ›
 *
 * The words match the Privacy Policy (sylo.im/app/privacy): providers are asked, not guaranteed; chats are not end-to-end encrypted; the connection
 * service may keep call content up to a year. No promise that providers keep nothing, and none that only the person's devices hold keys.
 * While the person's own API key answers (Settings › Model), the no-keeping line is true only of Sylo's own model, so a notice says what goes
 * where: to their provider under their own account, and what still uses Sylo's services.
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { StyleSheet, View } from "react-native";

import { DELETION_WORDS } from "@/core/deletion/words";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { DELETE, PRIVACY } from "./glyphs";
import { openSite, SITE } from "./links";
import { useSampleModelRoute } from "./model-sample-dev";
import { ownModelNotice } from "./model-settings";
import { useModel } from "./model-store";
import { Group, GroupTitle, Row, SettingsPage } from "./parts";

export const whoHelps = () => ({
  title: t`Who helps run Sylo`,
  points: [
    { title: t`Replies`, line: t`AI providers get what they need to write a reply, and are asked not to keep it or train on it.` },
    { title: t`Your chats`, line: t`Stored encrypted, but not end-to-end: the AI has to read them to answer.` },
    { title: t`Linked accounts`, line: t`Accounts like Gmail go through a service that may keep what passes through for up to a year.` },
  ],
});

/** The first point as true of this person: with their own key on, zero retention is only Sylo's own model's. */
export function whoHelpsPoints(ownKey: boolean): readonly { title: string; line: string }[] {
  const points = whoHelps().points;
  if (!ownKey) return points;
  return [{ title: t`Replies`, line: t`What Sylo’s own model handles goes to AI providers, who are asked not to keep it or train on it.` }, ...points.slice(1)];
}

export function AiDataScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  useSampleModelRoute(useLocalSearchParams<{ model?: string }>().model);
  const own = ownModelNotice(useModel((s) => s.flow.held));
  return (
    <SettingsPage title={t`AI & your data`}>
      <GroupTitle>{whoHelps().title}</GroupTitle>
      <View style={[styles.card, styles.points, { backgroundColor: colors.bg.surface }]}>
        {whoHelpsPoints(own !== undefined).map((p) => (
          <View key={p.title} style={styles.point}>
            <Text variant="headline">{p.title}</Text>
            <Text variant="subheadline" color="secondary">
              {p.line}
            </Text>
          </View>
        ))}
      </View>
      {own ? (
        <>
          <GroupTitle>{own.title}</GroupTitle>
          <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
            <Text variant="body" color="secondary">
              {own.body}
            </Text>
          </View>
        </>
      ) : null}
      <Group note={DELETION_WORDS.about}>
        <Row icon={PRIVACY} title={t`Privacy Policy`} external onPress={() => openSite(SITE.privacy)} />
        {/* back to Data controls when it's under this page, never a second copy of it on top */}
        <Row
          icon={DELETE}
          title={t`Delete account`}
          tone="danger"
          href={"/settings/data" as Href}
          onPress={() => router.dismissTo("/settings/data" as Href)}
          accessibilityHint={t`Opens Data controls`}
        />
      </Group>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  points: { gap: 14 },
  point: { gap: 2 },
  card: { borderRadius: 16, borderCurve: "continuous", padding: 16, marginBottom: 8 },
});
