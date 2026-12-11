/**
 * The iOS system tab bar (NativeTabs: UIKit's own UITabBarController, nav/NativeShell.ios.tsx, drawn on an iPhone on iOS 26+: nav/native-tabs.ts)
 * as numbers and rules, so the shell, Chat, the approval dock and the call nav agree on where it is without each measuring it. Pure: no React, no platform, so every rule is tested
 * as it is (./systemBar.test.ts).
 *
 *   const inset = insetFromAccessory(width, windowWidth);   // the accessory's regular copy, laid out (nav/barInset.ts keeps it)
 *   const bottom = chatBarBottom({ safeBottom, windowBottom, measured, remembered, onSystemBar });
 *   const row = systemBarRow({ safeBottom, width, inset });   // the call nav takes the bar's place (features/call/dock.ts)
 *
 * - Height: UIKit's, 62 pt on iOS 26 (its tabs 54), the same with or without labels. Measured on the 26.5 simulator: forcing a compact
 *   vertical size class on the bar, or on its controller, left it at 62 too. So the bar is icons alone (labels hidden, each still the tab's
 *   spoken name) and that is as compact as the system bar goes; the 48 pt SyloNav is Android's and the web's.
 * - It floats 12 pt into the home-indicator inset, and its capsule takes the same side inset as the accessory above it.
 * - At most five tabs: on an iPhone a sixth would put a More tab in the bar (the dock holds five on a phone: nav/dock-room.ts), the slot's app included
 *   (`systemBarItems`: the app in front is always one of them).
 * - Android, the web, an iPad and iOS below 26 draw SyloNav instead (nav/sylonav): Chat's composer then takes the safe area as it is.
 */
import type { ThemePreference } from "../design/theme";
import type { Scheme } from "../design/tokens";
import { spokenTab } from "./tab-badge";
import type { TabSpec } from "./tab-table";

export const SYSTEM_BAR = {
  /** pt: the bar's capsule, iOS 26. */
  height: 62,
  /** pt the bar reaches into the home-indicator inset. */
  overlap: 12,
  /** pt the bar keeps off the screen's bottom edge however small the inset (a home-button iPhone). */
  minBottom: 8,
  /** pt between the capsule and a pill beside it (the call nav's menu, sized like the bar). */
  gap: 9,
  /**
   * pt from the screen edge to the capsule, until the accessory has laid out once (a cold launch straight into Chat, where it is hidden):
   * measured on the iPhone 17 Pro simulator, 21 pt on a 402 pt screen (the bar 360 wide, 31 to 571 px at 1.5x).
   */
  measuredInset: 21,
  /** The most of the window's width a side inset may be (the measured one is 5%): the composer is padded by it on both sides, so a reading past it is the accessory mid-layout, not a bar. */
  maxInsetShare: 0.3,
  /** pt the safe area gains from a tab bar before UIKit has given the real figure (the classic bar's height). */
  standardHeight: 49,
  /** Items an iPhone's tab bar shows before it adds a More tab of its own. */
  maxTabs: 5,
} as const;

/** Whether this many tabs fit the system bar without UIKit adding a More tab (and a bar of one tab is no bar). */
export function fitsSystemBar(tabs: number): boolean {
  return tabs > 1 && tabs <= SYSTEM_BAR.maxTabs;
}

/**
 * The bar's side inset from the accessory's regular copy, which UIKit gives the bar's own edges: (window − its width) / 2, rounded to
 * device pixels at 3x. Null when the width says nothing (not laid out yet, or as wide as the window).
 */
export function insetFromAccessory(width: number, windowWidth: number): number | null {
  if (width <= 0 || width >= windowWidth) return null;
  const inset = Math.round(((windowWidth - width) / 2) * 3) / 3;
  // an accessory still opening, closing or squeezed reports a few points of width: nearly half the window as an inset would leave the composer
  // (padded by it on both sides) almost no width, and the reading would stay until the accessory laid out again
  return inset > windowWidth * SYSTEM_BAR.maxInsetShare ? null : inset;
}

