/**
 * How each tab is held where expo-router/ui's TabSlot draws the tabs (Android, the web, an iPad, iOS below 26; an iPhone on iOS 26+
 * has the system's UITabBarController and never comes here). `app/(app)/_layout.tsx` renders every
 * tab through this:
 *
 *   <TabSlot renderFn={(descriptor, options) => renderTabScreen(descriptor, options, insets, bottom)} />
 *
 * A switch shows the tab as you left it, at once and still, the way Apple's own apps do
 * (tab switches never animate; nothing present at mount animates).
 *
 * - Never `display: none`. TabSlot's own render hid each tab that way. That zeroes the hidden tab's
 *   layout, and Reanimated's web layout transitions snapshot that 0 × 0 rect in
 *   getSnapshotBeforeUpdate as the tab re-renders on its way back. Every `layout=` view (Today's and
 *   Things' sections and rows, Chat's) then grew out of the page's top-left corner at scale 0. It
 *   also restarted every CSS animation in the tab.
 *   Here every tab fills the slot (absolutely positioned, so it keeps the same layout shown or not).
 *   A hidden tab is only invisible. On the web it is transparent and `inert` (out of the tab order,
 *   the accessibility tree, find-in-page and the pointer's way), still laid out, so its scroll, its
 *   measured sizes and a window resize stay current while you're elsewhere. On Android rn-screens
 *   detaches its native view (`activityState` 0: it leaves the window, its layout stays).
 *   Not `visibility: hidden`: Reanimated writes `visibility: initial` on every view with an
 *   `entering` animation, which shows through it. Not `content-visibility: hidden`: a skipped tab
 *   gets no layout, so its onLayout readers (Mepedia's map) caught up only when it showed.
 * - Its own insets, memoised: the shell builds each tab's safe area (the nav stack it sits under)
 *   on every render, and a new object made every `useSafeAreaInsets()` in every tab re-render on
 *   every switch. Now a tab re-renders only when its own insets change.
 * - Mounted on the first visit, and kept mounted after it. No tab mounts ahead: the others would mount behind the open chat, on the thread's own
 *   main thread (Feed, Things and Journal were ~3,000 components, long tasks of up to 155 ms at 4x CPU while typing). A first moment (a reveal that plays
 *   once) waits for its tab's first focus (`useIsFocused`), and so does any ask of your Sylo that can start work (the Feed's open update, the Ideas
 *   list: `useFirstFocus`). What it remembers is in ./tab-preload, forgotten at sign-out.
 * - Hidden tabs stay mounted and pause their own loops (the ambient gate reads the screen's focus).
 */
