/**
 * TabTitle + ScrollEdge: a tab page's top on every platform: the tab's name as a large title in the page's content, and the header fade
 * over what scrolls under it. TabStack shows no system header on any screen: UIKit's bar blurs and dims content under it (iOS 26's scroll-edge
 * effect), so every platform draws the page top itself (a pushed screen's is nav/PageTop.tsx).
 *
 *   <ScrollView>{<TabTitle />}…</ScrollView>   // the tab's name, title.large, scrolls with the page
 *   <TabHeader />                              // after the ScrollView: the fade, and on a phone the row that stays (./TabHeader.tsx)
 *
 * The title is the tab's own label from the tab table (one source), a header for screen readers.
 * Two shapes, by the window:
 * - a phone (no rail): what stays at the top is TabHeader's, Chat's own header (the sidebar's button, your Sylo's bust and name pill, the page's
 *   buttons), so here the title stands alone under the room that header takes (./tab-head.ts), and scrolls away under it.
 * - a wide window (the rail holds the face and the sidebar's button): the title leads its row and the page's buttons end it, as before.
 * A tab may pass `refresh` (web only: the phones pull the page down); it draws a 44 pt button before the +, a spinner while `busy`.
 * No gear for the app's settings on any tab (Settings is in the sidebar's ≡ menu and on Chat's header).
 * The edge is the one header fade (ui/EdgeFade: the page's colour over sharp text, no blur, no band), as tall as the
 * chat's (the title row and a breath under it, nav/tab-edge.ts), drawn once the page has scrolled under it, so text scrolling up
 * dissolves instead of slicing under the clock or the window's edge; it takes no touches.
 */

import { useSegments } from "expo-router";
import { type ReactNode, use } from "react";
import { Platform, StyleSheet, View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui";
import { EdgeFade } from "@/ui/EdgeFade";
import { heldStrip } from "@/ui/edgeFadeCurve";

import { FRAME } from "./frame";
import { TabButtons, type TabButtonsProps } from "./TabButtons";
import { TITLE_BELOW, tabFadeHeight, tabHeadFadeHeight } from "./tab-edge";
import { useTabHeadRoom } from "./tab-head";
import { appSpec, TabContext, tabFromSegments } from "./tabs";
import { useWideShell } from "./use-wide";

/** Where the title row's top is, from the page's top inset: the face and the buttons of a side chat's header sit on the same line. */
export const TITLE_TOP = Platform.OS === "web" ? FRAME.titleTop : 12;

/**
 * The air between a phone's header (Chat's: ./tab-head.ts, which already keeps room for the name pill's status line) and the title under it: the
 * title reads as the page's own, with room to breathe and no empty band (a gap a status bar too tall was reported).
 */
const TITLE_UNDER = 12;

/**
 * `title` names the screen where it is not its tab's label (a tab's page that says what it holds). The buttons are drawn here only beside a rail.
 * `lead` stands just over the title (a folder's way back): under the header row's room on a phone.
 * `inline` is a pushed page that borrows the title's row (it has its own way back at its top and no TabHeader): the title and the buttons in one
 * row on every window.
 */
export function TabTitle({ title, lead, inline = false, ...buttons }: TabButtonsProps & { title?: string | undefined; lead?: ReactNode; inline?: boolean }) {
  useLanguageUpdates();
  // its own tab (its stack says), never the URL's: with Settings over the app the URL is Settings'
  const own = use(TabContext);
  const fromUrl = tabFromSegments(useSegments());
  const tab = own ?? fromUrl;
  // a wide window has the face and the sidebar's button on its rail (nav/sylonav/Rail.web.tsx), once, for every app
  const rail = useWideShell();
  // a phone: the room Chat's header takes over the page (./TabHeader.tsx), the bust, the name pill and its open status line
  const head = useTabHeadRoom();
  if (!tab) return null;
  const name = (
    <Text variant="title.large" accessibilityRole="header" numberOfLines={1} style={styles.title}>
      {title ?? appSpec(tab).label}
    </Text>
  );
  // a phone: the row that stays is TabHeader's, and the title stands under the room it takes
  if (!rail && !inline) {
    return (
      <>
        <View style={{ height: head }} />
        {lead}
        <View style={styles.alone}>{name}</View>
      </>
    );
  }
  return (
    <>
      {lead}
      <View style={styles.row}>
        {name}
        <TabButtons {...buttons} />
      </View>
    </>
  );
}

/**
 * The page's top fade (nav/tab-edge.ts): the chat header's, as tall as the chat's default header's (on the web too), coming in as the
 * page scrolls under it (`progress`, from useScrollEdge). `room` is the header's under the safe area's top: a tab's phone header passes Chat's
 * (./tab-head.ts); a page with a title row (beside a rail, or a pushed page's top) has the row's.
 */
export function ScrollEdge({ progress, color, room }: { progress?: SharedValue<number>; color?: string; room?: number }) {
  const insets = useSafeAreaInsets();
  const web = Platform.OS === "web";
  const height = room === undefined ? tabFadeHeight(insets.top, TITLE_TOP, web) : tabHeadFadeHeight(insets.top, room, web);
  return <EdgeFade edge="top" color={color} progress={progress} strip={heldStrip(insets.top)} height={height} haze style={[styles.edge, { height }]} />;
}

const styles = StyleSheet.create({
  // why 12 above (24 on web, which has no status bar: FRAME.titleTop): the iOS large title sits ~52 pt
  // below the status bar in its own bar; in content we keep it close so the page doesn't open on an
  // empty band. as tall as a phone's header row (FRAME.titleRow), so the title never moves with the buttons
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: FRAME.titleRow,
    marginTop: TITLE_TOP,
    marginBottom: TITLE_BELOW,
  },
  // a phone: the room Chat's header takes (./TabHeader.tsx draws it there, over the page; its height is ./tab-head.ts), then the title on its own line
  alone: { flexDirection: "row", alignItems: "center", marginTop: TITLE_UNDER, marginBottom: TITLE_BELOW },
  title: { flex: 1 },
  edge: { position: "absolute", top: 0, start: 0, end: 0 },
});
