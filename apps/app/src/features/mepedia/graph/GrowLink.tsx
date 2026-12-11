/**
 * "Watch it grow": the way into the graph from the globe (all of Mepedia) and from a page (that page and what is near it). The globe stays
 * Mepedia's front; this is a quiet line under it, never a second front.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { StyleSheet } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";

export function growHref(page?: string, view?: "pages" | "facts"): string {
  if (page !== undefined) return `/mepedia/grow?page=${encodeURIComponent(page)}`;
  return view === undefined ? "/mepedia/grow" : `/mepedia/grow?view=${view}`;
}

export function GrowLink({ page }: { page?: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={() => router.push(growHref(page) as Href)}
      pressScale="pressLarge"
      accessibilityRole="link"
      accessibilityLabel={t`Watch it grow`}
      accessibilityHint={page === undefined ? t`Plays how your pages came to be, one after another` : t`Plays how this page and the pages near it came to be`}
      style={styles.link}
    >
      <SymbolView name={{ ios: "play.circle", android: "play_circle", web: "play_circle" }} size={16} weight="regular" tintColor={colors.text.secondary} />
      <Text variant="footnote" color="secondary">
        <Trans>Watch it grow</Trans>
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  link: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, paddingHorizontal: 8, alignSelf: "center" },
});
