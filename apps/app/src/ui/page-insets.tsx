/**
 * The page's side edges, from one place. A window's side safe-area insets (the display cutout a foldable's inner screen reports on one side in landscape, a
 * system bar on the other) were read by some pages (the chat header, the Hub, any screen on `<Screen>`) and not by others (the composer, a tab's page, which
 * stand on the frame's gutter, nav/frame.ts), so a rotated Fold drew "Chats" and the Hub 81 px in from the composer and Tasks. Every page's side edge is the frame's
 * gutter, the same 16 from each side at every size and orientation; the top and bottom insets are the window's own and untouched. A phone keeps its side insets: it
 * stays upright, and the one screen that turns it on its side (the browser's viewer, core/platform/orientation) clears the notch and the system bar with them.
 *
 * `<PageInsets>` is the one boundary: it provides the window's insets with the two sides at 0 (on a large screen) to everything under it, so nothing there can add a side inset of its
 * own. It sits over the root stack (app/_layout.tsx) and over each window that keeps a safe area of its own (ui/DetailSheet, screens/sylo/_layout, Settings' sheet in
 * features/settings/shell/SettingsShell, screens/pairing/add), and
 * ui/page-insets.guard.test.ts fails a `SafeAreaProvider` anywhere else.
 */
import { type ReactNode, useContext, useMemo, useState } from "react";
import { Platform, useWindowDimensions } from "react-native";
import { type EdgeInsets, type Metrics, SafeAreaInsetsContext } from "react-native-safe-area-context";

import { isLargeScreen } from "../core/platform/screen-size";

/**
 * The window's insets as a page reads them. A large screen (a tablet, an unfolded foldable: the short side from 600 dp, which is also what lets it turn): top and bottom
 * as they are, the two sides none, the frame's gutter being the side edge. A phone: as they are.
 */
export function pageInsets(insets: EdgeInsets, large: boolean): EdgeInsets {
  return large ? { top: insets.top, bottom: insets.bottom, left: 0, right: 0 } : insets;
}

/**
 * What a native sheet's own `SafeAreaProvider` starts from (its `initialMetrics`). A provider with none starts from the window's insets and is told its own
 * a frame or more later, so a sheet's page drew once a status bar's height too low and then jumped up as the sheet rose. An iOS sheet stands under the
 * status bar, so its top inset is none from the first frame; the rest is the window's, and the provider's own measure replaces all of it as it arrives
 * (a sheet shown full screen gets its top back then). Android's is a full window: the window's insets as they are.
 */
export function sheetMetrics(window: EdgeInsets, size: { width: number; height: number }, os: string): Metrics {
  return { frame: { x: 0, y: 0, width: size.width, height: size.height }, insets: os === "ios" ? { ...window, top: 0 } : window };
}

const NO_INSETS: EdgeInsets = { top: 0, bottom: 0, left: 0, right: 0 };

/** `sheetMetrics` for the sheet being mounted, read once: later changes are the provider's own to measure. */
export function useSheetMetrics(): Metrics {
  const window = useContext(SafeAreaInsetsContext);
  const { width, height } = useWindowDimensions();
  const [metrics] = useState(() => sheetMetrics(window ?? NO_INSETS, { width, height }, Platform.OS));
  return metrics;
}

export function PageInsets({ children }: { children: ReactNode }) {
  const window = useContext(SafeAreaInsetsContext);
  const { width, height } = useWindowDimensions();
  const large = isLargeScreen(width, height);
  // a phone's insets pass through as the same object; a large screen's are made again only when the window's insets or its size class change
  const page = useMemo(() => (window === null ? null : pageInsets(window, large)), [window, large]);
  return <SafeAreaInsetsContext.Provider value={page}>{children}</SafeAreaInsetsContext.Provider>;
}
