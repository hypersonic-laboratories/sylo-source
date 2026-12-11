// Whether the drive that holds a home's store has room (the home spec, rules 36 and 47). The runtime can't ask the system what is free, so the agent
// reads it at the runtime's start and with each health check and says `low` or `room` when rule 36's line is crossed. The word is kept in the
// object's own storage, so an object started again in between still knows; it is this computer's, and a package never carries it.

/** What the agent last said of the store's drive: under rule 36's 1 GB free, or not. */
export type DiskSpace = "low" | "room";

export const DISK_SPACES: readonly DiskSpace[] = Object.freeze(["low", "room"] as const);

/** The key the agent's word is kept under, present only while it said `low`. */
export const HOME_DISK_KEY = "home.disk";

/** Whether the agent last said the store's drive is under rule 36's line. */
export function diskLow(kv: SyncKvStorage): boolean {
  return kv.get(HOME_DISK_KEY) === "low";
}

/** Keeps the agent's word. A `room` deletes the mark, which a drive with no room left may still take. */
export function keepDisk(kv: SyncKvStorage, space: DiskSpace): void {
  if (space === "low") {
    kv.put(HOME_DISK_KEY, "low");
  } else {
    kv.delete(HOME_DISK_KEY);
  }
}
