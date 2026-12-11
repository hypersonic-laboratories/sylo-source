// The person's apps, the skills they saved and the Hub soul they use (the client protocol, rules 836 to 842; the apps spec). One sealed record holds all
// three, so every device shows the same. This module is the pure part both sides share: the ids, the registry's fixed first-party rows, what a record
// must hold (apps spec, rule 4), Add (rule 8), the merge of an `apps_set` into the kept record (rule 837), and the apps vectors' two operations.
//
// The record is the person's content: it says which apps they use, what they saved and which soul they use. It travels only in `apps_set` and `apps`
// on the person's own connections and sealed in their store; a log line holds at most the count of its entries (rule 838).
import * as z from "zod";
import { type AppUse, appUses } from "./hub-app.ts";

/** The minor that added the apps record, the Hub soul and saved skills, routine skills and Remote (rules 836 to 849). */
export const APPS_MINOR = 85;

/**
 * The minor that added `shown` to `apps_set` (rules 836 and 837, the apps spec's rule 21): the hash of the manifest a person was shown when they added a Hub
 * tool app. A server below it refuses the member, so a client leaves it out there and the app is held with nothing granted.
 */
export const HUB_SHOWN_MINOR = 225;

/**
 * The minor that lets the record hold more than five docked entries (rules 836 and 837, the apps spec's rule 4, item 2): a wide window's rail docks as many as
 * its height holds. Every client built before it refuses the whole `apps` frame, and so the person's apps, saved skills and soul, when a sixth `tab` is in it. A
 * connection below it is sent a view in which the docked apps it is not shown docked are `sidebar` (`olderView`), and a change it writes back keeps what the view
 * hid (`keepDocked`) and is shown exactly what it sent; a client below it never sends more than `BAR_TABS` `tab` entries. It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const DOCK_MINOR = 232;

/**
 * The minor that added `hub` to the `apps` frame (rules 836 and 837): how each Hub tool app of the record stands on the person's Sylo, so a device can say
 * that one is held and offer to update it. A connection below it is sent the frame without the member.
 */
export const HUB_STATUS_MINOR = 234;

/**
 * The minor that added `sparks` to each entry of `hub` (rule 837): the Sparks an app's AI calls cost the person today and in the last 7 UTC days, so a device can
 * say what the app costs. A connection below it is sent the entries without it.
 */
export const HUB_SPEND_MINOR = 238;

/**
 * The minor that added the Hub apps to the week's Sparks (rules 837 and 933): the `apps` row of the `sparks` answer's `breakdown` and `byApp`, each Hub app's share of
 * it, and `sparks.week` of a `hub` entry told as the person's own Sparks week (the window the meter counts), which every connection of `HUB_SPEND_MINOR` or more is given, since the server keeps one figure
 * (it was the last 7 UTC days before). A connection below it is sent the apps' share as `other` and no `byApp`.
 */
export const SPARKS_APPS_MINOR = 261;

