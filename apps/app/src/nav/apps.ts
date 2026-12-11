/**
 * Where each app lives: the tab bar (Main chat always first; a phone's holds five, a wide window's rail as many as its height does), the sidebar, or nowhere ("Not shown"). Every app is in exactly one
 * of the three. Pure, so each rule is tested as it is; ./use-apps.ts reads it with the stored choice, and Manage apps
 * (features/apps) and the sidebar's Apps list draw it.
 *
 *   { tabbar: ["chat", "ideas", "feed", "things", "library"], sidebar: ["mepedia"], hidden: [] }
 *
 * The person's record (apps spec, rules 4 to 8; src/apps/record.ts) is one list of `{app, place}` entries; `fromEntries` and `toEntries` here turn it
 * into this shape and back, so a drop or a menu writes the whole record once. The record names the Tasks app "tasks" where the nav's table says "things".
 */
import type { AppEntry, AppPlace } from "@sylo/protocol/client/apps";

import { appById, podAppById } from "../apps/registry";
import { SURFACE, type Surface } from "./surface";
import type { AppId } from "./tab-table";

/** What can be placed: the tabs, and the page apps an added app is (Remote). */
export type { AppId } from "./tab-table";

export type Group = "tabbar" | "sidebar" | "hidden";
export type Placement = {
  tabbar: AppId[];
  sidebar: AppId[];
  hidden: AppId[];
  /** How many of the bar's places the record gives to apps this build doesn't have (spec rule 7 keeps them there); the bar has room for the rest. */
  reserved?: number;
  /** How many apps this window docks (nav/dock-room.ts): what a Pin or a drop may fill the bar to. Absent: a phone's five. */
  room?: number;
  /**
   * The apps the record docks that this window has no room to draw (a phone's bar holds five, the record may hold more for a desktop's rail): they lead the
   * sidebar here, and `toEntries` writes them back as docked unless the person moved them, so a phone never undoes what a desktop docked.
   */
  overflow?: AppId[];
};

export const GROUPS: readonly Group[] = ["tabbar", "sidebar", "hidden"];
/** A phone's tab bar holds five (an iPhone's system bar holds no more before it adds a More tab). A wide window's rail has its own room (nav/dock-room.ts). */
export const TAB_BAR_MAX = 5;
/** Always the bar's first app: never moved, hidden, or dragged. */
export const LOCKED: AppId = "chat";

/**
 * The apps to place: `base` (this build's tabs) and, after them, each of `pages` (the page apps this build ships: Remote) the record lists, then every one of
 * `extra` (the pod apps and Hub tool apps the registry knows, apps/pod-apps.ts). An addable app is in the record only once the person added it, so a page app
 * the record lacks is not an app yet: it is nowhere, not even at the end of the sidebar where `normalize` puts an app it has never met. A registry app is
 * installed, so it is an app whether the record lists it yet or not.
 */
export function appsFor(base: readonly AppId[], pages: readonly AppId[], entries: readonly AppEntry[], extra: readonly AppId[] = []): AppId[] {
  const some = [...base, ...pages.filter((id) => !base.includes(id) && entries.some((entry) => entry.app === recordId(id)))];
  return [...some, ...extra.filter((id, at) => !some.includes(id) && extra.indexOf(id) === at)];
}

/** Built-in apps ship with Sylo (the registry's built-in rows) and are never uninstalled; the others (Remote, pod apps, Hub apps) are installed. */
export function isBuiltIn(id: AppId): boolean {
  return appById(recordId(id))?.kind === "built-in";
}

/** An app with commands and no screen: it can sit only in Not shown. */
export function isToolOnly(id: AppId): boolean {
  return podAppById(id)?.kind === "tool";
}

export function groupOf(p: Placement, id: AppId): Group | null {
  return GROUPS.find((g) => p[g].includes(id)) ?? null;
}

/**
 * `saved` made whole for `apps` (what this build has): Main chat first in the bar, an app in the first group that names it (never twice), ids this
 * build lacks dropped, a bar of more than `room` keeping its first `room` (the rest lead the sidebar, and are named in `overflow`), and an app `saved`
 * has never heard of landing at the end of the sidebar.
 */
export function normalize(apps: readonly AppId[], saved: Partial<Record<Group, readonly string[]>>, room = TAB_BAR_MAX): Placement {
  const known = new Set<string>(apps);
  const seen = new Set<string>();
  const take = (ids: readonly string[] | undefined): AppId[] =>
    (ids ?? []).flatMap((id) => {
      if (!known.has(id) || seen.has(id) || id === LOCKED) return [];
      seen.add(id);
      return [id as AppId];
    });
  const placed = (ids: AppId[]) => ids.filter((id) => !isToolOnly(id));
  const tabbar = take(saved.tabbar);
  const sidebar = take(saved.sidebar);
  const hidden = take(saved.hidden);
  const fresh = apps.filter((id) => id !== LOCKED && !seen.has(id));
  const head: AppId[] = known.has(LOCKED) ? [LOCKED] : [];
  const bar = [...head, ...placed(tabbar)];
  const extra = bar.splice(Math.max(1, room));
  // an app with no screen has no place in the bar or the sidebar, wherever the record put it
  const parked = [...tabbar, ...sidebar, ...fresh].filter(isToolOnly);
  return {
    tabbar: bar,
    sidebar: [...extra, ...placed(sidebar), ...placed(fresh)],
    hidden: [...hidden, ...parked],
    ...(extra.length > 0 ? { overflow: extra } : null),
  };
}

