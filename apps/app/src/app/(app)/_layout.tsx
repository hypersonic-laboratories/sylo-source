/**
 * The app shell: the container every app draws inside. An iPhone on iOS 26+ draws UIKit's own tab bar instead (nav/NativeShell.ios.tsx, the system
 * Liquid Glass; nav/native-tabs.ts says where): owner decision, held by nav/ios-native-tabs.guard.test.ts. Everything below is Android, the web, an iPad
 * and iOS below 26.
 * One bar (SyloNav), the sidebar under the app (SideDrawer: a phone's drawer, a
 * wide web window's column beside the page) and the area between them, which is the app's.
 *
 * expo-router/ui headless tabs over one route per app (the build's tabs, Remote once added, the Hub), the tab table (src/nav/tabs.ts) and the person's
 * record of which apps are docked (src/nav/apps.ts), drawn by SyloNav: ☰ (the sidebar), the docked apps, a divider and the slot's app; the presence pill
 * above it (only while something is happening: Undo, Needs you, Working, News, Sealed, Offline). One navigator at every width; SyloNav is only its presentation.
 *
 * What the container gives an app, and asks of it (docs: nav/dock.ts for the bar's rules):
 * - The area above the bar. Each app's screen sees a safe-area bottom equal to the nav stack it sits under (bar, plus the accessory on the apps that show
 *   it, while it shows), so Chat floats its composer 8 above the bar and every other app pads its scroll content past it. Computed per app (layout.ts),
 *   never measured, so nothing jumps. The app draws its own top: a title, its own buttons. There is no shared header, and an app draws no nav bar of its
 *   own (Remote and the Hub draw none).
 * - The sidebar from any app: ☰ on the bar opens it (and puts it away, on a wide window), so no app needs a way to it of its own.
 * - Keyboard up: the bar steps aside (nav/keyboard-up.ts) and the app's own field rides the keyboard; the insets do not move.
 * - An app never hides the bar, but for one your Sylo made that draws its own bottom navigation (bundle rule 48, nav/bar-yield.ts): the bar stands aside while it
 *   is on show, and the person leaves by the header's sidebar button. A full-screen task (a call, the live browser, a media viewer) is a route over the shell.
 * - A wide web window (≥ 680): the sidebar is beside the page and the bar floats over the page's middle (NavTarget pads past the sidebar, a style change on the
 *   same element, so nothing remounts). NavTarget is the one <main>. Your Sylo opens as the right sidebar (SyloPanel, a later sibling): beside the page it pads
 *   NavTarget's end by its width, over a narrow page it lies on top.
 * - Android edge-to-edge: the window draws under the gesture/3-button bar; Chat's composer rides the keyboard.
 * - Tab switches never animate; no haptic on a switch.
 *
 * Dev (any app route): `?accessory=idle|working|news|needs|undo|sealed|offline` · `&ms=6000` · `?badge=3|dot`
 * · `?tier=glass|frost|tonal` · `?glass=blur,band,bend,tintAlpha,specular,saturation` · `?rt=1` (Reduce Transparency) · `?rm=1` (Reduce Motion)
 * · `?autoplay=tabs` (walks every tab)
 * · `?bench=1|move` (a test backdrop of gradient, hedgehog, text and stripes under the glass; dev/LensBench)
 * · `?iconset=pod|plush|native` (draws one of the judged glyph directions)
 * · `?sylo=journal|achievements|computer|routines|customize` opens Your Sylo there, as a tap on Sylo does (the web's
 *   right sidebar from 600; the sheet elsewhere)
 * · web beside the sidebar: `?accessory=working|needs|news|undo` shows the live status beside the page, `?shortcuts=1` the Keyboard shortcuts dialog
 */