/** The most entries the record lists (rule 836). */
export const MAX_APPS = 32;
/** How long an app the person took out is still told from one they never added: 30 days (apps spec, rule 16). Past it the command's own answer is all a request for it gets. */
export const REMOVED_REMEMBERED_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * What a phone's tab bar holds, Main chat included (apps spec, rules 6 and 8). It is a window's limit, not the record's: the record lists as many `tab`
 * entries as the person docked, and each device draws as many as it has room for (a phone five, a wide window's rail as many as its height holds). It is
 * also where Add and a record missing a built-in app stop docking, for a client that has not been told its device's room.
 */
export const BAR_TABS = 5;
/** The most skills the person can have saved (rule 839). */
export const MAX_SAVED_SKILLS = 100;
/** The longest id of a skill or a Hub entry, in code points (rule 836). */
export const MAX_ENTRY_ID = 48;
/** The longest app id, in code points (apps spec, rule 1). */
export const MAX_APP_ID = 24;
/** The most skills a routine card or a listed routine names (rule 841). */
export const MAX_ROUTINE_SKILLS = 8;

/** A name as the commands spec writes one: lower-case words joined by single hyphens, starting with a letter. */
export const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** A body's SHA-256, as 64 lower-case hexadecimal characters (rule 836). */
export const BODY_HASH = /^[0-9a-f]{64}$/;

export const appPlaces = ["tab", "sidebar", "hidden"] as const;
export type AppPlace = (typeof appPlaces)[number];

/** The apps every person has, in the default record's order (apps spec, rule 1). */
export const BUILT_IN_APPS = ["chat", "ideas", "feed", "tasks", "library", "mepedia"] as const;
/** The apps a build can ship that the person adds from the Hub (apps spec, rule 1). */
export const ADDABLE_APPS = ["remote"] as const;
/**
 * The addable apps a build ships whose commands do not join the catalogue by the record alone: Music is offered whether the person added it or not (apps spec,
 * rule 30), so it is not in `ADDABLE_APPS` (which gates a namespace on the record), yet it is a first-party app and never a Hub tool app.
 */
export const OFFERED_APPS = ["music"] as const;

/** One app of the record and where it sits (rule 836). */
export interface AppEntry {
  readonly app: string;
  readonly place: AppPlace;
}

/** The default record (apps spec, rule 1): the built-in apps in this order and place. */
export const DEFAULT_APPS: readonly AppEntry[] = [
  { app: "chat", place: "tab" },
  { app: "ideas", place: "tab" },
  { app: "feed", place: "tab" },
  { app: "tasks", place: "tab" },
  { app: "library", place: "tab" },
  { app: "mepedia", place: "sidebar" },
];

export const appId = z.string().min(1).max(MAX_APP_ID).regex(NAME);

/**
 * The manifest a person was shown for each Hub tool app they add, by the manifest's hash (apps spec, rule 21): what the server records as the consent, so a
 * person is never granted what their copy of the page did not say. At most one for each app of the record.
 */
export const shownSchema = z.record(appId, z.string().regex(BODY_HASH)).refine((shown) => Object.keys(shown).length <= MAX_APPS, "at most one for each app");
const entryId = z.string().min(1).max(MAX_ENTRY_ID).regex(NAME);

/**
 * How a Hub tool app of the record stands on the person's Sylo (apps spec, rule 21): `running`, `held` (its page now asks for more than the person added it with,
 * so it runs nothing until they update it), `failing` (its latest runs failed), `off` (this server cannot run Hub apps now) or, from capability `hub_says`,
 * `paused` (its day of AI calls is spent, until the UTC day ends). `manifest` is the hash of the manifest the Sylo reads for it now, which an update from a page
 * showing that same manifest consents to. From `hub_says` an entry may also carry `says`: the app's own words about how it is doing, one line of at most
 * `MAX_HUB_SAYS` code points.
 */
export const hubAppStates = ["running", "held", "failing", "off", "paused"] as const;
export type HubAppState = (typeof hubAppStates)[number];
/** The most code points of the line an app may say about how it is doing (`says`, capability `hub_says`). */
export const MAX_HUB_SAYS = 80;
export const hubStatusSchema = z
  .record(
    appId,
    z.strictObject({
      state: z.enum(hubAppStates),
      manifest: z.string().regex(BODY_HASH),
      // From `HUB_SPEND_MINOR` on, for every app: whole Sparks of the app's work (its own AI calls and all its tasks paid for), today (the UTC day, never more than the week) and in the
      // person's Sparks week, the window the meter counts (for every connection that is sent it): the app's share of the `apps` row of the week's breakdown.
      sparks: z.strictObject({ today: z.int().min(0), week: z.int().min(0) }).exactOptional(),
      // From capability `hub_says`: the app's own words, kept in the Sylo's memory only and shown as the app's. One line, 1 to `MAX_HUB_SAYS` code points.
      says: z
        .string()
        .refine((text) => text.isWellFormed() && [...text].length >= 1 && [...text].length <= MAX_HUB_SAYS, `1 to ${MAX_HUB_SAYS} code points, well formed`)
        .exactOptional(),
    }),
  )
  .refine((status) => Object.keys(status).length <= MAX_APPS, "at most one for each app");
export type HubStatus = z.infer<typeof hubStatusSchema>;

const appEntryShape = { app: appId, place: z.enum(appPlaces) } as const;

/** An app of the record (rule 836): exactly its id and its place. */
export const appEntrySchema = z.strictObject(appEntryShape);

/** The first problem with a list of apps that rule 836's schema checks, or none: `chat` first and a tab, no id twice. */
export type AppsProblem = "empty" | "too_many" | "repeated" | "chat_not_first" | "chat_not_tab";

/** Whether `apps` breaks apps spec rule 4, items 1 to 3 (the server's check, which depends on no build), and how. */
export function appsProblem(apps: readonly AppEntry[]): AppsProblem | undefined {
  const [first] = apps;
  if (first === undefined) {
    return "empty";
  }
  if (apps.length > MAX_APPS) {
    return "too_many";
  }
  if (first.app !== "chat") {
    return "chat_not_first";
  }
  if (first.place !== "tab") {
    return "chat_not_tab";
  }
  return new Set(apps.map((entry) => entry.app)).size !== apps.length ? "repeated" : undefined;
}

/**
 * The record's apps as a connection below `DOCK_MINOR` reads them (rule 837): the first `BAR_TABS` `tab` entries stay `tab` and every later one is `sidebar`,
 * in the record's own order. The older schema accepts exactly this, so the device keeps its record, saved skills and soul.
 */
export function cappedApps<T extends AppEntry>(apps: readonly T[]): T[] {
  let tabs = 0;
  return apps.map((entry) => (entry.place === "tab" && ++tabs > BAR_TABS ? { ...entry, place: "sidebar" as const } : { ...entry }));
}

/**
 * The docked apps a connection below `DOCK_MINOR` is not shown docked, for a record whose `pastBar` marker is not kept: the `tab` entries past the `BAR_TABS`th.
 * A device of 232 or more that writes the list sets the marker to exactly this (rule 837).
 */
export function pastBarOf(apps: readonly AppEntry[]): string[] {
  return apps
    .filter((entry) => entry.place === "tab")
    .slice(BAR_TABS)
    .map((entry) => entry.app);
}

/**
 * The record's apps as a connection below `DOCK_MINOR` sees them (rule 837): each docked app the record's `pastBar` marker lists is `sidebar`, in the record's own
 * order, and `cappedApps` stays behind it as the count that keeps the frame one the older schema reads. With no marker, the docked apps past the `BAR_TABS`th.
 * A freed place stays empty in that view (the marker, and not the count, says what the device was not shown), so what the device sent back is what it is shown.
 */
export function olderView(apps: readonly AppEntry[], pastBar: readonly string[] = pastBarOf(apps)): AppEntry[] {
  const unseen = new Set(pastBar);
  return cappedApps(apps.map((entry) => (entry.place === "tab" && unseen.has(entry.app) ? { ...entry, place: "sidebar" as const } : entry)));
}

/** The apps a record keeps after a write, and the docked apps among them that a connection below `DOCK_MINOR` is not shown docked. */
export interface DockedApps {
  readonly apps: AppEntry[];
  readonly pastBar: string[];
}

/**
 * The record after an `apps_set` from a connection below `DOCK_MINOR` (rule 837). That connection was sent `olderView(kept, pastBar)`, so every app of `pastBar`
 * stands in its list as `sidebar` whatever the person did. One the change still lists as `sidebar` stays `tab` and in `pastBar`, in the place the change gave it.
 * Anything else the change says stands: an app it moved into its first five, hid or left out is no longer in `pastBar`, and the order it wrote is the order kept.
 * So `olderView` of the result is the change as it was sent, and merging the same change again keeps the same record: an older device that sends again, as
 * its client does until it is shown what it sent, changes nothing.
 */
export function keepDocked(kept: readonly AppEntry[] | undefined, pastBar: readonly string[] | undefined, change: readonly AppEntry[]): DockedApps {
  const unseen = new Set(pastBar ?? pastBarOf(kept ?? []));
  const docked = new Set((kept ?? []).filter((entry) => entry.place === "tab").map((entry) => entry.app));
  const stays = (entry: AppEntry): boolean => entry.place === "sidebar" && unseen.has(entry.app) && docked.has(entry.app);
  return {
    apps: change.map((entry) => ({ ...entry, place: stays(entry) ? ("tab" as const) : entry.place })),
    pastBar: change.filter(stays).map((entry) => entry.app),
  };
}

/** A list of apps as `apps_set` and `apps` carry it (rule 836). */
const appsListOf = <Entry extends z.ZodType<AppEntry>>(entry: Entry) =>
  z
    .array(entry)
    .min(1)
    .max(MAX_APPS)
    .refine((apps) => appsProblem(apps) === undefined, "chat first and a tab, no app twice");

export const appsListSchema = appsListOf(appEntrySchema);

/**
 * The skills a record starts with saved (rule 839): the audit skill, so a person can check anything in the Hub. They can remove it like any other, and a
 * record that has been given it once (its `seeded` marker) is never given it again.
 */
export const DEFAULT_SAVED_SKILLS: readonly string[] = Object.freeze(["audit"]);

/** The skills the person saved, newest first (rule 839): none repeated. */
export const savedSkillsSchema = z
  .array(entryId)
  .max(MAX_SAVED_SKILLS)
  .refine((saved) => new Set(saved).size === saved.length, "no skill twice");

/**
 * The Hub soul in use (rule 840), without `before`, which is a personality text and so is checked where the profile's personality is. `entry` is
 * the Hub entry's id and `hash` the body's.
 */
export const soulBaseShape = { entry: entryId, hash: z.string().regex(BODY_HASH) } as const;

/** The skills a routine card or a listed routine keeps (rule 841): a name to show and the body's hash, none repeated. */
export const routineSkillsSchema = z
  .array(z.strictObject({ name: entryId, hash: z.string().regex(BODY_HASH) }))
  .min(1)
  .max(MAX_ROUTINE_SKILLS)
  .refine((skills) => new Set(skills.map((skill) => skill.hash)).size === skills.length, "no skill twice");

/** The longest personality text a soul's `before` holds, as the profile's personality is (rule 615); a test holds the two together. */
export const MAX_BEFORE = 800;

/**
 * What the server keeps (rule 837), as members: written once so the writer (`keptAppsSchema`) and the reader (`keptAppsReadSchema`) cannot drift. Each object of
 * the record is built from a shape here and given its strictness in one place each, so the two differ in that and nothing else.
 */
const soulShape = { ...soulBaseShape, before: z.string().max(MAX_BEFORE).exactOptional() } as const;
const keptMembers = <List extends z.ZodType<AppEntry[]>, SoulOf extends z.ZodType<z.infer<z.ZodObject<typeof soulShape>>>, UsesOf extends z.ZodType<AppUse[]>>(
  list: List,
  soul: SoulOf,
  uses: UsesOf,
) =>
  ({
    v: z.literal(1),
    apps: list.exactOptional(),
    saved: savedSkillsSchema,
    soul: soul.exactOptional(),
    /** The default saved skills this record has been given (rule 839): the server's own marker, never on the wire. */
    seeded: z.array(entryId).max(MAX_SAVED_SKILLS).exactOptional(),
    /** What each Hub tool app asked for when the person added it (apps spec, rule 21): the server's own marker, never on the wire. */
    grants: z.record(appId, uses).exactOptional(),
    /** The manifest hash the person was shown when they added each Hub tool app, which a grant is made from (apps spec, rule 21): kept with the app, never sent. */
    shown: shownSchema.exactOptional(),
    /** The version of each Hub tool app that runs for this person: its manifest and its code, by hash, re-made when an update asks for nothing more (apps spec, rule 21). The server's own marker, never sent. */
    pins: z.record(appId, z.strictObject({ manifest: z.string().regex(BODY_HASH), bundle: z.string().regex(BODY_HASH) })).exactOptional(),
    /**
     * The docked apps a connection below `DOCK_MINOR` is not shown docked (rule 837): the server's own marker, never on the wire. Absent, the docked apps past the
     * fifth (`pastBarOf`), which is what it is for a record a device of 232 or more wrote and for one that docks five or fewer.
     */
    pastBar: z.array(appId).max(MAX_APPS).exactOptional(),
    /** The apps the person took out of their record and when (ms), at most the latest `MAX_APPS` and none older than `REMOVED_REMEMBERED_MS` (apps spec, rule 16): the server's own marker of what is removed, as against never added. Never sent. */
    removed: z
      .record(appId, z.int().min(0))
      .refine((removed) => Object.keys(removed).length <= MAX_APPS, "at most one for each app")
      .exactOptional(),
    at: z.int().min(0),
  }) as const;

/** What the server keeps (rule 837): the record and when it took the latest change. `before` is a text the frame already checked; the store bounds it by length. */
export const keptAppsSchema = z.strictObject(keptMembers(appsListSchema, z.strictObject(soulShape), z.array(z.enum(appUses)).max(appUses.length)));

export type KeptApps = z.infer<typeof keptAppsSchema>;

/**
 * What an app was granted, as a reader takes it: the uses this build knows, once each. A use a later build granted (a new `api` of a manifest) is not an error
 * here, and is not a grant this build can hold either: it is left out, so the app waits (its manifest is one this build does not read, or a version that asks for
 * it is held) until the person adds it again, and the record stays readable, which a rollback needs (a record read as unreadable is sealed over, apps spec, rule 21).
 */
const knownUses = z
  .array(z.string().max(64))
  .max(64)
  .transform((uses): AppUse[] => appUses.filter((use) => uses.includes(use)));

/**
 * What a reader of the kept record accepts: the writer's shape (`keptAppsSchema`), and a member this build does not know, at the record or in any object inside
 * it (the soul, an app's entry), is ignored. A later server's own marker (never on the wire) may sit anywhere in what it kept, and a rollback must never read
 * the record as unreadable, which would seal an empty one over the person's saved skills, soul, grants and shown hashes. The writer stays strict: nothing this
 * build does not know is kept.
 */
export const keptAppsReadSchema = z.object(keptMembers(appsListOf(z.object(appEntryShape)), z.object(soulShape), knownUses));

/**
 * `removed` was once a list of ids and is now the time each was taken out (ms). A record that still holds the list is read as one with no `removed` (what was
 * removed then reads as never added, which a command names the same), so one stray old-shape record never makes the whole apps record unreadable.
 */
function withoutOldRemoved(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || !("removed" in raw) || !Array.isArray(raw.removed)) {
    return raw;
  }
  const { removed: _old, ...rest } = raw;
  return rest;
}

