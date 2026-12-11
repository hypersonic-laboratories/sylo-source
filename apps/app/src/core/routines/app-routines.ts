// What the grant sheet's Allow signs for an app's schedules (client protocol, rule 1094): one routine for each entry that has a signed form, built from the manifest this device
// verified and nothing the pod said, with the same mapping the pod checks it against. The scopes are `core`, and `files` when the person allowed that.
import type { AppManifest } from "@sylo/bundle/manifest";
import { routineTimes } from "@sylo/bundle/schedule";
import type { AppRoutineDraft } from "./routine-device.ts";

export interface AppRoutineEntry {
  /** The function the entry runs: what `app_routine` names. */
  readonly run: string;
  readonly draft: AppRoutineDraft;
}

/** The routines to sign for `app`, one per schedule entry with a signed form (a `15m` interval has none), in the zone of this device. Empty unless `background` is allowed. */
export function appRoutineDrafts(app: AppManifest["app"], allowed: readonly string[], zone: string): AppRoutineEntry[] {
  if (!allowed.includes("background")) {
    return [];
  }
  const scopes = allowed.includes("files") ? ["core", "files"] : ["core"];
  return (app.server?.schedule ?? []).flatMap((entry): AppRoutineEntry[] => {
    const schedule = routineTimes(entry, zone);
    return schedule === undefined ? [] : [{ run: entry.run, draft: { schedule, scopes } }];
  });
}
