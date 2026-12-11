/**
 * Where the call lives while you use the app: docked in the nav (the call nav, the tab bar's own
 * place) or floating as a card you can drag anywhere. One number says which, and everything between:
 *
 *   dockP   0 docked … 1 floating (the card's shape, place and faces are all read from it)
 *   floatX/floatY   where the floating card rests (top-left), wherever you last let it go
 *   navReveal       how much of the real nav shows under it: 0 while docked, melting as the card nears
 *
 * Shared values made once at module scope, so they outlive the views that read them (the dock unmounts
 * while the call is full screen; the nav's slot lives in the tabs layout). `useCallDock` holds the
 * settled choice (docked or not, the tab menu open or not) for React: the nav hides itself and stops
 * taking touches while the call is docked, and the iOS system tab bar hides with it.
 */
import { Platform, useWindowDimensions } from "react-native";
import { makeMutable } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { create } from "zustand";

import { nav } from "@/design";
import { useShell } from "@/nav/accessory/store";
import { useBarYielded } from "@/nav/bar-yield";
import { useBarInset } from "@/nav/barInset";
import { useSidebar } from "@/nav/frame";
import { useNavBottom } from "@/nav/sylonav/gesture-inset";
import { systemBarRow } from "@/nav/systemBar";
import { HAS_TAB_BAR } from "@/nav/tabs";

import { useCall } from "./store";

export const dockP = makeMutable(0);
export const floatX = makeMutable(-1);
export const floatY = makeMutable(-1);
export const navReveal = makeMutable(1);

type DockStore = {
  /** The call is in the nav (settled), not floating. */
  docked: boolean;
  /** The tab menu above the call nav is open. */
  menu: boolean;
  set: (patch: Partial<Pick<DockStore, "docked" | "menu">>) => void;
};

export const useCallDock = create<DockStore>()((set) => ({ docked: true, menu: false, set: (patch) => set(patch) }));

/** The nav is the call right now (React side): hide the real one and keep it from taking touches. */
export function useNavIsCall(): boolean {
  const active = useCall((s) => s.status !== "idle");
  const docked = useCallDock((s) => s.docked);
  return active && docked;
}

export type Rect = { x: number; y: number; w: number; h: number };

/** The goo's reach: within this gap between the card's foot and the bar, the two join. */
export const DOCK_REACH = 96;

/** The floating card's size. */
export const FLOAT_W = 264;
export const FLOAT_H = 112;

export type DockGeometry = {
  /** The call can dock here: a phone layout with a tab bar (the web beside its sidebar floats only). */
  canDock: boolean;
  /** The nav's capsule: the call nav takes exactly its place. */
  dock: Rect;
  /** The call nav's menu pill, at the row's trailing end. */
  pill: Rect;
  width: number;
  height: number;
  /** Where the floating card may rest (top-left corner). */
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
};

/**
 * The nav's own geometry, computed the way the nav computes it (never measured).
 * The call nav takes the bar's place, as a capsule and a menu pill beside it: SyloNav's row (layout.ts, nav tokens), or on an iPhone on iOS 26+ the system
 * tab bar's footprint (62 tall, its measured edges: nav/systemBar.ts systemBarRow). The native shell is what reports a bar inset (nav/barInset.ts), so a
 * reported one is the system bar's.
 */
export function useDockGeometry(): DockGeometry {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const sidebar = useSidebar();
  const system = useShell((s) => s.barInset !== null);
  const barInset = useBarInset();
  const barBottom = useNavBottom();
  const row = system ? systemBarRow({ safeBottom: insets.bottom, width, inset: barInset }) : null;
  const { bar, circle, gap } = row ?? nav;
  const bottom = row?.bottom ?? barBottom;
  const rowW = row?.rowW ?? Math.min(width - barInset * 2, nav.maxRow);
  const rowX = (width - rowW) / 2;
  const capsuleW = rowW - circle - gap;
  const y = height - bottom - bar;
  // an app that draws its own bottom navigation has no bar of ours under it (nav/bar-yield.ts): nothing to dock into, so the call floats, and a docked one
  // lifts (CallDock), never drawn over the app's own tabs
  const yielded = useBarYielded();
  const canDock = HAS_TAB_BAR && !sidebar && !yielded;
  // the floating card rests clear of the status bar, and out of the nav's reach when there's one under
  // it (closer, and the two would join: CallDock's goo); over an app with its own bottom navigation, above where that sits
  const minY = insets.top + (Platform.OS === "web" ? 16 : 8);
  const floor = canDock ? y - DOCK_REACH - 20 : yielded && HAS_TAB_BAR && !sidebar ? y - 20 : height - 24 - insets.bottom;
  const maxY = Math.max(minY, floor - FLOAT_H);
  return {
    canDock,
    dock: { x: rowX, y, w: capsuleW, h: bar },
    pill: { x: rowX + capsuleW + gap, y: y + (bar - circle) / 2, w: circle, h: circle },
    width,
    height,
    minX: 12 + (sidebar ? 0 : insets.left),
    maxX: width - FLOAT_W - 12 - insets.right,
    minY,
    maxY,
  };
}