/** The kept record in `raw`, or undefined for what is not a record (`keptAppsReadSchema`). */
export function readKeptApps(raw: unknown): KeptApps | undefined {
  const read = keptAppsReadSchema.safeParse(withoutOldRemoved(raw));
  return read.success ? read.data : undefined;
}

/** The soul in use, as the record keeps it. */
export interface Soul {
  readonly entry: string;
  readonly hash: string;
  /** The personality text it replaced; absent when the person was on the default (rule 840). */
  readonly before?: string;
}

/** What the server keeps and tells (rule 837): the apps once a device set them, the saved skills, the soul in use. */
export interface AppsRecord {
  readonly apps?: readonly AppEntry[] | undefined;
  readonly saved: readonly string[];
  readonly soul?: Soul | undefined;
}

/** What a device changed (rules 836 and 840): each member present replaces the one kept, each left out stays. */
export interface AppsChange {
  readonly apps?: readonly AppEntry[];
  readonly saved?: readonly string[];
  readonly soul?: Soul;
  readonly soulOff?: true;
  /** For each Hub tool app this change adds, the manifest hash the person was shown (apps spec, rule 21); only with `apps`, and not part of the record. */
  readonly shown?: Readonly<Record<string, string>>;
}

/** The `apps_set` frame for a change: its arrays copied, since the frame's own types are not read-only. */
export function appsSetOf(change: AppsChange): {
  readonly type: "apps_set";
  readonly apps?: AppEntry[];
  readonly saved?: string[];
  readonly soul?: Soul;
  readonly soulOff?: true;
  readonly shown?: Record<string, string>;
} {
  return {
    type: "apps_set",
    ...(change.apps === undefined ? {} : { apps: change.apps.map((entry) => ({ ...entry })) }),
    ...(change.saved === undefined ? {} : { saved: [...change.saved] }),
    ...(change.soul === undefined ? {} : { soul: { ...change.soul } }),
    ...(change.soulOff === true ? { soulOff: true as const } : {}),
    ...(change.shown === undefined ? {} : { shown: { ...change.shown } }),
  };
}

