/**
 * TabStack: the native stack inside every tab (each tab has its own nested Stack).
 * Pushes inside a tab keep the tab bar; re-tapping the tab pops to root, then scrolls to top (system).
 *
 * No screen in a tab has a system header, on any platform: a page draws its own top in its content, a tab's root with TabTitle and a pushed screen
 * with PageTop (the way back, its title, its actions), both under one canvas scroll-edge fade (ScrollEdge, ui/EdgeFade: the page's
 * colour over sharp text). On iOS 26 UIKit's own bar blurs and dims whatever scrolls under it (the scroll-edge effect), which this header must not do.
 * The swipe back is the stack's own and stays on with the header gone. The bottom edge is `soft`, so what scrolls under the tab bar and the
 * accessory dissolves instead of reading through it. Canvas background on every screen, so a push never shows a system grey.
 *
 * On the iPhone's system bar a tab's pages read a safe area that is right from the tab's first frame (./TabInsets.tsx): UIKit says how tall the bar is only
 * once a tab is first shown, and the page drew twice on that first visit, the veil under the bar popping in. Chat stands on the bar by its own rule.
 *
 * On the iPhone's system bar, on the Sylo sky, each tab draws the sky under its own pages (ui/SkyBackdrop, the same still scene at the same place as the one
 * behind the app). A page there is clear, and UIKit keeps the tab being left on screen for a moment as the next one comes in: with only the one sky
 * behind them both, the two pages were read through each other for about a quarter of a second on every switch (filmed on a simulator). With its own sky
 * a tab covers the one it replaces, so a switch is one page, then the other.
 *
 *   export default function TodayLayout() { return <TabStack tab="today" />; }
 *   <TabStack tab="things">                          // pushed screens go in as children: options for the screen, never a header
 *     <Stack.Screen name="[id]" options={detailOptions} />
 *   </TabStack>
 */
import { Redirect, Stack } from "expo-router";
import type { ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { SkyBackdrop } from "@/ui/SkyBackdrop";

import { TabInsets } from "./TabInsets";
import { TabContext, type TabId, tabReachable } from "./tabs";

export function TabStack({ tab, children }: { tab: TabId; children?: ReactNode }) {
  const { colors, sky } = useTheme();
  // a tab this build doesn't have (release.ts) is unreachable: a link or a stale URL lands in Chat
  if (!tabReachable(tab)) return <Redirect href="/chat" />;
  const stack = (
    <Stack
      screenOptions={{
        contentStyle: { backgroundColor: colors.bg.canvas },
        // no system header on any screen (see above); `gestureEnabled` is left at its default, so the iOS swipe back works without one
        headerShown: false,
        // iOS: a SOFT bottom edge under the bar and the accessory, as Apple's apps do: 'automatic' left
        // page text legible through the accessory glass, where it read as part of our status line
        ...(Platform.OS === "ios" ? { scrollEdgeEffects: { bottom: "soft" as const } } : null),
      }}
    >
      {/* the tab's own page is the stack's first screen: what it opens on, and what the screens declared after it come under */}
      <Stack.Screen name="index" />
      {children}
    </Stack>
  );
  // the iPhone's system bar, on the Sylo sky: the tab's own sky under its pages (see above); its gradients are named for the tab, as two skies on screen need
  const page = tabOwnsSky(Platform.OS, sky) ? (
    <View style={styles.fill}>
      <SkyBackdrop id={`tab-sky-${tab}`} />
      {stack}
    </View>
  ) : (
    stack
  );
  return (
    // every screen in this tab knows it (TabTitle names its own tab, even under a route opened over the app)
    // Chat measures the bar itself and keeps what it measured (app/(app)/chat/index.tsx): a stand-in here would be taken for a measurement there
    <TabContext value={tab}>{tab === "chat" ? page : <TabInsets>{page}</TabInsets>}</TabContext>
  );
}

/** Whether a tab draws the sky under its own pages: on the iPhone (UIKit's tabs keep the tab being left on screen as the next comes in), on the Sylo sky. */
export function tabOwnsSky(os: string, sky: boolean): boolean {
  return os === "ios" && sky;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
