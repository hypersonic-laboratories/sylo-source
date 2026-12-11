/**
 * What an installed app's detail page says, as plain data: its capabilities (sensitive first, each with the app's reason and whether the person holds it), the Drive folders a
 * grant is limited to, what is left of a grant when one capability is taken back, and one line for each call in its activity list. Nothing here reads a screen or the pod.
 */

import { t } from "@lingui/core/macro";
import type { AppManifest } from "@sylo/bundle/manifest";
import type { AppActivityFrame, AppGrantFrame, AppGrantsFrame, AppRoutinesFrame } from "@sylo/protocol/client/frames";
import type { DetailCapability } from "@/features/apps-host/AppDetail";
import { sheetCapabilities } from "./index";
import type { Refusal, RefusalEntry } from "./refusals";

type Held = AppGrantsFrame["apps"][number];

/** The app's declared capabilities as the page lists them: sensitive first, then the manifest's order, each with whether it is held and where it is limited. */
const onlyIn = (folders: readonly string[]): string => {
  const list = folders.join(", ");
  return t`Only in ${list}`;
};

export function detailCapabilities(manifest: AppManifest, held: Held | undefined): DetailCapability[] {
  // the sheet's own list (its notes and site chips included), so the page and the sheet say the same of each capability
  return sheetCapabilities(manifest).map((each): DetailCapability => {
    const folders = held?.folders?.find((entry) => entry.capability === each.api)?.folders;
    return { ...each, allowed: held?.capabilities.includes(each.api) === true, ...(folders === undefined ? {} : { scope: onlyIn(folders) }) };
  });
}

/** What `app_grant` carries to take `api` back: the whole set left, and the folders of what is left (the folders go with the capability, never widening another). */
export function withoutCapability(held: Held, api: string): Pick<AppGrantFrame, "capabilities" | "folders"> {
  const capabilities = held.capabilities.filter((each) => each !== api);
  const folders = (held.folders ?? []).filter((entry) => capabilities.includes(entry.capability));
  return { capabilities, ...(folders.length === 0 ? {} : { folders }) };
}

const methodWords = (method: string): string => {
  switch (method) {
    case "kv.get":
      return t`Read a saved setting`;
    case "kv.set":
      return t`Saved a setting`;
    case "files.read":
      return t`Read one of its files`;
    case "files.write":
      return t`Saved a file`;
    case "notify":
      return t`Notified you`;
    default:
      return method;
  }
};

/** One line for a call: the plain words when the method has them, else the method's own name; a refused call says why. Never an argument or a result: the pod keeps none. */
export function activityLine(entry: { readonly at?: number; readonly method: string; readonly ok: boolean; readonly code?: Refusal }): string {
  const words = methodWords(entry.method);
  if (entry.ok) return words;
  if (entry.code === undefined) return t`${words} (didn't go through)`;
  const why = entry.code === "not_granted" ? t`not allowed` : entry.code === "unavailable" ? t`your Sylo didn't answer` : t`too many calls`;
  return t`${words} (${why})`;
}

type Line = AppActivityFrame["items"][number] & { readonly code?: Refusal };

/** How close a refusal this device saw must be to a call the pod listed as failed to be that call. */
const SAME_CALL_MS = 5000;

/** The pod's activity with each failed call given the code this device saw for it, and the refusals the pod never listed (a call it never got) added. Oldest first. */
export function withRefusals(activity: AppActivityFrame["items"], refusals: readonly RefusalEntry[]): Line[] {
  const used = new Set<RefusalEntry>();
  const lines: Line[] = activity.map((entry) => {
    if (entry.ok) return entry;
    const seen = refusals.find((each) => !used.has(each) && each.method === entry.method && Math.abs(each.at - entry.at) <= SAME_CALL_MS);
    if (seen === undefined) return entry;
    used.add(seen);
    return { ...entry, code: seen.code };
  });
  for (const each of refusals) if (!used.has(each)) lines.push({ at: each.at, method: each.method, ok: false, code: each.code });
  return lines.sort((a, b) => a.at - b.at);
}

/** "just now", "5 min ago", "3 h ago", "2 d ago". */
export function agoWords(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return t`just now`;
  if (minutes < 60) return t`${minutes} min ago`;
  if (minutes < 60 * 24) {
    const hours = Math.round(minutes / 60);
    return t`${hours} h ago`;
  }
  const days = Math.round(minutes / (60 * 24));
  return t`${days} d ago`;
}

/** The activity, newest first (the pod lists it oldest first). */
export const newestFirst = <T>(items: readonly T[]): T[] => [...items].reverse();

/** What the detail page says of an app's schedules, and whether it offers to sign them again (client protocol, rule 1094). Undefined when there is nothing to say. */
export interface ScheduleStatus {
  readonly line: string;
  readonly keep: boolean;
}

/**
 * Whether the app's schedules run while the phone is closed: only for an app that was allowed `background` and has entries with a signed form, once the pod has told where each stands.
 * Unsigned ones run while Sylo is open; the button signs them again, except when the pod holds too many routines, which signing cannot help.
 */
export function scheduleStatus(held: AppGrantsFrame["apps"][number] | undefined, routines: AppRoutinesFrame | undefined): ScheduleStatus | undefined {
  if (held === undefined || !held.capabilities.includes("background") || routines === undefined || routines.items.length === 0) return undefined;
  if (routines.items.every((each) => each.state === "kept")) return { line: t`Keeps running while your phone is closed`, keep: false };
  if (routines.items.some((each) => each.state === "full")) return { line: t`Runs while Sylo is open (too many routines)`, keep: false };
  return { line: t`Runs while Sylo is open`, keep: true };
}
