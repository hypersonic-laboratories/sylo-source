/**
 * "Research preview", beside an app's name in the Hub: a small quiet tag (secondary words on the muted fill), never an alarm. The Hub's apps are what
 * is in preview (only the actual apps, not the whole Hub), so each app's row on a shelf (./parts.tsx) and each app's
 * own page (./HubDetail.tsx) wear it; the Hub's name, its row in the sidebar and in Manage apps, and a soul or a skill do not.
 *
 *   Workout  ( Research preview )
 */
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui";
import { ONE_LINE } from "@/ui/oneLine";

import { PREVIEW_LINES } from "./preview";

/** `onMuted`: the tag stands on a row that is itself the muted fill (Manage apps' wells), so it takes the page's own ground instead and still shows. */
export function PreviewTag({ testID, onMuted = false }: { testID?: string; onMuted?: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={[styles.tag, { backgroundColor: onMuted ? colors.bg.canvas : colors.bg.muted }]} testID={testID}>
      <Text variant="caption.strong" color="secondary" {...ONE_LINE}>
        {PREVIEW_LINES.tag}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tag: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.full, flexShrink: 0 },
});
