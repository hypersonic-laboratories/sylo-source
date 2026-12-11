/**
 * A tab page's own buttons: refresh (web only), the + (one thing, or a small menu of a few), and the tab's settings. One row of 44 pt hits, drawn
 * where the page's top has them: at the end of the row that stays on a phone (./TabHeader.tsx), and at the end of the title's row beside a rail
 * (./TabTitle.tsx). The row's last button ends 10 pt past the page's edge, so its glyph stands on the edge and its hit keeps all 44.
 */

import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { ActivityIndicator, Platform, StyleSheet } from "react-native";
import { useTheme } from "@/design";
import { PressableScale } from "@/ui";

import type { TabAction, TabMenu, TabRefresh, TabSettings } from "./TabAction";
import { TabMenuButton } from "./TabMenuButton";

export type TabButtonsProps = {
  action?: TabAction | undefined;
  /** A + that offers a few things (Mepedia's): in the + 's place, opening a small menu. */
  menu?: TabMenu | undefined;
  /** The tab's own settings button, after the +. */
  settings?: TabSettings | undefined;
  refresh?: TabRefresh | undefined;
};

/** Whether the page has a button of its own to draw (the refresh is the web's alone: the phones pull the page down). */
export function tabButtonsShown({ action, menu, settings, refresh }: TabButtonsProps): boolean {
  return !!action || !!menu || !!settings || (!!refresh && Platform.OS === "web");
}

export function TabButtons({ action, menu, settings, refresh }: TabButtonsProps) {
  const { colors } = useTheme();
  const shownRefresh = refresh && Platform.OS === "web" ? refresh : undefined;
  // the last one drawn ends the row; the ones before it close the gap between two glyphs by 4
  const end = (last: boolean) => [styles.hit, last ? styles.last : styles.before];
  return (
    <>
      {/* web only: the phones refresh by pulling the page down */}
      {shownRefresh ? (
        <PressableScale
          onPress={shownRefresh.busy ? undefined : shownRefresh.onPress}
          pressScale="pressSmall"
          accessibilityLabel={shownRefresh.label}
          accessibilityHint={shownRefresh.hint}
          accessibilityState={{ busy: shownRefresh.busy }}
          containerStyle={end(!action && !menu && !settings)}
          style={styles.box}
        >
          {shownRefresh.busy ? (
            <ActivityIndicator size="small" color={colors.text.primary} />
          ) : (
            <SymbolView name={{ ios: "arrow.clockwise", android: "refresh", web: "refresh" }} size={24} weight="regular" tintColor={colors.text.primary} />
          )}
        </PressableScale>
      ) : null}
      {action ? (
        <PressableScale
          onPress={action.onPress}
          pressScale="pressSmall"
          accessibilityLabel={action.label}
          accessibilityHint={action.hint}
          containerStyle={end(!menu && !settings)}
          style={styles.box}
        >
          <SymbolView name={{ ios: "plus", android: "add", web: "add" }} size={24} weight="regular" tintColor={colors.text.primary} />
        </PressableScale>
      ) : null}
      {menu ? <TabMenuButton menu={menu} containerStyle={end(!settings)} /> : null}
      {settings ? (
        <PressableScale
          onPress={settings.onPress}
          haptic="select"
          pressScale="pressSmall"
          accessibilityLabel={settings.label}
          accessibilityHint={settings.hint}
          containerStyle={end(true)}
          style={styles.box}
        >
          <SymbolView
            name={{ ios: settings.icon.ios, android: settings.icon.material, web: settings.icon.material } as SymbolViewProps["name"]}
            size={24}
            weight="regular"
            tintColor={colors.text.primary}
          />
        </PressableScale>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // each keeps its whole 44 pt hit (its margin is on the hit area, not inside it)
  hit: { flexShrink: 0 },
  box: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  before: { marginEnd: -4 },
  last: { marginEnd: -10 },
});
