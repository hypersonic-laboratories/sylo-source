/**
 * Sorting the rail by dragging (pure: Rail.web.tsx and ./useRailDrag.web.ts draw and move what this works out). The rail is one column of places: the docked
 * apps, a divider, then the apps below it (the record's sidebar place, in its order, then the Hub and the app opened last, which are not the person's to place).
 *
 *   ◉ Chat        always first: never lifted, and nothing lands above it
 *   ▣ Tasks  ┐
 *   ▣ Feed   ┘   docked: a drop here is the record's tab place, at that index
 *   ──           the divider: drawn while a drag is on even with nothing below it, so a docked app can be dropped under it
 *   ▣ Drive  ┐   below: a drop here is the record's sidebar place, at that index
 *   ▣ Notes  ┘
 *   ▣ Hub        fixed at the end: nothing lands after the person's own apps
 *
 * Where a drop lands is the place whose centre is nearest the lifted app's centre, so a short drag past half a place moves it one place, as a list does.
 */
import { CELL, GAP, RULE, RULE_AIR } from "./rail-fit";

export type Group = "tabbar" | "sidebar";

/** The rail's column, as the person can sort it. */
export interface RailColumn {
  /** The docked apps, in order; the first is Main chat, which stays first. */
  readonly docked: readonly string[];
  /** The apps below the divider that the record places (its sidebar place), in order. */
  readonly below: readonly string[];
  /** The apps after those that the person does not place (the Hub, the app opened last): drawn, never lifted, never landed among. */
  readonly fixed: readonly string[];
}

export interface Landing {
  readonly group: Group;
  /** The index in that group once the lifted app is taken out of where it was. */
  readonly at: number;
}

/** A place in the column: an app, or the divider. */
export type Slot = { readonly kind: "app"; readonly id: string } | { readonly kind: "rule" };

/** How tall a slot is in the column, its air included (the divider's margins; the flex gap is added between slots). */
export function slotHeight(slot: Slot): number {
  return slot.kind === "app" ? CELL : RULE + 2 * RULE_AIR;
}

/** Whether an app can be lifted: one the record places, and never Main chat. */
export function liftable(column: RailColumn, id: string): boolean {
  return (column.docked.includes(id) && column.docked[0] !== id) || column.below.includes(id);
}

/** Where the lifted app starts (its group and index), or null when it can't be lifted. */
export function startOf(column: RailColumn, id: string): Landing | null {
  if (!liftable(column, id)) return null;
  const docked = column.docked.indexOf(id);
  return docked >= 0 ? { group: "tabbar", at: docked } : { group: "sidebar", at: column.below.indexOf(id) };
}

/** The column with `id` at `landing` (it is taken out first), the divider always drawn: what the rail shows while the drag hovers there. */
export function columnAt(column: RailColumn, id: string, landing: Landing): Slot[] {
  const docked = column.docked.filter((x) => x !== id);
  const below = column.below.filter((x) => x !== id);
  if (landing.group === "tabbar") docked.splice(landing.at, 0, id);
  else below.splice(landing.at, 0, id);
  const app = (x: string): Slot => ({ kind: "app", id: x });
  return [...docked.map(app), { kind: "rule" }, ...below.map(app), ...column.fixed.map(app)];
}

/** The column at rest, as drawn: the divider only while something is below it, or while a drag is on. */
export function columnAtRest(column: RailColumn, dragging: boolean): Slot[] {
  const app = (x: string): Slot => ({ kind: "app", id: x });
  const below = [...column.below, ...column.fixed];
  return [...column.docked.map(app), ...(below.length > 0 || dragging ? [{ kind: "rule" } as const] : []), ...below.map(app)];
}

/** Each slot's top in a column whose first slot starts at `top`, the gap between each two. The divider is keyed "rule". */
export function topsOf(slots: readonly Slot[], top = 0): Map<string, number> {
  const out = new Map<string, number>();
  let y = top;
  for (const slot of slots) {
    out.set(slot.kind === "app" ? slot.id : "rule", y + (slot.kind === "rule" ? RULE_AIR : 0));
    y += slotHeight(slot) + GAP;
  }
  return out;
}

/** Every landing the lifted app may take: docked after Main chat (when `tabbarOpen`), and anywhere among the apps below the divider. */
export function landings(column: RailColumn, id: string, tabbarOpen = true): Landing[] {
  const docked = column.docked.filter((x) => x !== id).length;
  const below = column.below.filter((x) => x !== id).length;
  const out: Landing[] = [];
  if (tabbarOpen) for (let at = Math.min(1, docked); at <= docked; at++) out.push({ group: "tabbar", at });
  for (let at = 0; at <= below; at++) out.push({ group: "sidebar", at });
  return out;
}

/**
 * The landing nearest the lifted app: `centre` is its centre in the column (the same frame as `topsOf`'s `top`). Ties go to the earlier place, so a drag that
 * sits exactly between two keeps the one above.
 */
export function landingAt(column: RailColumn, id: string, centre: number, top = 0, tabbarOpen = true): Landing | null {
  let best: { landing: Landing; d: number } | null = null;
  for (const landing of landings(column, id, tabbarOpen)) {
    const y = topsOf(columnAt(column, id, landing), top).get(id);
    if (y === undefined) continue;
    const d = Math.abs(y + CELL / 2 - centre);
    if (best === null || d < best.d) best = { landing, d };
  }
  return best?.landing ?? null;
}

export function sameLanding(a: Landing | null, b: Landing | null): boolean {
  return a === b || (a !== null && b !== null && a.group === b.group && a.at === b.at);
}
