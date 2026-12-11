/**
 * The dock: the bar's rules as pure functions, so each one is tested as it is. The bar (nav/sylonav) is apps only: the docked apps
 * (the record's `tab` places: Manage apps and the sidebar's edit control order them, the record is the same on every device), and, after a divider, one
 * slot: the most recent app that is not docked.
 *
 *   [ Chat · Ideas · Feed · Tasks · Drive  │  Remote ]          no ☰ on the bar: the sidebar opens from the top left of every page (nav/TabHeader.tsx)
 *   a wide window has no bar: a rail down its left edge draws the same docked apps, a divider and the not-docked ones (railExtras), ☰ at its foot.
 *
 * - A docked app is always on the bar and is never closed, only left. The slot holds the app you opened last that is not docked; opening another
 *   replaces it (the sidebar reaches the rest), and pinning it moves it onto the dock.
 * - Long press (the context menu on the desktop, accessibility actions on a phone) on an icon offers Pin or Unpin, and Close for the slot's app.
 * - Pinning into a full dock takes the last docked app's place (`place` in ./apps.ts sends it to the sidebar). Main chat is never unpinned.
 * - Closing the slot's app lands on the app you were in before, Chat when there is none.
 * - How many apps a dock holds is the window's, not the record's (nav/dock-room.ts): a phone's bar five, the rail beside the page what its height holds
 *   (nav/sylonav/rail-fit.ts). The record lists as many docked apps as the person put there; the dock draws whatever the placement gives it.
 */
import { t } from "@lingui/core/macro";
import { LOCKED } from "./apps";
import type { AppId } from "./tab-table";

/** What a long press offers on an icon. */
export type BarAction = "pin" | "unpin" | "close";

/** The words of each action; the menu and the accessibility actions both read them. */
export function barActionLabel(action: BarAction, appLabel: string): string {
  return action === "pin" ? t`Pin ${appLabel}` : action === "unpin" ? t`Unpin ${appLabel}` : t`Close ${appLabel}`;
}

/** Apps the person cannot pin: the Hub is not one of the record's apps. */
const NOT_PINNABLE: readonly AppId[] = ["hub"];

/** The actions the menu of `id` offers: a docked app Unpin (Main chat none), the slot's app Pin and Close. */
export function barActions(id: AppId, docked: readonly AppId[]): BarAction[] {
  if (docked.includes(id)) return id === LOCKED ? [] : ["unpin"];
  return [...(NOT_PINNABLE.includes(id) ? [] : (["pin"] as const)), "close"];
}

/**
 * The apps the wide window's rail draws after its divider: every installed app that is not docked (the record's sidebar place, in its order), the Hub where
 * the build has one, and the slot's app wherever it came from. The rail's first part is the bar's docked apps, the same list in the same order, so the two
 * never disagree; on a phone the bar shows the slot's app alone after its divider.
 */
export function railExtras(docked: readonly AppId[], sidebar: readonly AppId[], slot: AppId | null, hub: boolean): AppId[] {
  const out: AppId[] = [];
  const add = (id: AppId | null) => {
    if (id !== null && !docked.includes(id) && !out.includes(id)) out.push(id);
  };
  for (const id of sidebar) add(id);
  if (hub) add("hub");
  add(slot);
  return out;
}

/**
 * Whether Main chat's header carries ☰ (its top left, which opens the sidebar). A tab's page has the same button in its header row (nav/TabHeader.tsx), and the bar never holds one:
 * Main chat's is there wherever the window has no rail (a wide window's rail has ☰ at its foot instead), whenever the build has side chats.
 */
export function chatHeaderHasMenu(sideChats: boolean, rail: boolean): boolean {
  return sideChats && !rail;
}

/** What the shell remembers of where the person has been: the slot's app, and the apps they were in, latest first (for Close's landing). */
export type Run = { slot: AppId | null; recent: readonly AppId[] };

export const FRESH: Run = { slot: null, recent: [] };

const RECENT_MAX = 8;

/** The person is in `active` now (`null`: nothing of the shell is, a route over it), given the apps docked. */
export function opened(run: Run, active: AppId | null, docked: readonly AppId[]): Run {
  const slot = run.slot !== null && docked.includes(run.slot) ? null : run.slot;
  if (active === null) return slot === run.slot ? run : { ...run, slot };
  const recent = [active, ...run.recent.filter((id) => id !== active)].slice(0, RECENT_MAX);
  return { slot: docked.includes(active) ? slot : active, recent };
}

/** The slot's app only while the person still has it: an app uninstalled while it was open leaves the bar with it. */
export function heldSlot(slot: AppId | null, apps: readonly AppId[]): AppId | null {
  return slot !== null && apps.includes(slot) ? slot : null;
}

/** The docked apps changed (a pin, an unpin, a record from another device): an app that is docked now has no slot, one that left has none either until opened. */
export function placed(run: Run, docked: readonly AppId[]): Run {
  const slot = run.slot !== null && docked.includes(run.slot) ? null : run.slot;
  return slot === run.slot ? run : { ...run, slot };
}

/** An unpinned app that is the person's active one takes the slot at once, so Unpin on it keeps it in view. */
export function unpinned(run: Run, id: AppId, active: AppId | null): Run {
  return active === id ? { ...run, slot: id } : run;
}

/**
 * Closing `id`, the slot's app: the slot empties; where the person lands when it was the app they were in, else null (they stay where they are).
 * The landing is the app they were in before that is still on the dock or is the slot's, else Main chat.
 */
export function closed(run: Run, id: AppId, active: AppId | null, docked: readonly AppId[]): { run: Run; land: AppId | null } {
  const recent = run.recent.filter((r) => r !== id);
  const next: Run = { slot: run.slot === id ? null : run.slot, recent };
  if (active !== id) return { run: next, land: null };
  const land = recent.find((r) => docked.includes(r)) ?? LOCKED;
  return { run: next, land };
}