import { router, useGlobalSearchParams } from "expo-router";
import { TabList, TabSlot, Tabs, type TabsDescriptor, type TabsSlotRenderOptions, TabTrigger } from "expo-router/ui";
import { useEffect, useLayoutEffect, useState } from "react";
import { Platform, StyleSheet, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { usePodBundlesSync } from "@/apps/use-pod-bundles-sync";
import { useGuest } from "@/core/guest";
import { setA11yOverride, useTheme } from "@/design";
import { LensBench } from "@/dev/LensBench";
import { HUB_HREF } from "@/features/apps/hub";
import { CallNavSlot } from "@/features/call/CallNavSlot";
import { useOpenOnFront } from "@/features/feed/front";
import { GuestShell } from "@/features/guest/GuestShell";
import { ActivityShortcut } from "@/features/hands/ActivityShortcut";
import { HANDS_HERE } from "@/features/hands/store";
import { FirstRunOffer } from "@/features/hands/ThisMac";
import { useDeskOpen, useDeskWidth } from "@/features/sidechats/deskSidebar";
import { SideDrawer } from "@/features/sidechats/SideDrawer";
import { closeYourSylo, openYourSylo, useSyloPanel } from "@/features/sylo/open";
import { sectionAlias } from "@/features/sylo/section";
import { useActiveLocale } from "@/i18n/updates";
import { lateComponent } from "@/lazy";
import { applyAccessoryDev, useAccessoryShown, useShell } from "@/nav/accessory/store";
import { tabBackBehavior } from "@/nav/back";
import { useBarYielded } from "@/nav/bar-yield";
import { ChatBesideToggle } from "@/nav/ChatBesideToggle";
import { useBesideShown } from "@/nav/chat-beside";
import { setNavGlyphSet } from "@/nav/glyphSet";
import { NativeShell } from "@/nav/NativeShell";
import { NATIVE_TABS } from "@/nav/native-tabs";
import {
  hasRail,
  NavTarget,
  NavTargetContext,
  panel as panelMetrics,
  SyloNav,
  setGlassTuning,
  setNavTierOverride,
  shellGeometry,
  useNavTargets,
} from "@/nav/sylonav";
import { desk } from "@/nav/sylonav/desk";
import { useNavInset } from "@/nav/sylonav/gesture-inset";
import { Rail } from "@/nav/sylonav/Rail";
import { renderTabScreen } from "@/nav/TabScreens";
import { BODY_RADIUS, TitleRow } from "@/nav/TitleRow";
import { routerReached } from "@/nav/tab-pending";
import { type AppId, appSpec, HAS_TAB_BAR, TABS, tabIdOfRoute } from "@/nav/tabs";
import { TITLE_ROW_H, useTitleRow } from "@/nav/title-row";
import { useUrlTab } from "@/nav/url-tab";
import { APPS, PAGES } from "@/nav/use-apps";
import { RELEASE } from "@/release";
import { setPanelPageStart, useSidePanelRoom } from "@/ui/side-panel";

// Your Sylo's panel starts closed: the web draws it once the page has settled (src/lazy)
const SyloPanel = lateComponent("SyloPanel");

// one object for the life of the app: the navigator takes its options by identity
const TABS_OPTIONS = { backBehavior: tabBackBehavior(Platform.OS) };

const ACCESSORY = Object.fromEntries([...APPS, ...PAGES, "hub"].map((id) => [id, appSpec(id as AppId).accessory])) as Record<string, boolean>;

/**
 * The drawer takes no part in a tab switch but re-renders with whatever renders it, so this renders only it; AppShell, which does re-render, is its child.
 * An iPhone on iOS 26+ draws the system tab bar (NativeShell, with the drawer of its own): decided once, before any hook.
 */
export default function AppTabs() {
  if (NATIVE_TABS)
    return (
      <NativeShell>
        <ShellOpen />
      </NativeShell>
    );
  return <DrawerShell />;
}

function DrawerShell() {
  const guest = useGuest();
  // the guest page (core/guest.ts) has no side chats: Code's own session list in a shell of its own
  if (guest) {
    return (
      <GuestShell>
        <AppShell />
      </GuestShell>
    );
  }
  return (
    // side chats (release.ts): the phone's sidebar under the app, the web's chats panel over it
    <SideDrawer>
      <ShellOpen />
      <AppShell />
    </SideDrawer>
  );
}

/** What the shell does as the app opens, whichever bar draws it: its own component, so the system bar's shell (NativeShell) runs it too. */
function ShellOpen() {
  // the feed's open update goes as the app opens, on whatever screen it opens to (features/feed/front.ts)
  useOpenOnFront();
  // the pod apps your Sylo lists (the `bundles` frame), behind the build flag
  usePodBundlesSync();
  return null;
}

function AppShell() {
  const guest = useGuest();
  const { colors, sky } = useTheme();
  const targets = useNavTargets();
  // Your Sylo's panel (web): beside the page, the page makes room for it
  const { width } = useWindowDimensions();
  const panelOpen = useSyloPanel((s) => s.open);
  // the guest's list is its own column (features/guest/GuestShell.tsx): no rail or desk sidebar to make room for
  const deskOpen = useDeskOpen();
  const deskWidth = useDeskWidth();
  const shell = guest ? { sidebar: false, panel: null, main: width, start: 0 } : shellGeometry(width, panelOpen, deskOpen, deskWidth);
  // the right side panel (a file, a task, the live browser): the page makes room for it, and it knows where the page starts
  const sideRoom = useSidePanelRoom();
  useEffect(() => setPanelPageStart(shell.start), [shell.start]);
  // the desktop window on a Mac draws its own title row (nav/TitleRow): the page starts under it, unless the page draws its toolbar in it (Code)
  const titleRow = useTitleRow();
  // what the page leaves at its two edges: the sidebar's column (a wide web window), and the panel beside it (Your Sylo, a file or a task)
  // (Your Sylo opened from the website's chat beside a page opens in that chat's column, and takes no edge: nav/chat-beside.ts)
  const inColumn = useBesideShown();
  const end = (shell.panel === "beside" && !inColumn ? panelMetrics.width : 0) + sideRoom;
  // it takes the edge Your Sylo's panel has: the one opened last stays (openYourSylo closes the side panel the same way round)
  useEffect(() => {
    if (sideRoom > 0 && useSyloPanel.getState().open) closeYourSylo();
  }, [sideRoom]);

  return (
    <NavTargetContext value={targets}>
      {/* the Mac window's chrome colour behind its rounded body; on the sky or a picture none: the rail and the title row draw their own (`frame`), and a
          solid ground here covered the picture behind the whole window, the page included (the body is clear there) */}
      <Tabs style={[styles.fill, { backgroundColor: titleRow && !sky ? colors.bg.surface : colors.bg.canvas }]} options={TABS_OPTIONS}>
        {__DEV__ ? <DevLaunch /> : null}
        <TabList style={styles.hidden}>
          {/* every app is a route the navigator knows, in the bar or not (the record places them; SyloNav draws only the dock's and the slot's) */}
          {APPS.map((id) => (
            <TabTrigger key={id} name={appSpec(id).segment} href={appSpec(id).href} />
          ))}
          {/* the page apps: Remote once the build ships it, and the Hub where the build has one */}
          {PAGES.map((id) => (
            <TabTrigger key={id} name={appSpec(id).segment} href={appSpec(id).href} />
          ))}
          {HUB_HREF !== null ? <TabTrigger name="hub" href="/hub" /> : null}
          {/* every pod app is a screen of this one route (`/apps/a-<id>`, the stack in apps/_layout) */}
          {RELEASE.podBundles ? <TabTrigger name="apps" href="/apps/a-usage" /> : null}
        </TabList>
        {/* the wide window's sidebar is a padding change on the same element: TabSlot's parent never changes (no remount); <main> comes before the sidebar in the page, so nothing needs skipping */}
        <NavTarget
          blurRef={targets.blur}
          glassRef={targets.glass}
          style={[
            styles.fill,
            {
              backgroundColor: colors.bg.canvas,
              paddingStart: shell.start,
              paddingEnd: end,
            },
            // the Mac window's title row (nav/TitleRow): the window is chrome around a body with a rounded corner, under the row and past the rail, the sidebar inside it
            titleRow
              ? {
                  marginTop: TITLE_ROW_H,
                  marginStart: desk.rail,
                  paddingStart: shell.start - desk.rail,
                  borderTopStartRadius: BODY_RADIUS,
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderStartWidth: StyleSheet.hairlineWidth,
                  borderColor: colors.separator,
                  overflow: "hidden",
                }
              : null,
          ]}
        >
          <ShellTabSlot />
          {__DEV__ ? <DevBench /> : null}
        </NavTarget>
        <ShellNav start={shell.start} end={end} />
        {/* web: Your Sylo's panel */}
        {Platform.OS === "web" && !guest ? <SyloPanel /> : null}
        {/* the desktop window on a Mac: Computer use's setup is offered once, after sign-in */}
        {HANDS_HERE ? <FirstRunOffer /> : null}
        {/* the desktop window on a Mac: what your Sylo did there, beside the page (⌘⇧A, the sidebar's This Mac row) */}
        {HANDS_HERE ? <ActivityShortcut /> : null}
      </Tabs>
    </NavTargetContext>
  );
}

/**
 * The tabs' slot, apart from the shell: the accessory comes and goes with each reply, and only the tabs' insets follow it. Read in the shell,
 * it drew the whole navigator and every tab's screen again each time.
 */
function ShellTabSlot() {
  const insets = useSafeAreaInsets();
  // the bar sits above the system's gesture strip where that is taller than the safe area: the screens clear it as they clear the bar
  const inset = useNavInset();
  // a wide window's navigation is the rail at its side: no bar at the bottom for the screens to clear
  const rail = hasRail(useWindowDimensions().width);
  // the pill is there only while something is happening: the tabs clear it only then
  const accessoryActive = useAccessoryShown();
  // an app with its own bottom navigation on show (nav/bar-yield.ts): the bar is not drawn, so there is nothing to clear
  const yielded = useBarYielded();
  const guest = useGuest();
  // each tab sees the nav stack it sits under as its safe-area bottom (see header); a hidden tab stays
  // laid out and a switch shows it still (nav/TabScreens.tsx)
  const renderTab = (descriptor: TabsDescriptor, options: TabsSlotRenderOptions) => {
    const shows = (ACCESSORY[tabIdOfRoute(descriptor.route.name)] ?? false) && accessoryActive;
    // one tab (release.ts): no bar, so the screen's bottom is the plain safe area; and so while an app with its own bottom navigation has the bar stand aside
    return renderTabScreen(descriptor, options, insets, !HAS_TAB_BAR || guest || (yielded && !rail) ? insets.bottom : inset(shows, !rail));
  };
  return <TabSlot renderFn={renderTab} />;
}

/** What follows the focused app (the bar, the accessory's status, the store): a switch re-renders this, not the shell's navigator. */
function ShellNav({ start, end }: { start: number; end: number }) {
  const guest = useGuest();
  // the compiler keeps a word it made once for the life of the component; a new language starts the bar and the rail over (it costs nothing the rest of the time)
  const locale = useActiveLocale();
  // the URL's tab: with Settings (or Your Sylo's sheet) over the app the segments are theirs and say none, and the tab it last was holds (below)
  const shown = useUrlTab();
  // and, when it says none (a route opened over the app), the tab it last was:
  // the app under Settings is still on that tab, so the sidebar keeps it lit and nothing that follows the tab forgets it
  const [last, setLast] = useState(shown);
  if (shown !== null && shown !== last) setLast(shown);
  const tab = shown ?? last;
  const lit = tab;

  // before the first paint, not after it: the sidebar's Main chat row and the Chat tab's glyph read the focused tab from this store, and one set in an effect drew
  // them unselected for a frame (grey, outline) before they lit
  useLayoutEffect(() => {
    useShell.getState().setTab(lit);
  }, [lit]);
  useEffect(() => {
    // Android: a tab a press put in front is done once the router is on it (nav/tab-pending)
    routerReached(tab);
  }, [tab]);

  // the guest page (core/guest.ts) draws no bar, rail or sidebar: Code's own page is all it has
  if (guest) return null;
  return (
    <>
      {/* one tab (release.ts): no bar, no sidebar; Chat's own header carries Settings and Your Sylo */}
      {/* during a call docked in the bar, the nav steps aside for the call nav (features/call) */}
      {HAS_TAB_BAR ? (
        <CallNavSlot>
          <SyloNav key={locale} tab={lit} start={start} end={end} />
        </CallNavSlot>
      ) : null}
      {/* a wide window: the rail down the left edge, there through a call too (Rail.web.tsx; a phone has none) */}
      {HAS_TAB_BAR ? <Rail key={locale} tab={lit} /> : null}
      {/* the desktop window on a Mac: its title row, with the lights, Back, Forward and the sidebar's button */}
      {HAS_TAB_BAR ? <TitleRow start={start} end={end} ownedByPage={lit === "remote"} /> : null}
      {/* the website: the main chat beside Tasks, Feed and Ideas (nav/chat-beside.ts) */}
      {HAS_TAB_BAR ? <ChatBesideToggle start={start} /> : null}
    </>
  );
}

/** Dev: the launch route's controls (see the header), applied once. Its own component, so a route change re-renders it and not the shell. */
function DevLaunch() {
  const params = useGlobalSearchParams<{
    accessory?: string;
    badge?: string;
    ms?: string;
    tier?: string;
    rt?: string;
    rm?: string;
    autoplay?: string;
    glass?: string;
    iconset?: string;
    sylo?: string;
  }>();
  // `?iconset=`: set before SyloNav first draws (this renders before it), so no frame shows the other set
  useState(() => setNavGlyphSet(params.iconset));
  useEffect(() => {
    applyAccessoryDev(params.accessory, params.badge, params.ms ? Number(params.ms) : undefined);
    setNavTierOverride(params.tier);
    setGlassTuning(params.glass);
    if (params.rt === "1") setA11yOverride({ reduceTransparency: true });
    if (params.rm === "1") setA11yOverride({ reduceMotion: true });
    // `?sylo=<section>`: Your Sylo opens there once the page has laid out, as a tap on Sylo does
    const section = sectionAlias(params.sylo);
    if (section) {
      const t = setTimeout(() => openYourSylo({ section }), 900);
      return () => clearTimeout(t);
    }
    // `?autoplay=tabs`: walk every tab and back (the content switches instantly)
    if (params.autoplay !== "tabs") return;
    const walk = [...TABS.map((t) => t.href), TABS[0].href];
    const timers = walk.map((href, i) => setTimeout(() => router.navigate(href), 2000 + i * 1400));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

/** Dev `?bench=1|move`: the test backdrop under the glass. */
function DevBench() {
  const { bench } = useGlobalSearchParams<{ bench?: string }>();
  return bench ? <LensBench mode={bench} /> : null;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: "none" },
});
