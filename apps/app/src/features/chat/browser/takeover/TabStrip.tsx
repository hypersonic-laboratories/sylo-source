/**
 * The tabs of the window the person's own Chrome shows, as a strip above the picture: the cloud's browser draws Chrome's own tab strip in its picture, and this is the
 * same thing for a Chrome that is sent as pictures of the page alone. A tap on a tab chooses it (taking the browser first when the person does not hold it, which the
 * view does); the tab in front is lit. With one tab there is nothing to choose between, and nothing is drawn.
 */

import { t } from "@lingui/core/macro";
import type { ViewTab } from "@sylo/protocol/box/view";
import { ScrollView, StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "../../../../ui";
import type { PanelPalette } from "./TakeoverPanel";
import { tabName } from "./tabs";

/** The strip's height, which the layouts above the picture reserve. */
export const TAB_STRIP_HEIGHT = 40;

export function TabStrip({
  tabs,
  holds,
  palette,
  onChoose,
}: {
  tabs: readonly ViewTab[];
  /** The person holds the browser: a tap changes the tab at once; otherwise it asks for the browser first. */
  holds: boolean;
  palette: Pick<PanelPalette, "text" | "dim" | "fill">;
  onChoose(id: string): void;
}) {
  useLanguageUpdates();
  return (
    <View style={styles.bar} accessibilityRole="tablist" testID="tab-strip">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} keyboardShouldPersistTaps="handled">
        {tabs.map((tab) => (
          <PressableScale
            key={tab.id}
            onPress={() => onChoose(tab.id)}
            haptic="select"
            pressScale="pressSmall"
            accessibilityRole="tab"
            accessibilityState={{ selected: tab.current }}
            accessibilityLabel={`${tabName(tab)}${tab.host !== "" && tab.title.trim() !== "" ? `, ${tab.host}` : ""}`}
            accessibilityHint={tab.current ? undefined : holds ? t`Shows this tab` : t`Takes control and shows this tab`}
            style={[styles.tab, { backgroundColor: tab.current ? palette.fill : "transparent" }]}
          >
            <Text variant="footnote" numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ color: tab.current ? palette.text : palette.dim }}>
              {tabName(tab)}
            </Text>
          </PressableScale>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: TAB_STRIP_HEIGHT, justifyContent: "center" },
  row: { alignItems: "center", gap: 6, paddingHorizontal: 12 },
  tab: { height: 32, maxWidth: 168, minWidth: 64, borderRadius: 16, borderCurve: "continuous", paddingHorizontal: 14, justifyContent: "center" },
});
