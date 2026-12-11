/**
 * The app shell on an iPhone on iOS 26+: the SYSTEM tab bar. NativeTabs is Apple's own UITabBarController, so the floating Liquid Glass capsule, the
 * selection lens that slides between tabs as you switch (and follows a finger dragged along the bar), Reduce Transparency / Increase Contrast and the
 * iOS 27 slider are the real thing. We choose only icons (no words drawn: each tab's name is still its spoken name), the badges, the selected tint and
 * the presence accessory. app/(app)/_layout.tsx draws this when nav/native-tabs.ts says so; an iPad, iOS below 26, Android and the web keep SyloNav.
 *
 * Owner decision (and before it #539 after #507): don't trade this for a JS bar without asking the owner (nav/ios-native-tabs.guard.test.ts).
 *
 * - Compact as the system bar goes: icons alone. Its height is UIKit's (62 pt, its tabs 54), the same with or without labels (nav/systemBar.ts).
 * - The bar's items are the dock (Manage apps, the sidebar's pencil; the same record SyloNav reads), at most five on a phone, so UIKit never adds a More
 *   tab, and after them the slot: the app not docked opened last (nav/systemBar.ts `systemBarItems`). UIKit can't show a route in front that isn't an item
 *   of its bar, so an app opened from the sidebar or a link (the build's other tabs, Remote, the Hub, a pod app) is drawn there while it is in front, and
 *   kept there after while the dock has room; a full dock lends it its last place only while it is in front. Every other app is a route the bar knows and
 *   does not draw (a hidden trigger, still a route: patches/expo-router@57.0.24.patch). Remote and the build's tabs draw their symbol sets; the Hub and the
 *   pod apps (one route for them all) the pod apps' system symbol. The route in front is read off the shell's own route in the same render the navigator
 *   gets it (`frontRoute`), so an item is never a render behind its route. What the native bar can't do (SyloNav's divider and the long-press Pin / Unpin
 *   / Close menu) lives in Manage apps and the sidebar.
 * - No ☰ here: the bar holds apps only. The sidebar opens from the top left of every page (Main chat's header, a tab's header row in nav/TabHeader.tsx,
 *   an app's own top) and by a swipe on Chat.
 * - Icons: Sylo's own glyphs as custom SF Symbol sets (`xcasset`, from assets/ios-symbols via plugins/withSyloSymbols.js), passed to react-native-screens
 *   by name. Never pass `sf` alongside: expo-router prefers `sf` over `xcasset`.
 * - Tint: accent.text, resolved per trait by UIKit (it also tints the lens glow).
 * - Every tab keeps the canvas behind it (no white flash). Tab content switches never animate; no haptic. Only the system's lens moves.
 * - Never minimises: Chat's composer must not shift. Chat floats 8 above the bar (app/(app)/chat/index.tsx `ON_SYSTEM_BAR`, nav/systemBar.ts `chatBarBottom`).
 * - No tab takes UIKit's automatic scroll insets (`disableAutomaticContentInsets`): every page lays out its own room from the safe area (the header's and
 *   the title's at the top, nav/tab-head.ts; the bar's at the foot, ./TabInsets.tsx). Left on, react-native-screens turns the first scroll view it finds
 *   down a tab's first children to automatic insets, and UIKit added the safe area a second time: a page's title stood a status bar's height (about
 *   60 pt) under the header, and its end as far past the bar (on an iPhone). Whether it found the page's list depended on what
 *   was drawn first (a picture still loading behind the page, or not), so it came and went between phones.
 * - The accessory is always mounted and shown/hidden by the focused app and by what is happening, animated by UIKit.
 * - The badges are counts only (Chat: decisions waiting on you; Tasks: tasks in flight), spoken in the tab's label.
 * - A call docked in the bar takes its place (features/call/CallDock, on the bar's footprint): the system bar steps aside.
 *
 * Dev (any tab route): `?accessory=idle|working|news|needs|undo|sealed|offline` · `&ms=6000` · `?badge=3|dot` (dot: nothing on iOS) · `?minimize=1`
 * · `?autoplay=tabs` · `?rt=1` · `?rm=1` · `?sylo=journal|achievements|computer|routines|customize` · `?iconset=pod|plush|native`
 */