export type ChatBarInput = {
  /** The safe-area bottom Chat sees now (the bar's inset once UIKit has given it). */
  safeBottom: number;
  /** The window's own bottom inset (the home indicator), under any bar. */
  windowBottom: number;
  /** The smallest bar inset seen in this mount, or null before one came. */
  measured: number | null;
  /** The bar inset as last measured on this device, or null on a first launch. */
  remembered: number | null;
  /** Chat sits on the system bar (an iPhone with a tab bar); false elsewhere. */
  onSystemBar: boolean;
};

/**
 * The bottom Chat's composer floats above. Chat opened for the first time from another tab mounts with the window's inset only, so on the
 * system bar the composer drew behind the bar for ~430 ms and the empty state jumped 24 pt when the bar's inset came (caught on a
 * recording; a cold launch could miss it for good). Until the safe area has the bar at all it takes the bar's inset as last measured on this
 * device, else the window's inset plus a standard bar. Once measured, the smallest inset seen wins, so a keyboard or a sheet's larger inset
 * never lifts the composer off the bar.
 */
export function chatBarBottom({ safeBottom, windowBottom, measured, remembered, onSystemBar }: ChatBarInput): number {
  // Off the system bar the shell's bar is JS and Chat's inset is exactly the bar's (the accessory never shows on Chat), so it follows the live value: a smaller
  // one seen once (before the gesture strip or the buttons were read, a resume, a rotation) would stick as the floor and leave the composer over the bar.
  if (!onSystemBar) return safeBottom;
  const floor = safeBottom <= windowBottom ? (remembered ?? windowBottom + SYSTEM_BAR.standardHeight) : 0;
  const seen = Math.max(safeBottom, floor);
  return measured === null ? seen : Math.min(measured, seen);
}

/** What the system bar draws, by route name: its items in order, and the slot's app (the one not docked opened last), which the shell keeps between renders. */
export type SystemBarItems = {
  items: string[];
  slot: string | null;
  /** The item drawn as More: the slot's app while it has a docked app's place (a full dock, the app in front). Null otherwise. nav/more-menu.ts. */
  more: string | null;
};

/**
 * The system bar's items. UIKit can only show the route in front as an item of its bar (a hidden one in front threw in dev and showed the first tab in
 * production), so an app that isn't docked (Remote, the Hub, a pod app, a tab in the sidebar) takes the slot, after the docked ones, as SyloNav's slot does.
 * `docked`: the docked apps the bar can draw, in the person's order; `front`: the route in front (null when unknown); `held`: the slot's app before.
 *
 * - The slot holds the app not docked opened last, so going back to a docked app keeps the bar as it is (a change of items rebuilds UIKit's bar and its tabs).
 * - At most five, or UIKit adds a More tab: with a full dock the slot borrows the last docked app's place only while its app is in front, and gives it back
 *   when you leave it. While it has it, that item is `more`: drawn as More, and a tap on it opens the menu of the apps the bar is not showing.
 */
export function systemBarItems(docked: readonly string[], front: string | null, held: string | null): SystemBarItems {
  const bar = docked.slice(0, SYSTEM_BAR.maxTabs);
  const slot = front !== null && !bar.includes(front) ? front : held !== null && !bar.includes(held) ? held : null;
  if (slot === null) return { items: bar, slot, more: null };
  if (bar.length < SYSTEM_BAR.maxTabs) return { items: [...bar, slot], slot, more: null };
  return slot === front ? { items: [...bar.slice(0, SYSTEM_BAR.maxTabs - 1), slot], slot, more: slot } : { items: bar, slot, more: null };
}

