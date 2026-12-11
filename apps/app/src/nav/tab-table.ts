/**
 * The tab table's data and the rule that cuts it to a build: which tabs it has, in what order, whether there is a bar at all, each tab's ⌘
 * digit, and whether the presence accessory shows over it. Pure (no navigator, no platform), so the rule is tested as it is; ./tabs.ts
 * applies it to this build's release cut and adds the navigator's hooks.
 *
 *   const table = buildTabs(ALL_TABS, { tabs: RELEASE.tabs, accessory: RELEASE.chat.accessory });
 *   table.tabs · table.hasBar
 *
 * - One tab: no bar, no capsule, no sidebar, on any platform. Two or more: a bar, every tab in it alike.
 * - The ⌘ digits follow the bar as this build draws it (the first tab is 1, the next 2), never a tab's place in the full design: with
 *   Chat and Things alone, Things is ⌘2.
 * - The presence accessory shows over a tab only where the design says so AND the build has it (release.ts `chat.accessory`): while it is
 *   off, no tab shows it, on any platform.
 */
import { t } from "@lingui/core/macro";

import { podAppById } from "../apps/registry";
import { SYLO_NAV } from "../design/glyphs/sylo-nav";

/** The tabs in the bar. Every id has a glyph in sylo-nav.ts (which also keeps `search`, unused here). */
export type TabId = "chat" | "feed" | "ideas" | "today" | "things" | "library" | "mepedia";

/**
 * An app the person opens from the bar or the sidebar that is not one of the build's tabs: Remote (an addable app, in the nav only once the person
 * added it) and the Hub (the app store, placed nowhere: the sidebar's row opens it). Each is a route of the same navigator as the tabs, so it draws
 * inside the shell's container (the bar, the sidebar and its safe area) like any app, never over it.
 */
export type PageAppId = "remote" | "hub" | "music";

/** An app of a bundle, made by your Sylo or installed from a link or a file (apps spec, rule 52 keeps `a-` for them). Its screen is the pod app route. */
export type PodAppId = `a-${string}`;

/** A Hub tool app's id: commands and no screen, so it can sit only in Not shown. Branded, as the Hub's ids are free text no union can list. */
export type HubToolAppId = string & { readonly __hubTool: true };

/** Everything the shell holds: the tabs, the page apps, and the pod and Hub tool apps the person has. */
export type AppId = TabId | PageAppId | PodAppId | HubToolAppId;

/** The ids the build itself ships: the ones a table can be written for. */
export type FirstPartyId = TabId | PageAppId;

type Spec<I extends string> = {
  id: I;
  /**
   * The app's route folder under app/(app): what the navigator calls it, what the address starts with and what its trigger is named. Equal to `id`
   * for every app but Drive, whose id stays `library` (an app id is never reused and the person's sidebar record stores it) while its route is `drive`.
   */
  segment: string;
  /** Absolute href (web <a href>, Android triggers, router.navigate): `/<segment>`. */
  href: `/${string}`;
  /** One word, shown under the icon (and spoken, Large Content Viewer). */
  label: string;
  /** iOS: custom symbol-set names in the asset catalog (plugins/withSyloSymbols.js). Filled in both states (see header). */
  xcasset: { default: string; selected: string };
  /** Spoken name (defaults to the label on every platform; kept explicit so copy review sees it). */
  a11yLabel: string;
  /** Which store feeds this tab's badge; null = never badges. */
  badge: "chat" | "tasks" | null;
  /** Whether the bottom accessory (presence) shows while this tab is focused. */
  accessory: boolean;
  /** Web keyboard shortcut: ⌘/Ctrl + this digit: the tab's place in this build's bar, counted from 1 (`buildTabs` sets it). */
  shortcut: string;
};

/** A tab: a route of the tab navigator that the build's cut can hide. */
export type TabSpec = Spec<TabId>;
/** A page app's entry in the bar and the sidebar. */
export type PageSpec = Spec<PageAppId>;
/** What the bar and the sidebar's Apps list draw for an app: a tab or a page app. */
/** A pod app's entry in the bar and the sidebar (nav/tabs.ts `appSpec` makes it from the registry). */
export type PodSpec = Spec<PodAppId | HubToolAppId>;
export type AppSpec = TabSpec | PageSpec | PodSpec;

/** The route of every pod app's screen, one folder with the app's id as its address: `/apps/<id>`. */
export const POD_SEGMENT = "apps";

/** A pod app's screen is the one route `apps/[id]`: the app is the address's `id` (`a-…`), so the bar and the rail can show it selected. */
export function podTabOf(segments: readonly string[], params: Readonly<Record<string, unknown>>): AppId | null {
  const at = segments.indexOf("(app)");
  const id = params.id;
  return at >= 0 && segments[at + 1] === POD_SEGMENT && typeof id === "string" && /^a-[a-z0-9-]+$/u.test(id) ? (id as AppId) : null;
}

