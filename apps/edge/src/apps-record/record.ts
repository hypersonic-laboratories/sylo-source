// The person's apps record as the edge keeps it (the client protocol, rules 836 to 842; the apps spec): the apps in their order, the skills they saved and
// the Hub soul in use, sealed in `core` with the time the latest change was taken. The record is the person's content: what is logged of it is a count.
import {
  type AppEntry,
  type AppsRecord,
  DEFAULT_SAVED_SKILLS,
  type HubStatus,
  type KeptApps,
  keptAppsSchema,
  MAX_APPS,
  MAX_SAVED_SKILLS,
  olderView,
  REMOVED_REMEMBERED_MS,
  readKeptApps,
} from "@sylo/protocol/client/apps";
import type { AppsFrame } from "@sylo/protocol/client/frames";

/** The Remote grant that stands, as the Remote entry of the `apps` frame tells it. */
export type RemoteGrantInfo = { readonly on: boolean; readonly seq: number; readonly signer: string };

export { type KeptApps, keptAppsSchema, readKeptApps };

/**
 * A kept record for `record` taken at `at`. Every record written carries the marker that it has been given the default saved skills: a new one got them
 * from `emptyAppsRecord()`, and a person's own change after that stands, so the default is never added again (rule 839). `grants` are the server's own
 * marker of what each Hub tool app asked for when it was added; a device's change leaves them as they were. `shown` is the manifest each person was shown when
 * adding a Hub tool app, and `pins` the version of each that runs, both kept only for the apps the record lists. `pastBar` is the docked apps a connection below `DOCK_MINOR` is not shown docked (rule 837),
 * kept only for apps the record docks, and left out when none: a record with no marker is read as the docked apps past the fifth. `removed` is the apps the
 * person took out and when (`removedAfter`).
 */
export function keptOf(
  record: AppsRecord,
  at: number,
  seeded: readonly string[] = DEFAULT_SAVED_SKILLS,
  grants?: KeptApps["grants"],
  shown?: KeptApps["shown"],
  pins?: KeptApps["pins"],
  pastBar?: readonly string[],
  removed?: KeptApps["removed"],
): KeptApps {
  const listed = (id: string) => record.apps?.some((entry) => entry.app === id) === true;
  const shownKept = Object.fromEntries(Object.entries(shown ?? {}).filter(([id]) => listed(id)));
  const pinsKept = Object.fromEntries(Object.entries(pins ?? {}).filter(([id]) => listed(id)));
  const docked = (id: string) => record.apps?.some((entry) => entry.app === id && entry.place === "tab") === true;
  const pastKept = [...new Set(pastBar ?? [])].filter(docked);
  return {
    ...(pastKept.length === 0 ? {} : { pastBar: pastKept }),
    seeded: [...new Set([...seeded, ...DEFAULT_SAVED_SKILLS])],
    ...(grants === undefined || Object.keys(grants).length === 0 ? {} : { grants }),
    ...(Object.keys(shownKept).length === 0 ? {} : { shown: shownKept }),
    ...(Object.keys(pinsKept).length === 0 ? {} : { pins: pinsKept }),
    ...(removed === undefined || Object.keys(removed).length === 0 ? {} : { removed: { ...removed } }),
    v: 1,
    ...(record.apps === undefined ? {} : { apps: record.apps.map((entry) => ({ ...entry })) }),
    saved: [...record.saved],
    ...(record.soul === undefined ? {} : { soul: { ...record.soul } }),
    at,
  };
}

/**
 * What the person has removed and when, after a change from `was` to `now` made at `at`: what was listed and no longer is goes in with `at`, an app listed again is
 * no longer removed, what was removed longer ago than `REMOVED_REMEMBERED_MS` is forgotten, and the most recent `MAX_APPS` stay. It says "removed" as against "never
 * added", which a turn tells the person apart (the apps spec, rule 16).
 */