/**
 * The order the shell hands the system bar its routes in: the docked apps the bar can draw, in the person's order, then every other route it knows. It follows
 * the dock alone, never the app in front: the slot's app always comes after the docked ones (systemBarItems), so the items drawn read in the bar's order
 * whichever app has the slot, and the slot changing hands only shows one route and hides another: no tab moves among UIKit's. The tabs stay mounted
 * through that change (patches/expo-router: build/native-tabs/NativeBottomTabsNavigator.js, no key from the tabs drawn), so a task opened from a Mepedia
 * page in the More spot lands open in Tasks (staging build 11 on an iPhone showed only the list).
 */
export function tabOrder(docked: readonly string[], known: Iterable<string>): string[] {
  const bar = docked.slice(0, SYSTEM_BAR.maxTabs);
  return [...bar, ...[...known].filter((name) => !bar.includes(name))];
}

/**
 * The route in front, made sure of: the navigator's (frontRoute), else the app the address shows when that is a route the bar knows. A route in front that the
 * bar's items leave out is drawn anyway (patches/expo-router: a hidden route in front stays drawn), and with a full dock that is a sixth item, for which UIKit
 * builds its own More tab and page (seen on a phone, Nov 23, opening Sylo Code from the sidebar). With the address to fall back on, the app in front always
 * has the slot and the bar never holds more than five.
 */
export function surestFront(fromNavigator: string | null, fromAddress: string | null, known: ReadonlySet<string>): string | null {
  if (fromNavigator !== null) return fromNavigator;
  return fromAddress !== null && known.has(fromAddress) ? fromAddress : null;
}

/** A navigator state as the shell reads it off its own route: the router's partial state (no index yet: its first route, as the tab router reads it) or the navigator's own. */
export type TabsState = { index?: number; routes?: readonly { name: string }[] };

/** The shell's own route (`useRoute()` in app/(app)/_layout.tsx): the tabs navigator's state, and the screen a navigation from outside the shell asks for. */
export type ShellRoute = { state?: TabsState; params?: object };

/**
 * What the shell has seen of its route: the last params and state, the screen the params asked for that nothing has answered yet, and the address's route
 * when it was asked (`askedOver`), by which the ask is known to be answered.
 */
export type ShellSeen = { params: object | undefined; state: TabsState | undefined; asked: string | null; askedOver?: string | null };

const screenOf = (params: object | undefined): string | null => {
  const screen: unknown = params === undefined ? undefined : Reflect.get(params, "screen");
  return typeof screen === "string" ? screen : null;
};

/** The shell's route as first seen: params that ask for a screen the address doesn't say yet are an ask from the start (a cold launch into a link). */
export function firstShellSeen(route: ShellRoute, address: string | null = null): ShellSeen {
  const screen = screenOf(route.params);
  const asked = screen !== null && screen !== address ? screen : null;
  return { params: route.params, state: route.state, asked, askedOver: asked === null ? null : address };
}

/**
 * The shell's route seen again. A navigation from outside the shell (Settings over it, a link, a sheet that sends you to Chat) asks for its screen in new
 * params; the navigator goes there in the same render, while the address says so only a render later. New params asking for a screen are that ask.
 *
 * An ask is answered, and dropped, as soon as the address says its screen or has moved to another (`address`: the route the address shows now). It used to
 * wait for the navigator's state on the shell's route to change, and the router hands a screen its route WITHOUT that state (useRouteCache), so no ask was
 * ever dropped: after the first navigation from outside (the end of onboarding, an import that opens Chat) the shell took "Chat" for the route in front for
 * good. An app then opened from the sidebar was in front and not among the bar's items, the navigator drew it as a sixth, and UIKit put its own More tab
 * and page in the bar (on a phone: Mepedia opened after an import from another app).
 */
