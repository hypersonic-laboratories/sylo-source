/**
 * Which computer the Remote sidebar lists: all of them, or one. The choice only filters the list; it is kept for as long as the app runs and falls back to all
 * when the computer it names is no longer linked.
 */
import { create } from "zustand";

import type { Host, Session } from "./model";
import { type Readiness, readinessOf } from "./readiness";
import type { Standing } from "./setup";

export const ALL = "all";

interface MachinePick {
  readonly pick: string;
}

export const useMachine = create<MachinePick>(() => ({ pick: ALL }));

/** The picker is for choosing among computers: with one linked there is nothing to choose, so the sidebar draws the plain header. */
export const showsPicker = (linked: number): boolean => linked > 1;

export const pickMachine = (pick: string) => useMachine.setState({ pick });

/** One entry of the picker: a computer, how many sessions it lists, and the one state it is in (./readiness.ts). */
export interface Machine {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly readiness: Readiness;
}

export function machinesOf(
  hosts: readonly Host[],
  sessions: readonly Session[],
  standing: Readonly<Record<string, Standing>> = {},
  off: ReadonlySet<string> = new Set(),
): Machine[] {
  return hosts.map((h) => ({
    id: h.id,
    label: h.label,
    count: sessions.filter((s) => s.hostId === h.id).length,
    readiness: readinessOf(h, standing[h.id], sessions, off.has(h.id)),
  }));
}

/** The sessions of the chosen computer; all of them for All or for a computer that is gone. */
export function inMachine<T extends Pick<Session, "hostId">>(list: readonly T[], pick: string, hosts: readonly Host[]): T[] {
  return pick === ALL || !hosts.some((h) => h.id === pick) ? [...list] : list.filter((s) => s.hostId === pick);
}
