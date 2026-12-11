/**
 * The sidebar's Apps as one ordered list (./AppsList.tsx): the bar's apps, a hairline, the sidebar's. A drop gives the list's new order; these say which
 * app moved and where it now lives. Pure.
 *
 *   keysOf(placement)                     // ["chat", "ideas", "feed", "|", "mepedia"]
 *   movedKey(before, after)               // "feed"
 *   dropOf(after, "feed")                 // { group: "sidebar", at: 0 }
 */
import { LOCKED, type Placement } from "@/nav/apps";

/** The hairline's place in the list's order: the bar's apps come before it, the sidebar's after. */
export const RULE = "|";

export function keysOf(p: Pick<Placement, "tabbar" | "sidebar">): string[] {
  return [...p.tabbar, RULE, ...p.sidebar];
}

/**
 * The app a move took somewhere else: the list reads the same before and after without it. Never the hairline or Main chat, which do not move: where an
 * app passed one of them, the app is the one that moved. Two apps that passed each other are either's move (both give the same order).
 */
export function movedKey(before: readonly string[], after: readonly string[]): string | null {
  const same = (key: string) => {
    const a = before.filter((each) => each !== key);
    const b = after.filter((each) => each !== key);
    return a.length === b.length && a.every((each, i) => each === b[i]);
  };
  if (before.length !== after.length || before.every((each, i) => each === after[i])) return null;
  return before.find((key) => key !== RULE && key !== LOCKED && same(key)) ?? null;
}

/** Where a key lives by its place in `order`: on the bar, at its place among the bar's apps, or in the sidebar, at its place there. */
export function dropOf(order: readonly string[], key: string): { group: "tabbar" | "sidebar"; at: number } {
  const cut = order.indexOf(RULE);
  const at = order.indexOf(key);
  return at < cut ? { group: "tabbar", at } : { group: "sidebar", at: at - cut - 1 };
}