export function seeShellRoute(seen: ShellSeen, route: ShellRoute, address: string | null = null): ShellSeen {
  const paramsNew = route.params !== seen.params;
  if (paramsNew) {
    const screen = screenOf(route.params);
    const asked = screen !== null && screen !== address ? screen : null;
    return { params: route.params, state: route.state, asked, askedOver: asked === null ? null : address };
  }
  if (route.state !== seen.state) return { params: route.params, state: route.state, asked: null, askedOver: null };
  if (seen.asked !== null && (address === seen.asked || address !== (seen.askedOver ?? null))) return { ...seen, asked: null, askedOver: null };
  return seen;
}

/**
 * The route in front of the tabs navigator, as far as the shell's own route says it in the same render the navigator has it: the screen just asked for
 * from outside the shell (a pending ask: `seeShellRoute`), else the navigator's state where the route carries one. Null otherwise, and then the address says
 * it (`surestFront`). The screen the route's params once asked for is NOT read here: params stay on the route for good, so they said "Chat" long after you
 * had left it. Null too for a route `known` has none of (a stale link: the navigator lands on its first route, a docked one).
 */
export function frontRoute(route: ShellRoute, asked: string | null, known: ReadonlySet<string>): string | null {
  const routes = route.state?.routes;
  const name = asked !== null && known.has(asked) ? asked : routes && routes.length > 0 ? routes[route.state?.index ?? 0]?.name : null;
  return name !== undefined && name !== null && known.has(name) ? name : null;
}

/** The row the call nav takes while the call is docked: exactly the system bar's footprint, a capsule and a round menu pill beside it. */
export type SystemBarRow = { side: number; bar: number; circle: number; gap: number; bottom: number; rowW: number };

export function systemBarRow({ safeBottom, width, inset }: { safeBottom: number; width: number; inset: number }): SystemBarRow {
  return {
    side: inset,
    bar: SYSTEM_BAR.height,
    circle: SYSTEM_BAR.height,
    gap: SYSTEM_BAR.gap,
    bottom: Math.max(SYSTEM_BAR.minBottom, safeBottom - SYSTEM_BAR.overlap),
    rowW: width - inset * 2,
  };
}

/**
 * Whether the system accessory is hidden. It is shown only on a tab that takes it, while something is happening (Undo, Needs you, Working,
 * News, Sealed, Offline), and never before the bar's first layout: an accessory present while UIKit first built the bar left a tab
 * without its glass platter (light, cold launch, and every time under Increase Contrast); shown one frame later, under the launch splash,
 * the bar draws whole.
 */
export function systemAccessoryHidden({ laidOut, tabTakesIt, active }: { laidOut: boolean; tabTakesIt: boolean; active: boolean }): boolean {
  return !laidOut || !tabTakesIt || !active;
}

/**
 * A badge as the system bar shows it: a count only (Chat: decisions waiting on you; Tasks: tasks in flight). UIKit draws an empty badge as a full red disc that
 * reads as an alert, and VoiceOver can't hear it, so the dot for a new reply (`""`) shows nothing here: News in the accessory says it.
 * Nothing before the bar's first layout either (a tab item changed right after mount truncates titles, react-native-screens #4749).
 */
export function systemBadge(badge: string | null, laidOut: boolean): string | null {
  return laidOut && badge !== null && badge !== "" ? badge : null;
}

/** A tab's spoken name on the system bar: the badge in words, set with the badge itself. */
export function systemTabLabel(a11yLabel: string, kind: TabSpec["badge"], count: string | null): string {
  return spokenTab(a11yLabel, kind, count);
}

/**
 * The bar's colour scheme. A forced Light or Dark reaches the bar too, but only once it has drawn: re-applying the trait while UIKit was
 * still building the glass left a tab without its platter. "inherit" until then; after that it changes only when the preference does. On the
 * Sylo sky the scheme is the sky's words' tone (light on a bright day, dark from dusk to dawn), so the bar follows it the same way.
 */
export function systemBarScheme(laidOut: boolean, preference: ThemePreference, scheme: Scheme): Scheme | "inherit" {
  return !laidOut || preference === "system" ? "inherit" : scheme;
}