/** iOS draws a pod app in the bar with this SF Symbol until a rasterized-symbol path exists; the web and Android draw its glyph. */
export const POD_SYMBOL = "square.grid.2x2";

/** Whether `id` is a pod app or a Hub tool app the registry knows (apps/pod-apps.ts). */
export function isPodApp(id: AppId): id is PodAppId | HubToolAppId {
  return podAppById(id) !== undefined;
}

/** The bar's entry for a pod app, from its registry row; the name it was registered under, or the id when the registry no longer has it. */
export function podSpec(id: PodAppId | HubToolAppId): PodSpec {
  const name = podAppById(id)?.name ?? id;
  return {
    id,
    segment: POD_SEGMENT,
    href: `/${POD_SEGMENT}/${id}`,
    label: name,
    xcasset: { default: POD_SYMBOL, selected: POD_SYMBOL },
    a11yLabel: name,
    badge: null,
    accessory: false,
    shortcut: "",
  };
}

/**
 * The page apps, by id. Not tabs: `ALL_TABS` and the build's cut never see them. Their glyphs are drawn by nav/sylonav/AppGlyph: Code's is Sylo's own
 * (`syloNavGlyphs.remote`; the iOS bar takes its symbol set by name, nav/NativeShell.ios.tsx), the Hub's its HubMark, so `xcasset` stays empty here.
 */
export const PAGE_APPS: Readonly<Record<PageAppId, PageSpec>> = {
  remote: {
    id: "remote",
    segment: "code",
    href: "/code",
    get label() {
      return t`Code`;
    },
    xcasset: { default: "", selected: "" },
    get a11yLabel() {
      return t`Code`;
    },
    badge: null,
    accessory: false,
    shortcut: "",
  },
  music: {
    id: "music",
    segment: "music",
    href: "/music",
    get label() {
      return t`Music`;
    },
    xcasset: { default: "", selected: "" },
    get a11yLabel() {
      return t`Music`;
    },
    badge: null,
    accessory: false,
    shortcut: "",
  },
  hub: {
    id: "hub",
    segment: "hub",
    href: "/hub",
    get label() {
      return t`Hub`;
    },
    xcasset: { default: "", selected: "" },
    get a11yLabel() {
      return t`Hub`;
    },
    badge: null,
    accessory: false,
    shortcut: "",
  },
};

/** Whether `id` is a page app (Remote, the Hub): an app of the shell that is not one of the build's tabs. */
export function isPageApp(id: AppId): id is PageAppId {
  return Object.hasOwn(PAGE_APPS, id);
}

/** The page app whose page `pathname` is (`/code`, `/code/<id>`, `/hub/page`), or null. */
export function pageAppAt(pathname: string): PageAppId | null {
  for (const id of Object.keys(PAGE_APPS) as PageAppId[]) {
    const href = PAGE_APPS[id].href;
    if (pathname === href || pathname.startsWith(`${href}/`)) return id;
  }
  return null;
}

/** Every tab the design has, in the bar's first order (Chat, Tasks, then the rest; the person places them: ./apps.ts): what each is, whichever build shows it. */
export const ALL_TABS: readonly TabSpec[] = [
  {
    id: "chat",
    segment: "chat",
    href: "/chat",
    get label() {
      return t`Chat`;
    },
    xcasset: { default: SYLO_NAV.ios.chat, selected: SYLO_NAV.ios.chat },
    get a11yLabel() {
      return t`Chat`;
    },
    badge: "chat",
    accessory: false,
    shortcut: "1",
  },
  {
    id: "things",
    segment: "things",
    href: "/things",
    // the tab is called Tasks; its route (/things), its glyph and its screens keep the name Things
    get label() {
      return t`Tasks`;
    },
    // the things Sylo keeps track of: a pile of cards, the front one checked off (never a lone
    // checkbox; never a checklist, Reminders)
    xcasset: { default: SYLO_NAV.ios.things, selected: SYLO_NAV.ios.things },
    get a11yLabel() {
      return t`Tasks`;
    },
    badge: "tasks",
    accessory: true,
    shortcut: "2",
  },
  {
    id: "feed",
    segment: "feed",
    href: "/feed",
    get label() {
      return t`Feed`;
    },
    // a rounded page with a column down its left and lines of text beside it: what your Sylo found and wrote for you
    xcasset: { default: SYLO_NAV.ios.feed, selected: SYLO_NAV.ios.feed },
    get a11yLabel() {
      return t`Feed`;
    },
    badge: null,
    accessory: true,
    shortcut: "3",
  },
  {
    id: "ideas",
    segment: "ideas",
    href: "/ideas",
    get label() {
      return t`Ideas`;
    },
    // a light bulb: what your Sylo could do for you, offered one idea at a time
    xcasset: { default: SYLO_NAV.ios.ideas, selected: SYLO_NAV.ios.ideas },
    get a11yLabel() {
      return t`Ideas`;
    },
    badge: null,
    accessory: true,
    shortcut: "4",
  },
  {
    id: "today",
    segment: "today",
    href: "/today",
    get label() {
      return t`Today`;
    },
    // a sunrise, never a plain sun: on Android a sun means the theme toggle
    xcasset: { default: SYLO_NAV.ios.today, selected: SYLO_NAV.ios.today },
    get a11yLabel() {
      return t`Today`;
    },
    badge: null,
    accessory: true,
    shortcut: "5",
  },
  {
    id: "library",
    segment: "drive",
    href: "/drive",
    // the tab is called Drive; its id (the app id, a stored name) stays `library`, its route is /drive and its glyph and screens keep the old name
    get label() {
      return t`Drive`;
    },
    xcasset: { default: SYLO_NAV.ios.library, selected: SYLO_NAV.ios.library },
    get a11yLabel() {
      return t`Drive`;
    },
    badge: null,
    accessory: true,
    shortcut: "6",
  },
  {
    id: "mepedia",
    segment: "mepedia",
    href: "/mepedia",
    get label() {
      return t`Mepedia`;
    },
    // an open book, head on (never a person over a book: Material local_library; never the puzzle globe Wikipedia draws)
    xcasset: { default: SYLO_NAV.ios.mepedia, selected: SYLO_NAV.ios.mepedia },
    get a11yLabel() {
      return t`Mepedia`;
    },
    badge: null,
    accessory: true,
    shortcut: "7",
  },
];

