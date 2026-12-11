/** The saved skills (client protocol, rule 839): ids, newest first, none twice, at most MAX_SAVED_SKILLS. */
import { MAX_SAVED_SKILLS } from "@sylo/protocol/client/apps";

/** `saved` with `id` saved: first, and once. At the limit a new one is not added, and none is dropped to make room. */
export function save(saved: readonly string[], id: string): string[] {
  if (!saved.includes(id) && saved.length >= MAX_SAVED_SKILLS) {
    return [...saved];
  }
  return [id, ...saved.filter((each) => each !== id)];
}

/**
 * The list to send when `id` is toggled, or undefined when nothing should be sent: the session does not take the record, or the sync has not brought it. Before the
 * sync `saved` is empty, not the person's list, and a list worked out from it would replace the skills saved on their other devices (rule 837).
 */
export function toggled(saved: readonly string[], id: string, can: { readonly takesApps: boolean; readonly ready: boolean }): string[] | undefined {
  if (!can.takesApps || !can.ready) {
    return undefined;
  }
  const next = saved.includes(id) ? unsave(saved, id) : save(saved, id);
  return next.length === saved.length && next.every((each, i) => each === saved[i]) ? undefined : next;
}

/** `saved` without `id`. */
export function unsave(saved: readonly string[], id: string): string[] {
  return saved.filter((each) => each !== id);
}

/** A routine as Your skills reads it: its name, and the skills it keeps by the name of each (client protocol, rule 841). */
export interface KeepingRoutine {
  readonly title?: string | undefined;
  readonly skills?: readonly { readonly name: string }[] | undefined;
}

/** For each skill a routine keeps, the names of the routines that keep it, in the routines' order. A routine your Sylo has not named is "a routine". */
export function keptByRoutines(routines: readonly KeepingRoutine[], unnamed: string): ReadonlyMap<string, readonly string[]> {
  const kept = new Map<string, string[]>();
  for (const routine of routines) {
    for (const { name } of routine.skills ?? []) {
      const names = kept.get(name) ?? [];
      const by = routine.title ?? unnamed;
      if (!names.includes(by)) {
        names.push(by);
      }
      kept.set(name, names);
    }
  }
  return kept;
}

/** The ids Your skills lists: what the person saved, newest first, then what only a routine keeps, in the order a routine first named it. */
export function yourSkillIds(saved: readonly string[], kept: ReadonlyMap<string, readonly string[]>): string[] {
  return [...saved, ...[...kept.keys()].filter((id) => !saved.includes(id))];
}
