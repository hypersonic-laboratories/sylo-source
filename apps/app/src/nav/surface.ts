/**
 * The words for where an app sits, said for the surface the person is looking at: a phone's window has a tab bar, a wide window has a rail down its edge
 * (nav/sylonav/Rail.web.tsx), and the two hold the same places under different names. The record's two places are the same on both (`tabbar` is the docked
 * apps, `sidebar` the rest); what changes is what the person sees them as: on a phone the docked apps are the tab bar and the rest are in the sidebar, beside the rail
 * the docked apps are the rail's top and the rest are listed below its divider, and there is no tab bar to name.
 *
 * One place for it, so no screen writes its own copy and a sheet on a desktop can never talk about a phone (nav/surface.test.ts reads every string).
 * Pure; `useSurface()` (nav/use-surface.ts) says which one this window is.
 */
import { t } from "@lingui/core/macro";

import type { Group } from "./apps";

export type Surface = "bar" | "rail";

export type SurfaceWords = {
  /** Manage apps' group headings and the line beside each. */
  group: Record<Group, { title: string; caption: string }>;
  /** The docked group's caption once the window's room is known: what it holds (a phone's five, the rail's own, which is what its height allows). */
  dockCaption: (room: number) => string;
  /** Manage apps' ⋯ menu: the two places an app moves to. */
  moveTo: { tabbar: string; sidebar: string };
  /** After a full dock gave an app's place up: one short line (the bar's note, the rail's, Manage apps' hint). */
  displaced: (label: string) => string;
  /** The Hub: where a pinned app ends up, said for an app and for the one it displaced. */
  pin: string;
  pinnedNow: (title: string) => string;
  unpinnedNow: (title: string) => string;
  pinnedMoved: (title: string, other: string) => string;
};

const barWords = (): SurfaceWords => ({
  group: {
    tabbar: { title: t`Tab bar`, caption: t`Main chat stays first` },
    sidebar: { title: t`Sidebar`, caption: t`One tap away` },
    hidden: { title: t`Not shown`, caption: t`Hidden from both` },
  },
  dockCaption: () => t`Main chat stays first`,
  moveTo: { tabbar: t`Move to tab bar`, sidebar: t`Move to sidebar` },
  displaced: (label) => t`The tab bar is full. ${label} moves to your sidebar.`,
  pin: t`Pin to tab bar`,
  pinnedNow: (title) => t`${title} is in your tab bar`,
  unpinnedNow: (title) => t`${title} is in the sidebar`,
  pinnedMoved: (title, other) => t`${title} is in your tab bar. ${other} moved to the sidebar.`,
});

const railWords = (): SurfaceWords => ({
  group: {
    tabbar: { title: t`Rail`, caption: t`Main chat stays first` },
    sidebar: { title: t`Below the divider`, caption: t`Opens from the rail` },
    hidden: { title: t`Not shown`, caption: t`Hidden from the rail` },
  },
  dockCaption: (room) => t`Main chat first, room for ${room}`,
  moveTo: { tabbar: t`Move to rail`, sidebar: t`Move below the divider` },
  displaced: (label) => t`The rail is full. ${label} moves below the divider.`,
  pin: t`Pin to rail`,
  pinnedNow: (title) => t`${title} is on your rail`,
  unpinnedNow: (title) => t`${title} is below the divider`,
  pinnedMoved: (title, other) => t`${title} is on your rail. ${other} moved below the divider.`,
});

/** Getters, so the words are made when a screen draws and follow the language (a record made at import would stay English). */
export const SURFACE: Record<Surface, SurfaceWords> = {
  get bar() {
    return barWords();
  },
  get rail() {
    return railWords();
  },
};

/** Which surface a window is: beside the rail (`rail`: nav/sylonav/layout.ts `hasRail`), or with the tab bar. */
export function surfaceOf(rail: boolean): Surface {
  return rail ? "rail" : "bar";
}
