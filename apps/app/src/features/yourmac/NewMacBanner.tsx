/**
 * The calm word every device gets when a Mac is linked to your Sylo, at the top of Settings, for a week or until it has been seen here (Devices
 * lists the Mac, and opening it counts as seeing it):
 *
 *   ┌ (▭) MacBook Air was linked                            ✕ ┐
 *   │     Dex can work there in the apps you chose on it.     │
 *   └─────────────────────────────────────────────────────────┘
 *
 * A press opens Devices; ✕ puts it away. Only where Macs are listed: a build that has them, and a window without hands of its own (on the Mac
 * that was linked, the person just did it there).
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { useAgentName } from "@/state/onboarding";
import { lastWordsTogether, PressableScale, Text } from "@/ui";
import { useDevMacs } from "./devSample";
import { useShowsMacs } from "./linked";
import { sawLinks, useNewLinks } from "./live";
import { newLinkWords } from "./model";

const DEVICES = "/settings/devices" as Href;

export function NewMacBanner() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  useDevMacs();
  const shown = useShowsMacs();
  const links = useNewLinks();
  const words = newLinkWords(links, name);
  if (!shown || !words) return null;
  const ids = links.map((link) => link.hostId);
  return (
    <View style={[styles.banner, { backgroundColor: colors.bg.surface }]} role="status" aria-live="polite" accessibilityLiveRegion="polite">
      <PressableScale
        onPress={() => router.push(DEVICES)}
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={`${words.title}. ${words.line}`}
        accessibilityHint={t`Opens Devices`}
        containerStyle={styles.press}
        style={styles.body}
      >
        <SymbolView name={{ ios: "laptopcomputer", android: "laptop_mac", web: "laptop_mac" }} size={20} tintColor={colors.text.secondary} />
        <View style={styles.words}>
          <Text variant="subheadline.strong">{words.title}</Text>
          <Text variant="footnote" color="secondary">
            {lastWordsTogether(words.line)}
          </Text>
        </View>
      </PressableScale>
      <PressableScale onPress={() => sawLinks(ids)} pressScale="pressSmall" accessibilityRole="button" accessibilityLabel={t`Dismiss`} style={styles.close}>
        <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={14} tintColor={colors.text.tertiary} />
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: "row", alignItems: "flex-start", marginTop: 8, borderRadius: radius.row, borderCurve: "continuous" },
  press: { flex: 1, minWidth: 0 },
  body: { flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 12, paddingStart: 16 },
  words: { flex: 1, minWidth: 0, gap: 2 },
  close: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
});