export function removedAfter(
  removed: Readonly<Record<string, number>> | undefined,
  was: readonly AppEntry[] | undefined,
  now: readonly AppEntry[] | undefined,
  at: number,
): Record<string, number> {
  const listed = new Set((now ?? []).map((entry) => entry.app));
  const dropped = (was ?? []).map((entry) => entry.app).filter((app) => !listed.has(app));
  const all = { ...removed, ...Object.fromEntries(dropped.map((app) => [app, at])) };
  const recent = Object.entries(all)
    .filter(([app, when]) => !listed.has(app) && at - when <= REMOVED_REMEMBERED_MS)
    .sort((one, other) => one[1] - other[1])
    .slice(-MAX_APPS);
  return Object.fromEntries(recent);
}

/**
 * A record kept before the defaults existed, given them once: each default it was not yet given and does not already list goes at the end of `saved`
 * (the person's own choices stay first), if there is room. Undefined when nothing is to change. A person who then removes one keeps it removed, as
 * the marker says it was given.
 */
export function seededFrom(kept: KeptApps): KeptApps | undefined {
  const given = kept.seeded ?? [];
  const missing = DEFAULT_SAVED_SKILLS.filter((id) => !given.includes(id));
  if (missing.length === 0) {
    return undefined;
  }
  const add = missing.filter((id) => !kept.saved.includes(id));
  const saved = [...kept.saved, ...add].slice(0, MAX_SAVED_SKILLS);
  return { ...kept, saved, seeded: [...given, ...missing] };
}

/** The record a kept row holds. */
export function recordOf(kept: KeptApps): AppsRecord {
  return {
    ...(kept.apps === undefined ? {} : { apps: kept.apps }),
    saved: kept.saved,
    ...(kept.soul === undefined ? {} : { soul: kept.soul }),
  };
}

/** The `apps` frame for a kept record (rule 837): the whole record, how the Hub tool apps stand when any is listed, and `at`. */
export function appsFrameOf(kept: KeptApps, hub?: HubStatus, grant?: RemoteGrantInfo): AppsFrame {
  return {
    type: "apps",
    ...(hub === undefined || Object.keys(hub).length === 0 ? {} : { hub: Object.fromEntries(Object.entries(hub).map(([id, each]) => [id, { ...each }])) }),
    ...(kept.apps === undefined
      ? {}
      : { apps: kept.apps.map((entry) => ({ ...entry, ...(entry.app === "remote" && grant !== undefined ? { grant: { ...grant } } : {}) })) }),
    saved: [...kept.saved],
    ...(kept.soul === undefined ? {} : { soul: { ...kept.soul } }),
    at: kept.at,
  };
}

/**
 * The `apps` frame for a connection below `DOCK_MINOR`: the record with the docked apps its marker lists as `sidebar` (rule 837), so the connection reads it
 * and is shown exactly what it sent back, however many places it freed.
 */
export function appsViewOf(kept: KeptApps, hub?: HubStatus, grant?: RemoteGrantInfo): AppsFrame {
  const frame = appsFrameOf(kept, hub, grant);
  return kept.apps === undefined
    ? frame
    : {
        ...frame,
        apps: olderView(kept.apps, kept.pastBar).map((entry) => (entry.app === "remote" && grant !== undefined ? { ...entry, grant: { ...grant } } : entry)),
      };
}

/** A record the schema refused: nothing was kept. */
export class AppsRecordRefused extends Error {
  constructor() {
    super("the store refused the apps record");
    this.name = "AppsRecordRefused";
  }
}

/** Checks the record before it is kept, and returns it as the schema reads it. */
export function checkedApps(record: unknown): KeptApps {
  const read = keptAppsSchema.safeParse(record);
  if (!read.success) {
    throw new AppsRecordRefused();
  }
  return read.data;
}

/**
 * Where the one record is kept. The sealed store implements it for an account (sealed in `core`, in the object's own storage, never in the outbox), the
 * plaintext one for local development. A store keeps only what `keptAppsSchema` accepts and reads back only what it does.
 */
export interface AppsRecordStore {
  /** The record; undefined before a device sets one, and for a row that can't be read. */
  get(): Promise<KeptApps | undefined>;
  /** Keeps `kept`, replacing the record. Throws `AppsRecordRefused` for one the schema refuses, writing nothing. */
  set(kept: KeptApps): Promise<void>;
}
