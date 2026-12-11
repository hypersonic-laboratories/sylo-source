/**
 * Manage apps' geometry, as arithmetic (compute, don't measure): where each group's heading, card and rows sit in the list, and where a dragged
 * row lands for the place its finger is over. Every row has one height, so nothing is measured and nothing is a frame late. Pure, so
 * the drop is tested as it is.
 *
 *   TAB BAR                      ← head   (HEAD_H)
 *   ┌ Main chat   Always first ┐ ← card   (one ROW_H per app, or one for "drop here" when the group is empty)
 *   │ Remote                   │
 *   └──────────────────────────┘
 *   SIDEBAR                      ← the next head, GAP below
 */
import { type AppId, GROUPS, type Group, type Placement, place } from "../../nav/apps";

export const ROW_H = 52;
export const HEAD_H = 38;
export const GAP = 8;

export type Frame = { top: number; height: number };
export type ManageLayout = {
  /** Each group's heading line (its top). */
  head: Record<Group, number>;
  /** Each group's card. */
  card: Record<Group, Frame>;
  /** Each app's row top. */
  row: Partial<Record<AppId, number>>;
  /** The whole list's height. */
  height: number;
};

export function layoutOf(p: Placement, rowH = ROW_H): ManageLayout {
  const head = {} as Record<Group, number>;
  const card = {} as Record<Group, Frame>;
  const row: Partial<Record<AppId, number>> = {};
  let y = 0;
  for (const g of GROUPS) {
    head[g] = y;
    const top = y + HEAD_H;
    // an empty group keeps one row's room, so there is somewhere to drop
    const height = Math.max(p[g].length, 1) * rowH;
    card[g] = { top, height };
    p[g].forEach((id, i) => {
      row[id] = top + i * rowH;
    });
    y = top + height + GAP;
  }
  return { head, card, row, height: y - GAP };
}

/** Where a row dragged to the vertical place `y` (the middle of the dragged row, in list points) would land, and what a full bar gives up for it. */
export type Drop = {
  group: Group;
  /** The place in the group as it ends up. */
  at: number;
  /** The app a full tab bar sends to the sidebar. */
  displaced: AppId | null;
  /** Where the insertion line is drawn (list points); null when a swap is shown on the displaced row instead. */
  line: number | null;
  placement: Placement;
};

export function dropAt(apps: readonly AppId[], p: Placement, layout: ManageLayout, id: AppId, y: number, rowH = ROW_H): Drop {
  // the group whose card (and the half gap after it) the finger is in; below the last, the last
  const group = GROUPS.find((g) => y < layout.card[g].top + layout.card[g].height + GAP / 2) ?? "hidden";
  const others = p[group].filter((other) => other !== id);
  const asked = others.filter((other) => (layout.row[other] ?? 0) + rowH / 2 < y).length;
  const moved = place(apps, p, id, group, asked);
  const at = moved.placement[group].indexOf(id);
  if (moved.displaced) return { group, at, displaced: moved.displaced, line: null, placement: moved.placement };
  const final = moved.placement[group].filter((other) => other !== id);
  const last = final[final.length - 1];
  const line = at < final.length ? (layout.row[final[at]] ?? 0) : last === undefined ? layout.card[group].top : (layout.row[last] ?? 0) + rowH;
  return { group, at, displaced: null, line, placement: moved.placement };
}
