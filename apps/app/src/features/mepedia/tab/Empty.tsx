/** What the tab says before it has anything to draw: the first read on its way, an empty Mepedia, notes that were not read. */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, lastWordsTogether, Text } from "@/ui";
import { Skeleton, SkeletonText } from "@/ui/Skeleton";
import { WELCOME } from "../welcome";

export function Loading() {
  useLanguageUpdates();
  return (
    <Skeleton loading label={t`Loading your Mepedia`} bones={<SkeletonText variant="body" lines={6} />}>
      {null}
    </Skeleton>
  );
}

/** An empty Mepedia: what it is, in a headline and one line (../welcome), and Import where this build can. */
export function Hello({ canImport, unread }: { canImport: boolean; unread: string | undefined }) {
  return (
    <View style={styles.hello}>
      <Text variant="title.3" accessibilityRole="header">
        {WELCOME.title}
      </Text>
      <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
        {lastWordsTogether(WELCOME.line)}
      </Text>
      <Text variant="footnote" color="tertiary">
        {WELCOME.next}
      </Text>
      {unread ? (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite">
          {unread}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button
          label={WELCOME.chatLabel}
          variant={canImport ? "secondary" : "ink"}
          block={false}
          haptic="select"
          onPress={() => router.push("/chat" as Href)}
        />
        {canImport ? (
          <Button
            label={WELCOME.importLabel}
            variant="secondary"
            block={false}
            haptic="select"
            accessibilityHint={WELCOME.importHint}
            onPress={() => router.push("/mepedia/import" as Href)}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  hello: { gap: 4, marginTop: 12, marginBottom: 12, maxWidth: 520 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
});