/** A person's record before any device sets it (rule 837), with the skills every record starts with saved (rule 839). */
export function emptyAppsRecord(): AppsRecord {
  return { saved: [...DEFAULT_SAVED_SKILLS] };
}

/** The record after `change` (rule 837): members present replace, members left out stay; `soulOff` drops the soul. */
export function applyChange(record: AppsRecord, change: AppsChange): AppsRecord {
  const apps = change.apps ?? record.apps;
  const soul = change.soulOff === true ? undefined : (change.soul ?? record.soul);
  return {
    ...(apps === undefined ? {} : { apps }),
    saved: change.saved ?? record.saved,
    ...(soul === undefined ? {} : { soul }),
  };
}

/** Whether two records say the same, member by member. */
export function sameRecord(a: AppsRecord, b: AppsRecord): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function canonical(record: AppsRecord): unknown {
  return {
    apps: record.apps?.map((entry) => [entry.app, entry.place]),
    saved: record.saved,
    soul: record.soul === undefined ? undefined : [record.soul.entry, record.soul.hash, record.soul.before],
  };
}

/**
 * Whether a companion's change would add an app or change the soul (rule 836), which only a full device may do. An app is added when `apps` lists an
 * id the record did not list, a first-party built-in one aside (every build lists those); a record not readable now (`held` undefined) counts every
 * id that is not built in as added, so a companion changes nothing it can't be checked against. A change that carries `shown` is an add too, for an app the
 * record already lists: the hash is the person's consent to what the app asks for (the apps spec, rule 21), which only a full device gives.
 * With `offered` (the connection said `companion_offered_apps`) an id of `OFFERED_APPS` is no add: its entry grants nothing (rule 30).
 */