import type { TabsDescriptor, TabsSlotRenderOptions } from "expo-router/ui";
import { type ComponentRef, memo, type ReactElement, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { type EdgeInsets, SafeAreaInsetsContext } from "react-native-safe-area-context";
import { Screen } from "react-native-screens";

import { markFrame } from "@/core/perf/marks";
import { useTheme } from "@/design";
import { ScreenOnShow } from "@/ui/side-panel";

import { BESIDE_ROW, CHAT_BESIDE_W, useBesideShown } from "./chat-beside";
import { usePendingTab } from "./tab-pending";
import { isPreloaded, sawTab } from "./tab-preload";
import { tabScreenUnchanged } from "./tab-screen-memo";
import { tabIdOfRoute } from "./tab-table";
import { useTitleRow } from "./title-row";
import { useLateOnReturn } from "./use-late-on-return";

const WEB = Platform.OS === "web";

/**
 * TabSlot's `renderFn` for the shell. `insets` are the window's; `bottom` is this tab's own
 * safe-area bottom (the nav stack it sits under, or the plain inset beside the web's sidebar).
 */
export function renderTabScreen(descriptor: TabsDescriptor, options: TabsSlotRenderOptions, insets: EdgeInsets, bottom: number): ReactElement | null {
  const { lazy = true, unmountOnBlur } = descriptor.options;
  if (unmountOnBlur && !options.isFocused) return null;
  // preloaded (a route prefetch): the tab router keeps the key in its state's `preloadedRouteKeys` until the first visit (the route itself
  // carries no flag, so reading one there mounted every tab on its first tap instead)
  const preloaded = isPreloaded(descriptor.navigation.getState() as { preloadedRouteKeys?: readonly string[] }, descriptor.route.key);
  return (
    <TabScreen
      name={tabIdOfRoute(descriptor.route.name)}
      focused={options.isFocused}
      ready={!lazy || options.loaded || options.isFocused || preloaded}
      // a tab only preloaded waits for the return's first commit, which is the focused screen's (./use-late-on-return.ts)
      ahead={preloaded && !(!lazy || options.loaded || options.isFocused)}
      detach={options.detachInactiveScreens}
      top={insets.top}
      left={insets.left}
      right={insets.right}
      bottom={bottom}
      screen={descriptor.render()}
    />
  );
}

type TabScreenProps = {
  name: string;
  focused: boolean;
  ready: boolean;
  /** `ready` only because it was preloaded: after a root mounted again it draws once the focused screen's first commit is in. */
  ahead: boolean;
  detach: boolean;
  top: number;
  left: number;
  right: number;
  bottom: number;
  /**
   * The tab's screen as the navigator built it: `descriptor.render()` is one element until something it was built from changes (the route,
   * the nested navigator's state, its options), so a new one is the screen to draw again, and the same one is a screen to leave alone.
   */
  screen: ReactNode;
};

/**
 * Each tab draws again only when what it is handed changes: its screen, its focus, and its insets while it is in front. The accessory comes
 * and goes with each reply and moves the tabs' bottom inset: every tab's screen, hidden ones too, drew again with it. A hidden tab takes the
 * insets of the moment it comes to the front.
 */
const TabScreen = memo(TabScreenBody, tabScreenUnchanged);

function TabScreenBody({ name, focused, ready: shown, ahead, detach, top, left, right, bottom, screen }: TabScreenProps) {
  // the website's main chat beside a page (./chat-beside.ts): the chat is a column at the page's start, on show and in reach, and the page stands past it
  const split = useBesideShown();
  const later = useLateOnReturn();
  const visited = shown && (!ahead || later);
  const besideChat = split && name === "chat";
  const ready = visited || besideChat;
  const line = useTheme().colors.separator;
  // in the router's state once visited or preloaded (`ready`): TabSlot also renders this for every route it has never shown, so a
  // name seen here before that would read as already there and the preload would skip every tab
  useEffect(() => {
    sawTab(name, ready);
  }, [name, ready]);
  // one object for as long as this tab's insets hold, so a switch doesn't re-render its readers
  // the page beside the website's chat starts under the row its ▯ stands in (./ChatBesideToggle.web.tsx), so its own title never sits under the button. The Mac
  // window's ▯ is in its title row, so there the page keeps its own top
  const besidePageNow = split && focused && !besideChat;
  const titleRow = useTitleRow();
  const topInset = besidePageNow && !titleRow ? top + BESIDE_ROW : top;
  const insets = useMemo(() => ({ top: topInset, left, right, bottom }), [topInset, left, right, bottom]);
  // Android: a press has put a tab in front before the router has switched (./tab-pending); this frame follows it, the focus effects below the router
  const pending = usePendingTab((s) => s.id);
  const inFront = (pending === null ? focused : pending === name) || besideChat;
  // the speed suite's mark: the frame that draws this tab once a tap has put it in front (core/perf/marks)
  useEffect(() => {
    if (!inFront) return;
    // "cold" runs from the app's first line (app/_layout) to the first tab frame, once
    const stops = [markFrame(`tab.${name.split("/")[0]}`, "paint"), markFrame("cold", "paint")];
    return () => stops.forEach((stop) => stop());
  }, [inFront, name]);
  // the web: a hidden tab is inert (the DOM property; react-native-web has no prop for it), set
  // before the frame paints so the tab you leave never takes a click meant for the one you see
  const web = useRef<ComponentRef<typeof View>>(null);
  useLayoutEffect(() => {
    const el = web.current as unknown as HTMLElement | null;
    if (WEB && el) el.inert = !(focused || besideChat);
  }, [focused, ready, besideChat]);
  if (!ready) return null;
  // a side panel in a tab left behind (still mounted) is away: it takes no room from the page you are on (ui/side-panel/context)
  const content = (
    <SafeAreaInsetsContext.Provider value={insets}>
      <ScreenOnShow shown={inFront}>{screen}</ScreenOnShow>
    </SafeAreaInsetsContext.Provider>
  );
  if (WEB)
    return (
      <View
        ref={web}
        style={[
          StyleSheet.absoluteFill,
          focused || besideChat ? styles.shown : styles.hidden,
          besideChat ? [styles.besideChat, { borderRightColor: line }] : split && focused ? styles.besidePage : null,
        ]}
        aria-hidden={focused || besideChat ? undefined : true}
      >
        {content}
      </View>
    );
  // Android: rn-screens' container detaches the hidden tab's native view (its layout stays put);
  // without the container, the tab is only transparent and takes no touches
  return (
    <Screen
      enabled={detach}
      activityState={inFront ? 2 : 0}
      freezeOnBlur={false}
      importantForAccessibility={inFront ? "auto" : "no-hide-descendants"}
      style={[StyleSheet.absoluteFill, inFront ? styles.shown : detach ? styles.behind : styles.hidden]}
    >
      {content}
    </Screen>
  );
}

const styles = StyleSheet.create({
  shown: { zIndex: 1 },
  besideChat: { width: CHAT_BESIDE_W, right: undefined, borderRightWidth: StyleSheet.hairlineWidth },
  besidePage: { left: CHAT_BESIDE_W },
  behind: { zIndex: 0, pointerEvents: "none" },
  hidden: { zIndex: 0, opacity: 0, pointerEvents: "none" },
});
