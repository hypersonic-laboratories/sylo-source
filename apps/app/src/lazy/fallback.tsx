// The web: what a route draws while its screen is still on the way (the one late chunk, ./late). Kept in the first chunk, so a cold address
// load shows its shell, the page's own title and bones at once, never an empty canvas: a tab's page draws its title row (the one the screen
// itself draws, nav/TabTitle) and a list's bones; everything else (a dialog, a sheet, a settings page) a card of bones on the shell.
import { createElement, type ReactElement } from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { layout, useTheme } from "@/design";
import { WaitFrame } from "@/features/chat/ThreadWait";
import { PageFrame, usePageFrame } from "@/nav/frame";
import { TabHeaderRow } from "@/nav/TabHeader";
import { TabTitle } from "@/nav/TabTitle";
import { useWideShell } from "@/nav/use-wide";
import { Skeleton, SkeletonBlock, SkeletonText } from "@/ui/Skeleton";

import { isRemoteThread, layoutOpensThread, REMOTE_LAYOUT, REMOTE_SETTINGS } from "./remoteThread";
import { SettingsWait } from "./SettingsWait";

const WIDTHS = ["64%", "82%", "48%", "74%", "58%", "90%"] as const;

/** Rows of a thumb and two lines, the list every tab's first read shows bones for. */
function Rows({ rows }: { rows: number }) {
  return (
    <View>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={styles.row}>
          <SkeletonBlock width={56} height={56} radius={12} />
          <View style={styles.words}>
            <SkeletonText variant="headline" widths={[WIDTHS[i % WIDTHS.length] ?? "64%"]} />
            <SkeletonText variant="footnote" widths={[WIDTHS[(i + 2) % WIDTHS.length] ?? "58%"]} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** A tab's page before its screen: the tab's title row where the screen draws it, then bones. */
function TabFallback() {
  const frame = usePageFrame();
  const insets = useSafeAreaInsets();
  const rail = useWideShell();
  return (
    <View style={[styles.fill, { paddingHorizontal: frame.gutter, paddingTop: insets.top + 4 }]}>
      <PageFrame>
        <TabTitle />
        <Skeleton loading bones={<Rows rows={7} />} style={styles.bones}>
          {null}
        </Skeleton>
      </PageFrame>
      {/* a phone's header row is there before the screen is: the sidebar opens from a page that is still loading */}
      {rail ? null : <TabHeaderRow />}
    </View>
  );
}

/** react-native-web's `dataSet`: `data-no-capture` on the element, which a report's screenshot leaves out. */
const NO_CAPTURE = Platform.OS === "web" ? ({ dataSet: { noCapture: "" } } as object) : {};

/** Any other route before its screen: a card of bones, centred, as a dialog's or a settings page's first draw. */
function CardFallback() {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const narrow = width < layout.breakpoints.medium;
  return (
    // a stand-in for a screen still loading, never what a report's screenshot shows of the page (features/settings/report-capture.web.ts)
    <View style={[styles.fill, styles.center, { paddingTop: insets.top }]} {...NO_CAPTURE}>
      <View style={[styles.card, narrow && styles.cardNarrow, { backgroundColor: colors.bg.canvas }]}>
        <Skeleton loading bones={<Rows rows={5} />}>
          {null}
        </Skeleton>
      </View>
    </View>
  );
}

/** The fallback for the route `key` (its path under src/app): a tab's pages (`(app)/...`) draw as a tab's page, every other route as a card. */
export function fallbackFor(key: string): ReactElement {
  if (key === REMOTE_LAYOUT) return createElement(RemoteLayoutFallback);
  if (key === REMOTE_SETTINGS) return createElement(SettingsWait);
  // Chat's own pages past its first (the desktop window's chats with people) are a chat or a list of them, never a tab's page under Chat's title
  if (key.startsWith("(app)/chat/")) return createElement(BareCanvas);
  return createElement(isRemoteThread(key) ? BareCanvas : key.startsWith("(app)/") ? TabFallback : CardFallback);
}

/** Remote's layout before its chunk: what the page being opened would draw first, read from the address at the moment it draws (the web only loads routes lazily). */
function RemoteLayoutFallback() {
  const pathname = typeof location === "undefined" ? "" : location.pathname;
  return createElement(layoutOpensThread(pathname) ? RemoteWait : SettingsWait);
}

/** The wait's whole frame in the box the layout's root takes (apps/code/CodeApp.tsx draws the same `WaitFrame` in it), so the bones do not move when the layout's chunk arrives. */
function RemoteWait() {
  return createElement(View, { style: styles.fill }, createElement(WaitFrame));
}

/**
 * A Remote page's own fallback draws nothing: the layout is mounted by then and its layer is the only bones Remote draws. A page of Chat's chats with
 * people draws its canvas alone too.
 */
function BareCanvas() {
  const { colors } = useTheme();
  return createElement(View, { style: [styles.fill, { backgroundColor: colors.bg.canvas }] });
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: "center", justifyContent: "center" },
  bones: { paddingTop: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8 },
  words: { flex: 1, gap: 4 },
  card: { width: "100%", maxWidth: 560, padding: 24, borderRadius: 24 },
  cardNarrow: { maxWidth: undefined },
});
