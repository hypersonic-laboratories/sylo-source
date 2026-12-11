/**
 * Which sessions the person has read on this device, and up to when: the other half of the sidebar's unread dot (`unread` in ./model.ts decides from it). As Sylo RS
 * keeps it: one stamp per session, latest wins, kept in the app's sealed cache (./readStateKept.ts) so it outlives a restart, and a baseline set the first time a list
 * is seen on this device, so that nothing quieter than that counts as unread on a fresh install.
 *
 * A session is read up to its own time (`at`) while it is on screen, and up to the moment it is left, which covers a reply that landed since the last list. Nothing of
 * it leaves the device.
 */
import { create } from "zustand";

/** The most sessions whose stamps are kept, newest first. */
export const KEEP_READ = 400;

export interface ReadState {
  /** When this device first saw a list (ms): sessions quieter than this count as read. 0 until then. */
  readonly baseline: number;
  /** Each session's key to the time it was read up to (ms). */
  readonly read: Readonly<Record<string, number>>;
  /** The first list on this device: what is older counts as read. Once. */
  begin(now: number): void;
  markRead(key: string, at: number): void;
  clear(): void;
}

export interface KeptRead {
  readonly v: 1;
  readonly baseline: number;
  readonly read: Readonly<Record<string, number>>;
}

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

export function isKeptRead(value: unknown): value is KeptRead {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const kept = value as { v?: unknown; baseline?: unknown; read?: unknown };
  if (kept.v !== 1 || !isTime(kept.baseline) || typeof kept.read !== "object" || kept.read === null || Array.isArray(kept.read)) return false;
  return Object.values(kept.read).every(isTime);
}

/** The newest `KEEP_READ` stamps. */
export function boundedRead(read: Readonly<Record<string, number>>): Record<string, number> {
  const entries = Object.entries(read);
  if (entries.length <= KEEP_READ) return { ...read };
  return Object.fromEntries(entries.sort(([, a], [, b]) => b - a).slice(0, KEEP_READ));
}

export const useReadState = create<ReadState>((set, get) => ({
  baseline: 0,
  read: {},
  begin: (now) => {
    if (get().baseline === 0) set({ baseline: now });
  },
  markRead: (key, at) => {
    if (!isTime(at) || (get().read[key] ?? 0) >= at) return;
    set({ read: boundedRead({ ...get().read, [key]: at }) });
  },
  clear: () => set({ baseline: 0, read: {} }),
}));

/** The moment `key` counts as read up to: its own stamp or the baseline, whichever is later; undefined while this device has seen no list. */
export function readAtOf(state: Pick<ReadState, "baseline" | "read">, key: string): number | undefined {
  const at = Math.max(state.read[key] ?? 0, state.baseline);
  return at === 0 ? undefined : at;
}
