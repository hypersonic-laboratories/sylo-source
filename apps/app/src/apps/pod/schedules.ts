/**
 * An app's schedules on this device (client protocol, rule 1094): what the grant sheet says of them in plain words, from the manifest the device verified, and what Allow does about
 * them: after the grant, one routine intent signed for each entry that has a signed form and sent as `app_routine`. A device that cannot sign still has the grant; the app then runs
 * only while Sylo is open and its detail page says so. The update sheet's Update does the same for the schedules it showed, once the new version is here (`shownSchedules`).
 * No card is ever drawn for any of it.
 */

import { plural, t } from "@lingui/core/macro";
import type { AppManifest } from "@sylo/bundle/manifest";
import { entryWhen, intervalMinutes, routineTimes, type ScheduleEntry } from "@sylo/bundle/schedule";
import type { AppGrantFrame } from "@sylo/protocol/client/frames";
import type { UpdateAdd } from "@sylo/protocol/client/pod-bundles";
import { type AppRoutineEntry, appRoutineDrafts } from "@/core/routines/app-routines";
import type { AppRoutineDraft } from "@/core/routines/routine-device";
import { deviceZone } from "@/core/routines/words";

/** A list read aloud: "a, b and c". */
function listWords(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? "";
  const head = items.slice(0, -1).join(", ");
  const last = items[items.length - 1];
  return t`${head} and ${last}`;
}

const dayName = (day: number): string => {
  switch (day) {
    case 1:
      return t`Mon`;
    case 2:
      return t`Tue`;
    case 3:
      return t`Wed`;
    case 4:
      return t`Thu`;
    case 5:
      return t`Fri`;
    case 6:
      return t`Sat`;
    default:
      return t`Sun`;
  }
};

function everyWords(minutes: number): string {
  if (minutes === 60) return t`every hour`;
  if (minutes === 1440) return t`every day`;
  if (minutes % 60 === 0) return plural(minutes / 60, { one: "every # hour", other: "every # hours" });
  return plural(minutes, { one: "every # minute", other: "every # minutes" });
}

/** Weekdays (1 is Monday) as words that follow the times: "on weekdays", "on Mon, Fri". */
export function daysWords(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 7) return t`every day`;
  if (sorted.join() === "1,2,3,4,5") return t`on weekdays`;
  const names = sorted.map(dayName).join(", ");
  return t`on ${names}`;
}

/** One entry as a sentence; a signed form adds that it goes on while the phone is closed. */
function entryWords(entry: ScheduleEntry): string {
  const closed = routineTimes(entry, "UTC") !== undefined;
  const minutes = intervalMinutes(entry);
  let line: string;
  if (minutes !== undefined) {
    const every = everyWords(minutes);
    line = t`Checks ${every}`;
  } else if (!("at" in entry)) {
    return "";
  } else {
    const times = listWords([...entry.at].sort());
    if (entry.days === undefined) line = t`Runs at ${times}`;
    else {
      const days = daysWords(entry.days);
      line = t`Runs at ${times} ${days}`;
    }
  }
  return closed ? t`${line}, also while your phone is closed` : t`${line} while Sylo is open`;
}

/** The plain words for the `background` row of the grant sheet; undefined when the app declares no schedule. */
export function scheduleWords(app: AppManifest["app"]): string | undefined {
  const entries = app.server?.schedule ?? [];
  return entries.length === 0 ? undefined : entries.map(entryWords).join(". ");
}

/** Signs one routine for an app's schedule entry and sends it as `app_routine`; whether it went. */
export type AppRoutineSigner = (app: string, version: number, run: string, draft: AppRoutineDraft) => Promise<boolean>;

/** The part of the chat Allow needs. */
export interface GrantChat {
  appGrant(app: string, version: number, capabilities: readonly string[], folders?: AppGrantFrame["folders"]): boolean;
}

export interface AllowResult {
  /** Whether `app_grant` was sent. */
  readonly granted: boolean;
  /** Each signed-form entry and whether its routine went to your Sylo; empty when the grant was not sent. */
  readonly schedules: readonly { readonly run: string; readonly sent: boolean }[];
}

/** The routines a signed-form entry of an app asks for, signed and sent one by one; an entry the signer cannot sign, or that throws, is left unsent. */
export async function signSchedules(
  sign: AppRoutineSigner | undefined,
  app: { readonly id: string; readonly version: number; readonly manifest: AppManifest; readonly granted: readonly string[] },
  zone: string | undefined = deviceZone(),
): Promise<AllowResult["schedules"]> {
  const entries: AppRoutineEntry[] = zone === undefined ? [] : appRoutineDrafts(app.manifest.app, app.granted, zone);
  const schedules: { run: string; sent: boolean }[] = [];
  for (const entry of entries) {
    const sent = sign === undefined ? false : await sign(app.id, app.version, entry.run, entry.draft).catch(() => false);
    schedules.push({ run: entry.run, sent });
  }
  return schedules;
}

/**
 * `manifest` with only the schedule entries the update sheet listed, each by its function, times and days: what the person's Update may sign. The list is the pod's word and the
 * manifest is what this device verified, so an entry the sheet never showed is not signed for; it runs while Sylo is open, and the app's page says so.
 */
export function shownSchedules(manifest: AppManifest, adds: readonly UpdateAdd[]): AppManifest {
  const { server } = manifest.app;
  if (server === undefined) return manifest;
  const shown = new Set(adds.filter((add) => add.kind === "run").map((add) => `${add.what} ${add.to}`));
  const schedule = (server.schedule ?? []).filter((entry) => shown.has(`${entry.run} ${entryWhen(entry)}`));
  return { ...manifest, app: { ...manifest.app, server: { ...server, schedule } } };
}

/**
 * The whole of Allow: `app_grant` goes at once, and its answer (`granted`) is known now; the app's schedules are then signed and sent, which takes as long as the deposits do
 * (`schedules`). A device that cannot sign leaves the grant standing; nothing is signed for a grant that was not sent.
 */
export function allowApp(
  chat: GrantChat,
  sign: AppRoutineSigner | undefined,
  app: {
    readonly id: string;
    readonly version: number;
    readonly manifest: AppManifest;
    readonly granted: readonly string[];
    readonly folders?: AppGrantFrame["folders"];
  },
  zone: string | undefined = deviceZone(),
): { readonly granted: boolean; readonly schedules: Promise<AllowResult["schedules"]> } {
  if (!chat.appGrant(app.id, app.version, app.granted, app.folders)) return { granted: false, schedules: Promise.resolve([]) };
  return { granted: true, schedules: signSchedules(sign, app, zone) };
}
