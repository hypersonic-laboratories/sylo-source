/**
 * The tab table: ONE list that iOS
 * (NativeTabs), Android and web (SyloNav on expo-router/ui) all read, so a label, glyph or rule can
 * never drift between platforms.
 *
 *   [ Chat · Today · Things · Drive · Mepedia ]          ← one bar, every tab alike
 *
 *   TABS.map((t) => <NativeTabs.Trigger name={t.segment}>…)     // iOS layout
 *   tabFromSegments(useSegments())                          // which tab is focused ('chat' | … | null)
 *
 * Rules carried by the data:
 * - Order: Chat, Tasks (Things), Feed, Ideas, Mepedia, and the person places them with Manage apps (./apps.ts, read by ./use-apps.ts and ./use-tabs.ts). Search left the bar (it
 *   returns later inside Chat and Library). Its glyph stays in every set (sylo-nav.ts, the review sets), just not in the bar.
 * - Mepedia is a tab like the others: it sits in the capsule on every platform, with no search system
 *   role (UIKit detaches a tab with that role into a circle of its own, which this bar no longer wants).
 * - Glyphs are Sylo's own, one set on every surface (src/design/glyphs/sylo-nav.ts, keyed by tab id).
 *   iOS draws them as custom SF Symbol sets from the asset catalog (`xcasset`), FILLED in both states
 *   (HIG "Prefer filled symbols"): the system lens, platter and selected tint carry
 *   selection, so `xcasset.default === xcasset.selected` on purpose.
 * - Android/web draw the same paths, outlined when idle and filled when selected (SyloNav).
 * - Labels are one word in the system font at the system size (never a custom labelStyle: it breaks
 *   the Large Content Viewer).
 * - Badges only on Chat.
 * - The accessory (presence status) shows on every tab but Chat, where the composer is Ask, and only while something is happening:
 *   Undo, Needs you, Working, News, Sealed, Offline. Idle, it is not drawn. Mepedia keeps it: the live status belongs on a place
 *   you read about yourself, and the rule stays one line ("hidden on Chat").
 *   Only in a build that has the accessory (release.ts `chat.accessory`): while that is off, no tab shows it.
 * - What a build's cut makes of the table (which tabs, a bar or none, each ⌘ digit) is one rule, in
 *   ./tab-table.ts, where the table's data lives too. This build has Chat, Today, Things and Mepedia:
 *   Today on ⌘2, Things on ⌘3, Mepedia on ⌘4.
 */
import { useSegments } from "expo-router";
import { createContext } from "react";

import { RELEASE } from "@/release";

import { ALL_TABS, type AppId, type AppSpec, buildTabs, isPageApp, PAGE_APPS, type PodAppId, podSpec, type TabId, type TabSpec } from "./tab-table";

export type { AppId, AppSpec, HubToolAppId, PageAppId, PageSpec, PodAppId, PodSpec, TabId, TabSpec } from "./tab-table";
export { isPageApp, isPodApp, pageAppAt, routeNameOf, tabIdOfRoute, withFields } from "./tab-table";

const TABLE = buildTabs(ALL_TABS, { tabs: RELEASE.tabs, accessory: RELEASE.chat.accessory });

/**
 * The tabs this build has (release.ts). Every platform's bar reads THIS list, so a hidden tab is gone
 * from iOS, Android and the web at once. With one tab left there is no bar or sidebar at all
 * (`HAS_TAB_BAR`): Chat fills the screen.
 */
export const TABS: readonly TabSpec[] = TABLE.tabs;

/** More than one tab: a bar (iOS), a capsule (Android) or a sidebar (web) is drawn. */
export const HAS_TAB_BAR = TABLE.hasBar;

/** Whether a tab is in this build (a hidden tab's routes redirect to Chat: nav/TabStack). */
export function tabEnabled(id: TabId): boolean {
  return RELEASE.tabs[id];
}

/** Whether a tab's routes open: the tabs of the build, and Drive's pages while they have a way in without a tab (release.ts `libraryRoute`). */
export function tabReachable(id: TabId): boolean {
  return RELEASE.tabs[id] || (id === "library" && RELEASE.libraryRoute);
}

const BY_ID = TABLE.byId;
/** An app by its route folder (`drive` is the `library` tab; the page apps are their own): the navigator and the address speak segments, everything else ids. */
const BY_SEGMENT: Readonly<Record<string, AppSpec>> = Object.fromEntries(
  [...Object.values(BY_ID), ...Object.values(PAGE_APPS)].map((spec) => [spec.segment, spec]),
);

export function tabById(id: TabId): TabSpec {
  return BY_ID[id];
}

/** What the bar and the sidebar's Apps list draw for an app: its tab, or a page app's own entry. */
export function appSpec(id: AppId): AppSpec {
  if (isPageApp(id)) return PAGE_APPS[id];
  return id in BY_ID ? BY_ID[id as TabId] : podSpec(id as PodAppId);
}

/** The focused app from `useSegments()` (e.g. ['(app)', 'today'] -> 'today', ['(app)', 'drive'] -> 'library', ['(app)', 'code', '[id]'] -> 'remote'); null outside the shell. */
export function tabFromSegments(segments: readonly string[]): AppId | null {
  const i = segments.indexOf("(app)");
  const seg = i >= 0 ? segments[i + 1] : undefined;
  return (seg !== undefined && BY_SEGMENT[seg]?.id) || null;
}

/** The tab the app shows, from the URL's segments. */
export function useShownTab(): AppId | null {
  return tabFromSegments(useSegments());
}

/** The tab a screen lives in, given by its tab's stack (nav/TabStack), whatever is focused or over it. */
export const TabContext = createContext<TabId | null>(null);

/**
 * The key a page app's bar claims go under (nav/under-bar.ts): an app with no TabStack of its own (Remote, Hub, a pod app) has no TabContext, so its claims
 * had nowhere to land and its bar kept the live blur whatever the page said. The shell's focused app (`useShell` tab) reads the same key.
 */
export const BarKeyContext = createContext<AppId | null>(null);