import { t } from "@lingui/core/macro";
import { router, useGlobalSearchParams, useRoute } from "expo-router";
import { NativeTabs } from "expo-router/unstable-native-tabs";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { DynamicColorIOS, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { colors, setA11yOverride, useTheme } from "@/design";
import { HUB_HREF } from "@/features/apps/hub";
import { useNavIsCall } from "@/features/call/dock";
import { SideDrawer } from "@/features/sidechats/SideDrawer";
import { openYourSylo } from "@/features/sylo/open";
import { sectionAlias } from "@/features/sylo/section";
import { PresenceAccessory } from "@/nav/accessory/PresenceAccessory";
import { applyAccessoryDev, useAccessoryShown, useChatBadge, useShell, useTasksBadge } from "@/nav/accessory/store";
import { useBarYielded } from "@/nav/bar-yield";
import { seedSystemBarInset, useBarInset } from "@/nav/barInset";
import { setNavGlyphSet, useTabXcasset } from "@/nav/glyphSet";
import { MoreMenu } from "@/nav/MoreMenu";
import { MORE_SYMBOL, menuSymbol, moreAnchor, moreApps } from "@/nav/more-menu";
import { SELECTED_GRADIENT_IN_BINARY } from "@/nav/selectedInk";
import {
  firstShellSeen,
  frontRoute,
  type ShellRoute,
  type ShellSeen,
  SYSTEM_BAR,
  seeShellRoute,
  surestFront,
  systemAccessoryHidden,
  systemBadge,
  systemBarItems,
  systemBarRow,
  systemBarScheme,
  tabOrder,
} from "@/nav/systemBar";
import { badgeFor, spokenTab } from "@/nav/tab-badge";
import { POD_SEGMENT, POD_SYMBOL } from "@/nav/tab-table";
import { type AppId, type AppSpec, appSpec, isPodApp, type PageSpec, TABS, type TabSpec, tabById } from "@/nav/tabs";
import { useUrlTab } from "@/nav/url-tab";
import { APPS, PAGES, usePlacement } from "@/nav/use-apps";
import { useTabs } from "@/nav/use-tabs";
import { RELEASE } from "@/release";

// why accent.text (not accent.solid): the lens glow is small, and accent.solid light is ~4.3:1 on white
const TINT = DynamicColorIOS({ light: colors.light.accent.text, dark: colors.dark.accent.text });

/** The routes the bar has a trigger for: the build's apps, Remote once the build ships it, the Hub where the build has one. */
const ROUTES: readonly AppSpec[] = [...APPS.map(tabById), ...PAGES.map((id) => appSpec(id)), ...(HUB_HREF !== null ? [appSpec("hub")] : [])];
/** Their route names, and the pod apps' one route where the build has them: what the navigator can have in front. */
const ROUTE_NAMES: ReadonlySet<string> = new Set([...ROUTES.map((s) => s.segment), ...(RELEASE.podBundles ? [POD_SEGMENT] : [])]);
/** The apps those routes are (the pod apps aside). */
const KNOWN: ReadonlySet<AppId> = new Set(ROUTES.map((s) => s.id));

/** Remote's symbols (assets/ios-symbols): the page app's spec carries none, since only the system bar draws it from the catalog. */
const REMOTE_XCASSET = { default: "sylo.remote.fill", selected: SELECTED_GRADIENT_IN_BINARY ? "sylo.remote.selected" : "sylo.remote.fill" };

/** What the system bar can draw as an item: the build's apps (each has a symbol set) and Remote once added; null for an app it can't (a pod app, a Hub tool). */
function barItem(spec: AppSpec): TabSpec | PageSpec | null {
  if ((APPS as readonly AppId[]).includes(spec.id)) return spec as TabSpec;
  return spec.id === "remote" && PAGES.includes("remote") ? (spec as PageSpec) : null;
}

/** A tab's two icons as react-native-screens takes asset-catalog names (a tab's two icons must be the same kind). */
function tabIcons(names: { default: string; selected: string }) {
  return { icon: { type: "xcasset" as const, name: names.default }, selectedIcon: { type: "xcasset" as const, name: names.selected } };
}

/** `children`: what the shell does as the app opens on every platform (app/(app)/_layout.tsx ShellOpen: the feed's open update, the pod apps' sync). */
export function NativeShell({ children }: { children?: ReactNode }) {
  return (
    // side chats (release.ts): the sidebar lives under the app; ☰ slides the whole app aside
    <SideDrawer>
      {children}
      <NativeBar />
    </SideDrawer>
  );
}

function NativeBar() {
  const callNav = useNavIsCall();
  // an app with its own bottom navigation is on show (./bar-yield.ts, bundle rule 48): the system bar stands aside for it, as for a call
  const yielded = useBarYielded();
  const theme = useTheme();
  // the dock, in the person's order: the bar's items are the apps of it the system bar can draw, at most five
  const dock = useTabs();
  const docked = useMemo(
    () =>
      dock
        .map(barItem)
        .filter((s) => s !== null)
        .slice(0, SYSTEM_BAR.maxTabs),
    [dock],
  );
  // the URL's app; with Settings (or Your Sylo's sheet) over the app it says none, and the app it last was holds
  const shown = useUrlTab();
  const [last, setLast] = useState(shown);
  if (shown !== null && shown !== last) setLast(shown);
  const tab = shown ?? last;
  // the route in front, as the navigator has it in this render; the slot (the app not docked opened last) is kept between renders
  const route = useRoute() as ShellRoute;
  // the address's app, as a route: what answers an ask from outside the shell, and the route in front whenever none is pending. A route in front the items
  // leave out is drawn as a sixth, and UIKit turns that into its own More tab and page (systemBar.ts seeShellRoute, surestFront)
  const address = tab === null ? null : isPodApp(tab) ? POD_SEGMENT : appSpec(tab).segment;
  const [seen, setSeen] = useState<ShellSeen>(() => firstShellSeen(route, address));
  const now = seeShellRoute(seen, route, address);
  if (now !== seen) setSeen(now);
  const front = surestFront(frontRoute(route, now.asked, ROUTE_NAMES), address, ROUTE_NAMES);
  const [held, setHeld] = useState<string | null>(null);
  const bar = systemBarItems(
    docked.map((s) => s.segment),
    front,
    held,
  );
  if (bar.slot !== held) setHeld(bar.slot);
  // More (nav/more-menu.ts): the last spot while an app that isn't docked has it on a full dock. A tap on it opens our menu of the apps the bar is not
  // showing; the menu closes when the route in front changes (one of its rows was taken, or a link came in)
  const [moreOpen, setMoreOpen] = useState<string | null>(null);
  if (moreOpen !== null && moreOpen !== bar.more) setMoreOpen(null);
  const placement = usePlacement();
  const { width, height } = useWindowDimensions();
  const windowInsets = useSafeAreaInsets();
  const barInset = useBarInset();
  // the pod app the one `apps` route last showed, for its item's spoken name
  const [pod, setPod] = useState<AppId | null>(null);
  if (tab !== null && isPodApp(tab) && tab !== pod) setPod(tab);
  const params = useGlobalSearchParams<{
    accessory?: string;
    badge?: string;
    ms?: string;
    minimize?: string;
    autoplay?: string;
    iconset?: string;
    rt?: string;
    rm?: string;
    sylo?: string;
  }>();
  const chatBadge = useChatBadge();
  const tasksBadge = useTasksBadge();
  // dev `?iconset=`: read before the first render, so UIKit builds the bar with the right images (changing an item right after mount truncates titles, rn-screens #4749)
  useState(() => (__DEV__ ? setNavGlyphSet(params.iconset) : undefined));
  const tabXcasset = useTabXcasset();
  const xcasset = (spec: TabSpec | PageSpec) => (spec.id === "remote" ? REMOTE_XCASSET : tabXcasset(spec as TabSpec));
  // why after first layout: a tab item changing right after mount truncates titles (rn-screens #4749)
  const [laidOut, setLaidOut] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setLaidOut(true), 0);
    return () => clearTimeout(timer);
  }, []);

  // before the first paint: the sidebar's Main chat row and anything that follows the focused app read it from this store; and our bottom chrome lines up
  // on the system bar's edges from the first frame (nav/barInset.ts)
  useLayoutEffect(() => {
    seedSystemBarInset();
  }, []);
  useLayoutEffect(() => {
    useShell.getState().setTab(tab);
  }, [tab]);

  // an app this build doesn't have (a stale link): the bar knows no route for it, so Chat takes its place, as on Android and the web
  useEffect(() => {
    if (shown !== null && !isPodApp(shown) && !KNOWN.has(shown)) router.replace("/chat");
  }, [shown]);

  // dev controls: applied once, from the launch route
  useEffect(() => {
    if (!__DEV__) return;
    applyAccessoryDev(params.accessory, params.badge, params.ms ? Number(params.ms) : undefined);
    if (params.rt === "1") setA11yOverride({ reduceTransparency: true });
    if (params.rm === "1") setA11yOverride({ reduceMotion: true });
    const section = sectionAlias(params.sylo);
    if (section) {
      const timer = setTimeout(() => openYourSylo({ section }), 900);
      return () => clearTimeout(timer);
    }
    if (params.autoplay !== "tabs") return;
    const walk = [...TABS.map((s) => s.href), TABS[0].href];
    const timers = walk.map((href, i) => setTimeout(() => router.navigate(href), 2000 + i * 1400));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the app in front as this render has it (the store's tab is written after it: read from there, every switch drew the bar and its tabs twice)
  const active = useAccessoryShown(tab);
  const accessoryHidden = systemAccessoryHidden({ laidOut, tabTakesIt: tab !== null && appSpec(tab).accessory, active });
  const minimize = __DEV__ && params.minimize === "1" ? "onScrollDown" : "never";
  const counts = { chat: systemBadge(chatBadge, laidOut), tasks: systemBadge(tasksBadge, laidOut) };
  const colorScheme = systemBarScheme(laidOut, theme.preference, theme.scheme);
  const drawn = new Set(bar.items);
  // the docked apps first, in order, then every other route the bar knows: the same order whichever app has the slot (systemBar.ts tabOrder)
  const order = useMemo(
    () =>
      tabOrder(
        docked.map((s) => s.segment),
        ROUTE_NAMES,
      ),
    [docked],
  );
  const bySegment = new Map(ROUTES.map((spec) => [spec.segment, spec]));
  // a build tab or Remote: its symbol set; the Hub and the pod apps have none
  const symbolSet = (spec: AppSpec) => ((APPS as readonly AppId[]).includes(spec.id) || spec.id === "remote" ? xcasset(spec as TabSpec | PageSpec) : null);

  // the menu's rows: the docked app whose place the app in front took, then the sidebar's apps, each opened as the sidebar opens it
  const moreRows =
    bar.more === null
      ? []
      : moreApps({ docked: dock.map((s) => s.id), drawn: docked.filter((s) => drawn.has(s.segment)).map((s) => s.id), sidebar: placement.sidebar, front: tab });
  const moreItems = moreRows.map((id) => {
    const spec = appSpec(id);
    return { key: id, label: spec.label, icon: menuSymbol(id, POD_SYMBOL), onPress: () => router.navigate(spec.href) };
  });

  return (
    <View style={styles.fill}>
      {moreOpen !== null && moreItems.length > 0 ? (
        <MoreMenu
          anchor={moreAnchor(systemBarRow({ safeBottom: windowInsets.bottom, width, inset: barInset }), height, bar.items.length)}
          label={t`More`}
          items={moreItems}
          onClose={() => setMoreOpen(null)}
        />
      ) : null}
      <NativeTabs
        tintColor={TINT}
        // a press on the More spot (the app in front, so UIKit reports it as a tab pressed again and switches nothing) opens the menu instead
        screenListeners={({ route }) => ({ tabPress: () => (route.name === bar.more ? setMoreOpen(route.name) : undefined) })}
        minimizeBehavior={minimize}
        // a call docked in the bar takes its place (features/call/CallDock): the system bar steps aside
        hidden={callNav || yielded}
        // Theme: follow the app's resolved scheme so a forced Light/Dark preference reaches the bar too
        // on the Sylo sky the tabs' own container is clear, as their pages are: left unset, react-native-screens paints it the system background
        // (black in dark mode), which hid the sky behind every tab on an iPhone and left the header's sky-drawn fade as a band over the black
        unstable_nativeProps={{
          colorScheme,
          ...(theme.sky ? { nativeContainerStyle: { backgroundColor: "transparent" } } : null),
          ios: { bottomAccessoryHidden: accessoryHidden },
        }}
      >
        {/* only a build that has the accessory mounts it (release.ts): without the child UIKit is given none, on any tab */}
        {RELEASE.chat.accessory ? (
          <NativeTabs.BottomAccessory>
            <PresenceAccessory />
          </NativeTabs.BottomAccessory>
        ) : null}
        {order.map((name) => {
          const spec = name === POD_SEGMENT ? (pod !== null ? appSpec(pod) : null) : (bySegment.get(name) ?? null);
          if (name === bar.more)
            return (
              // More: the app in front, drawn as the three dots, lit. A press on it switches nothing (it is in front already) and is told to
              // `screenListeners` above, which opens the menu. `disabled` and the two `disable…` props: the press must not select, pop or scroll the app under it
              <NativeTabs.Trigger
                key={name}
                name={name}
                hidden={false}
                disabled
                disablePopToTop
                disableScrollToTop
                disableAutomaticContentInsets
                accessibilityLabel={spec ? `${t`More`}, ${spec.a11yLabel}` : t`More`}
                contentStyle={{ backgroundColor: theme.colors.bg.canvas }}
              >
                <NativeTabs.Trigger.Icon sf={MORE_SYMBOL} />
                <NativeTabs.Trigger.Label hidden>{t`More`}</NativeTabs.Trigger.Label>
              </NativeTabs.Trigger>
            );
          const names = spec !== null ? symbolSet(spec) : null;
          if (spec === null || names === null)
            return (
              // the Hub and the pod apps (`/apps/a-<id>`, the stack in apps/_layout): the pod apps' system symbol
              <NativeTabs.Trigger
                key={name}
                name={name}
                hidden={!drawn.has(name)}
                accessibilityLabel={spec?.a11yLabel}
                contentStyle={{ backgroundColor: theme.colors.bg.canvas }}
                disableAutomaticContentInsets
              >
                <NativeTabs.Trigger.Icon sf={POD_SYMBOL} />
                <NativeTabs.Trigger.Label hidden>{spec?.label ?? ""}</NativeTabs.Trigger.Label>
              </NativeTabs.Trigger>
            );
          const count = badgeFor(spec.badge, counts);
          return (
            <NativeTabs.Trigger
              key={name}
              name={name}
              hidden={!drawn.has(name)}
              accessibilityLabel={spokenTab(spec.a11yLabel, spec.badge, count)}
              contentStyle={{ backgroundColor: theme.colors.bg.canvas }}
              disableAutomaticContentInsets
              // The icons by name, straight to the system: this expo-router hands an `xcasset` to react-native-screens as an image to load from a URL,
              // which finds no symbol set and draws nothing; react-native-screens itself takes an asset-catalog name.
              unstable_nativeProps={{ ios: tabIcons(names) }}
            >
              <NativeTabs.Trigger.Icon xcasset={names} />
              {/* icon-only: the words stay as the tab's name for VoiceOver, they just aren't drawn */}
              <NativeTabs.Trigger.Label hidden>{spec.label}</NativeTabs.Trigger.Label>
              {/* why children only when shown: expo-router sets badgeValue from any truthy child, even when hidden */}
              {spec.badge !== null ? <NativeTabs.Trigger.Badge hidden={count === null}>{count ?? undefined}</NativeTabs.Trigger.Badge> : null}
            </NativeTabs.Trigger>
          );
        })}
      </NativeTabs>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