export function addsOrChangesSoul(change: AppsChange, held: AppsRecord | undefined, options: { readonly offered: boolean }): boolean {
  if (change.soul !== undefined || change.soulOff === true || (change.shown !== undefined && Object.keys(change.shown).length > 0)) {
    return true;
  }
  const listed = new Set(held?.apps?.map((entry) => entry.app) ?? []);
  const builtIn: ReadonlySet<string> = new Set(BUILT_IN_APPS);
  const offered: ReadonlySet<string> = new Set(options.offered ? OFFERED_APPS : []);
  return (change.apps ?? []).some((entry) => !builtIn.has(entry.app) && !offered.has(entry.app) && !listed.has(entry.app));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The apps spec's operations (the vectors' `check_record` and `place_added`)

/** The apps spec's error (its Errors table). */
export class InvalidRecord extends Error {
  readonly code = "invalid_record";
  constructor(reason: string) {
    super(`invalid_record: ${reason}`);
    this.name = "InvalidRecord";
  }
}

/** Rule 4, items 1 to 4, and rule 1's grammar: what every record a client writes holds. `builtins` are the writer's build's built-in apps. Throws `InvalidRecord`. */
export function checkRecord(apps: readonly AppEntry[], builtins: readonly string[]): void {
  for (const entry of apps) {
    if (!appEntrySchema.safeParse(entry).success) {
      throw new InvalidRecord("an app id is not a name or a place is unknown");
    }
  }
  const problem = appsProblem(apps);
  if (problem !== undefined) {
    throw new InvalidRecord(problem);
  }
  const listed = new Set(apps.map((entry) => entry.app));
  if (builtins.some((app) => !listed.has(app))) {
    throw new InvalidRecord("a built-in app is missing");
  }
}