/**
 * Where apps go for someone who never placed them: the order they have (a tab order from before this: `legacy`) with the first five in the tab
 * bar and the rest in the sidebar.
 */
export function defaultPlacement(apps: readonly AppId[], legacy: readonly string[] | null | undefined): Placement {
  const known = new Set<string>(apps);
  const first = (legacy ?? []).filter((id, i, all) => known.has(id) && all.indexOf(id) === i) as AppId[];
  const order = [...first, ...apps.filter((id) => !first.includes(id))].filter((id) => id !== LOCKED);
  const room = TAB_BAR_MAX - (known.has(LOCKED) ? 1 : 0);
  return normalize(apps, { tabbar: order.slice(0, room), sidebar: order.slice(room) });
}

const PLACE: Record<Group, AppPlace> = { tabbar: "tab", sidebar: "sidebar", hidden: "hidden" };
const GROUP: Record<AppPlace, Group> = { tab: "tabbar", sidebar: "sidebar", hidden: "hidden" };
/** The ids the record spells differently from the nav's table. */
const RECORD_ID: Partial<Record<AppId, string>> = { things: "tasks" };

/** The id the record lists `id` under. */
export function recordId(id: AppId): string {
  return RECORD_ID[id] ?? id;
}

/** The app of `apps` the record entry `entry` names, or null for an app this build doesn't have. */
function appOf(apps: readonly AppId[], entry: string): AppId | null {
  return apps.find((id) => recordId(id) === entry) ?? null;
}

/**
 * The record's entries as a placement (what this build has, in the record's order), made whole as `normalize` does, for a window with this `dock`
 * (nav/dock-room.ts): a phone draws five, so a sixth docked app leads its sidebar (`overflow`); a rail draws every docked app, and docks up to its `room`.
 * Entries for apps this build doesn't have take a place of a bar that draws a limited number, and none of a rail's, which cannot draw them.
 */
export function fromEntries(
  apps: readonly AppId[],
  entries: readonly AppEntry[],
  dock: { room: number; draws: number } = { room: TAB_BAR_MAX, draws: TAB_BAR_MAX },
): Placement {
  const by: Record<Group, string[]> = { tabbar: [], sidebar: [], hidden: [] };
  let reserved = 0;
  for (const entry of entries) {
    const id = appOf(apps, entry.app);
    if (id !== null) by[GROUP[entry.place]].push(id);
    else if (entry.place === "tab") reserved += 1;
  }
  const limited = Number.isFinite(dock.draws);
  const held = limited ? reserved : 0;
  const p = normalize(apps, by, dock.draws - held);
  return { ...p, ...(held > 0 ? { reserved: held } : null), ...(dock.room === TAB_BAR_MAX ? null : { room: dock.room }) };
}

/**
 * `p` as record entries, over `prev` (the record as it was): the apps of this build in `p`'s order within each place, tab, sidebar, hidden; an entry
 * for an app this build doesn't have stays in its place at its position among that place's entries (spec rule 7).
 */
export function toEntries(apps: readonly AppId[], p: Placement, prev: readonly AppEntry[]): AppEntry[] {
  // the apps the record docked that this window had no room to draw stay docked, unless the person moved them out of the sidebar's top
  const stayed = (p.overflow ?? []).filter((id) => p.sidebar.includes(id) && !p.tabbar.includes(id));
  const lists: Record<Group, readonly AppId[]> = {
    tabbar: [...p.tabbar, ...stayed],
    sidebar: p.sidebar.filter((id) => !stayed.includes(id)),
    hidden: p.hidden,
  };
  const by = GROUPS.map((g) => {
    const place = PLACE[g];
    const ids = lists[g].map((id) => recordId(id));
    const kept = prev.map((e, at) => ({ e, at })).filter(({ e }) => e.place === place && appOf(apps, e.app) === null);
    const inPlace = prev.filter((e) => e.place === place);
    const out = ids.map((app): AppEntry => ({ app, place }));
    for (const { e } of kept) {
      out.splice(Math.min(inPlace.indexOf(e), out.length), 0, { app: e.app, place });
    }
    return out;
  });
  return by.flat();
}

/** Whether two placements put every app in the same place. */
export function samePlacement(a: Placement, b: Placement): boolean {
  return GROUPS.every((g) => a[g].length === b[g].length && a[g].every((id, i) => id === b[g][i]));
}