/** The navigator's name for an app's route: its `segment` (Drive's `library` tab is the `drive` route), never its id. What a press on the bar switches to. */
export function routeNameOf(id: AppId): string {
  if (isPodApp(id)) return POD_SEGMENT;
  return (isPageApp(id) ? PAGE_APPS[id] : ALL_TABS.find((t) => t.id === id))?.segment ?? id;
}

/** The id of the tab a navigator route belongs to: a route is named by its folder, so Drive's `drive` is the `library` tab. Anything else is returned as it came. */
export function tabIdOfRoute(name: string): string {
  return ALL_TABS.find((t) => t.segment === name)?.id ?? name;
}

/** What a build's release cut says of its bar (release.ts). */
export type TabCut = {
  /** Which tabs the build has. */
  readonly tabs: Readonly<Record<TabId, boolean>>;
  /** The presence accessory outside Chat (release.ts `chat.accessory`). */
  readonly accessory: boolean;
};

export type TabTable = {
  /** The tabs this build has, in the bar's order. */
  readonly tabs: readonly TabSpec[];
  /** More than one tab: a bar (iOS), a capsule (Android) or a sidebar (web) is drawn. */
  readonly hasBar: boolean;
  /** Every tab the design has, as this build would show it (a hidden one too: its routes redirect, its glyph and label stay nameable). */
  readonly byId: Readonly<Record<TabId, TabSpec>>;
};

/** A copy of a tab with some fields set. A spread would read the words' getters once, at import, and freeze the labels in the language of that moment. */
export function withFields<T extends object>(spec: T, fields: Partial<T>): T {
  const set = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { value, enumerable: true, writable: true, configurable: true }]));
  return Object.create(Object.getPrototypeOf(spec), { ...Object.getOwnPropertyDescriptors(spec), ...set });
}

export function buildTabs(all: readonly TabSpec[], cut: TabCut): TabTable {
  const shown = all.filter((t) => cut.tabs[t.id]);
  const asBuilt = (t: TabSpec): TabSpec => {
    const place = shown.indexOf(t);
    return withFields(t, { accessory: t.accessory && cut.accessory, shortcut: place < 0 ? t.shortcut : String(place + 1) });
  };
  const tabs = shown.map(asBuilt);
  return {
    tabs,
    hasBar: tabs.length > 1,
    byId: Object.fromEntries(all.map((t) => [t.id, asBuilt(t)])) as Record<TabId, TabSpec>,
  };
}

/**
 * Pressing the tab you are on while a page of it is open (`/things/<id>`) goes back to the tab's own page, as the system tab bar does:
 * the address to go to, or null when the tab is already at its own page (or the open route is not one of its pages: Settings over it).
 */
export function rootToPopTo(tabHref: string, pathname: string): string | null {
  return pathname.startsWith(`${tabHref}/`) ? tabHref : null;
}

/**
 * Whether a finger lifting on `to` is a press on that tab. A tap on the tab you are on is one (it goes back to the tab's own page); a drag of the
 * capsule's lens that ends back on the tab you are on changes nothing.
 */
export function tabPressed(to: TabId, current: TabId | null, tapped: boolean): boolean {
  return tapped || to !== current;
}