/**
 * Rule 8's Add: the record with `app` listed as `tab` right after the last `tab` entry while fewer than `room` entries are `tab` (the device's dock: a
 * phone's bar holds `BAR_TABS`, which is where it stops when none is said), and otherwise as `sidebar` at the end of the record. Throws `InvalidRecord`
 * for an app already listed.
 */
export function placeAdded(apps: readonly AppEntry[], app: string, room: number = BAR_TABS): AppEntry[] {
  if (apps.some((entry) => entry.app === app)) {
    throw new InvalidRecord("the app is already listed");
  }
  const tabs = apps.filter((entry) => entry.place === "tab").length;
  if (tabs >= room) {
    return [...apps, { app, place: "sidebar" }];
  }
  const lastTab = apps.map((entry) => entry.place).lastIndexOf("tab");
  return [...apps.slice(0, lastTab + 1), { app, place: "tab" }, ...apps.slice(lastTab + 1)];
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The record a build ships

/**
 * Reads a record the way a client does (apps spec, rules 5 and 7): with none, the build's default; a built-in app of the build the record lacks is put at
 * its default place at the end of that place's entries; an id the build does not ship stays as it stood. `shipped` is the build's registry, in default order.
 */
export function readRecord(
  record: readonly AppEntry[] | undefined,
  shipped: readonly { readonly id: string; readonly kind: "built-in" | "addable"; readonly place: AppPlace }[],
): AppEntry[] {
  const builtIns = shipped.filter((app) => app.kind === "built-in");
  if (record === undefined) {
    return builtIns.map((app) => ({ app: app.id, place: app.place }));
  }
  let kept = [...record];
  for (const app of builtIns) {
    if (kept.some((entry) => entry.app === app.id)) {
      continue;
    }
    if (app.id === "chat") {
      kept = [{ app: "chat", place: "tab" }, ...kept];
      continue;
    }
    // At the end of its place's entries, or of the record when it has none; a full tab bar (a phone's, `BAR_TABS`) sends it to the sidebar instead.
    const place = app.place === "tab" && kept.filter((entry) => entry.place === "tab").length >= BAR_TABS ? "sidebar" : app.place;
    const last = kept.map((entry) => entry.place).lastIndexOf(place);
    const at = last === -1 ? kept.length : last + 1;
    kept = [...kept.slice(0, at), { app: app.id, place }, ...kept.slice(at)];
  }
  return kept;
}