export type Move = {
  placement: Placement;
  /** The app a full tab bar sent to the sidebar to make room, for the hint. */
  displaced: AppId | null;
};

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);

/**
 * `id` moved into `to`, at place `at` of the group as it ends up (the end when absent). Main chat does not move. A full tab bar is never
 * refused or grown: the app dropped on a slot takes it, and the app that was there goes to the sidebar, landing where the dragged one came from
 * (the top, when it came from Not shown); with no slot named (the menu) the bar's last app gives way.
 */
export function place(apps: readonly AppId[], p: Placement, id: AppId, to: Group, at?: number): Move {
  const from = groupOf(p, id);
  if (id === LOCKED || from === null || !apps.includes(id)) return { placement: p, displaced: null };
  if (to !== "hidden" && isToolOnly(id)) return { placement: p, displaced: null };
  const fromAt = p[from].indexOf(id);
  const next: Placement = {
    tabbar: [...p.tabbar],
    sidebar: [...p.sidebar],
    hidden: [...p.hidden],
    ...(p.reserved ? { reserved: p.reserved } : null),
    ...(p.room ? { room: p.room } : null),
    ...(p.overflow ? { overflow: [...p.overflow] } : null),
  };
  const room = Math.max(1, (p.room ?? TAB_BAR_MAX) - (p.reserved ?? 0));
  next[from].splice(fromAt, 1);
  const target = next[to];
  if (to === "tabbar") {
    // apps this build lacks hold every place but Main chat's: nothing can join the bar
    if (room <= 1) return { placement: p, displaced: null };
    if (target.length >= room) {
      const slot = at === undefined ? target.length - 1 : clamp(at, 1, target.length - 1);
      const [displaced] = target.splice(slot, 1, id);
      // `from` is never the bar here (it would have room), so the sidebar's list is a different one from the bar's
      next.sidebar.splice(from === "sidebar" ? clamp(fromAt, 0, next.sidebar.length) : 0, 0, displaced);
      return { placement: next, displaced };
    }
    target.splice(at === undefined ? target.length : clamp(at, 1, target.length), 0, id);
    return { placement: next, displaced: null };
  }
  target.splice(at === undefined ? target.length : clamp(at, 0, target.length), 0, id);
  return { placement: next, displaced: null };
}

export type MenuKey = "edit" | "details" | "keys" | "moveUp" | "moveDown" | "toTabbar" | "toSidebar" | "toHidden" | "uninstall";

/**
 * The ⋯ menu of an app in `group`: Edit, Move up and Move down inside its group when `at` (its place and how many the group holds) leaves room (the
 * way to reorder without dragging), where it can go (Move to tab bar, Move to sidebar), Hide, and Uninstall for an installed app only. A pod app with a screen also has
 * Details (what it may use and did), and Keys and sign-ins when `at.keys` says it declares keys. Main chat has no menu at all.
 */
export function menuKeys(id: AppId, group: Group, at?: { index: number; count: number; keys?: boolean }): MenuKey[] {
  if (id === LOCKED) return [];
  // an app with no screen is moved nowhere and has nothing to edit: it can only go
  if (isToolOnly(id)) return isBuiltIn(id) ? [] : ["uninstall"];
  // the bar's first place is Main chat's
  const first = group === "tabbar" ? 1 : 0;
  const pod = podAppById(id)?.kind === "view";
  return [
    "edit",
    ...(pod ? (["details"] as const) : []),
    ...(pod && at?.keys === true ? (["keys"] as const) : []),
    ...(at && at.index > first ? (["moveUp"] as const) : []),
    ...(at && at.index < at.count - 1 ? (["moveDown"] as const) : []),
    ...(group !== "tabbar" ? (["toTabbar"] as const) : []),
    ...(group !== "sidebar" ? (["toSidebar"] as const) : []),
    ...(group !== "hidden" ? (["toHidden"] as const) : []),
    ...(isBuiltIn(id) ? [] : (["uninstall"] as const)),
  ];
}

/** What the bar says after a full dock gave an app up: one short line, in the words of the surface (nav/surface.ts: a tab bar, or a rail). No default: a caller names its surface. */
export function displacedHint(label: string, surface: Surface): string {
  return SURFACE[surface].displaced(label);
}

/**
 * What the sidebar's Apps list shows, on every device: the tab bar's apps first, then a hairline (`rule`: the place in `ids` it goes before, null for
 * none), then the sidebar's. A phone lists the tab bar's apps too: the sidebar is where every app is found at once, and its own group alone is empty by
 * default.
 */
export function sidebarList(p: Placement): { ids: AppId[]; rule: number | null } {
  return { ids: [...p.tabbar, ...p.sidebar], rule: p.tabbar.length > 0 && p.sidebar.length > 0 ? p.tabbar.length : null };
}
