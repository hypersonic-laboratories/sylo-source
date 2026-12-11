/**
 * The pure part of the record (apps spec, rules 4 to 8): lists of entries in, lists of entries out, nothing thrown. A change that would break rule 4 gives
 * back the list it was given. `./record.ts` re-exports these beside the hook that applies them to the person's record.
 */
import { type AppEntry, type AppPlace, appsProblem, placeAdded, readRecord, sameRecord } from "@sylo/protocol/client/apps";

import { BAR_DOCK, type Dock } from "@/nav/dock-room";

import { APPS, type AppDef, appById } from "./registry";

/** The record as this build reads it (rules 5 and 7): the default when none was written, a missing built-in app put at its default place, unknown ids kept. */
export function entriesOf(record: readonly AppEntry[] | undefined): AppEntry[] {
  return readRecord(record, APPS);
}

/** The apps of this build in `entries` that sit in `place`, in order. An id this build doesn't ship shows nowhere (rule 7). */
export function appsIn(entries: readonly AppEntry[], place: AppPlace): AppDef[] {
  return entries.flatMap((entry) => {
    const app = entry.place === place ? appById(entry.app) : undefined;
    return app === undefined ? [] : [app];
  });
}

/** Whether the person added the addable app `id`: it is listed (rule 5 of the record, rule 9 of the spec). */
export function isAdded(entries: readonly AppEntry[], id: string): boolean {
  return entries.some((entry) => entry.app === id);
}

/**
 * Add (rule 8): `id` listed as a tab right after the last tab while fewer than the dock's `room` are tabs (a phone's five, a rail's own), and otherwise
 * in the sidebar at the end. Only an addable app this build ships can be added; a built-in app is always listed, and one already listed stays as it is.
 */
export function addApp(entries: readonly AppEntry[], id: string, dock: Dock = BAR_DOCK): AppEntry[] {
  const app = appById(id);
  return app?.kind === "addable" && !isAdded(entries, id) ? placeAdded(entries, id, dock.room) : [...entries];
}

/**
 * Add for a Hub tool app (the apps spec, rule 21): it has no screen in this build, so it is listed hidden, at the end, and its tools join the command line.
 * An id this build ships is never taken this way, so a Hub app can't stand in for one.
 */
export function addHubApp(entries: readonly AppEntry[], id: string): AppEntry[] {
  return appById(id) === undefined && !isAdded(entries, id) ? [...entries, { app: id, place: "hidden" }] : [...entries];
}

/** The change the session sends for a written record: the apps, and for a Hub add the hash of the manifest the person was shown, which is the consent (rule 21). */
export function appsChangeOf(next: readonly AppEntry[], shown?: Readonly<Record<string, string>>): { apps: AppEntry[]; shown?: Record<string, string> } {
  return { apps: next.map((entry) => ({ ...entry })), ...(shown === undefined ? {} : { shown: { ...shown } }) };
}

/** Removes a Hub tool app from the record; its entry leaves with it, and so does what it was allowed (the apps spec, rule 21). */
export function removeHubApp(entries: readonly AppEntry[], id: string): AppEntry[] {
  return appById(id) === undefined ? entries.filter((entry) => entry.app !== id) : [...entries];
}

/** Uninstall (rule 8): an addable app out of the record. A built-in app is hidden, never removed. */
export function uninstallApp(entries: readonly AppEntry[], id: string): AppEntry[] {
  return appById(id)?.kind === "addable" ? entries.filter((entry) => entry.app !== id) : [...entries];
}

/** Whether `entries` hold rule 4's first three items: Main chat first and a tab, no id twice (any number of tabs: a window draws the room it has). */
export function valid(entries: readonly AppEntry[]): boolean {
  return appsProblem(entries) === undefined;
}

/**
 * `id` placed in `place`, keeping its order among the entries (rule 6): Main chat stays a tab in the first slot. A change that can't be made gives back the list it
 * was given. It does not look at how many tabs a window holds: `pinApp` and `hasRoomIn` do, for the window.
 */
export function placeApp(entries: readonly AppEntry[], id: string, place: AppPlace): AppEntry[] {
  const next = entries.map((entry) => (entry.app === id ? { ...entry, place } : entry));
  return isAdded(entries, id) && valid(next) ? next : [...entries];
}

/**
 * Pin: `id` made a tab. A dock with room takes it as `placeApp` does; a full one gives the tab of the last tab app but Main chat that the window draws to
 * the sidebar and puts `id` in its place, and says which one moved. The tabs a window does not draw are not its to give (a phone's bar draws five; a desktop's
 * sixth is not on it), so the one that gives way is always one the person can see. Nothing happens for an app that is not added or is a tab already.
 */
export function pinApp(entries: readonly AppEntry[], id: string, dock: Dock = BAR_DOCK): { entries: AppEntry[]; moved: string | undefined } {
  const same = { entries: [...entries], moved: undefined };
  const own = entries.find((entry) => entry.app === id);
  if (own === undefined || own.place === "tab") {
    return same;
  }
  if (hasRoomIn(entries, "tab", dock)) {
    return { entries: placeApp(entries, id, "tab"), moved: undefined };
  }
  const drawn = entries.filter((entry) => entry.place === "tab").slice(0, Math.max(1, dock.draws));
  const victim = [...drawn].reverse().find((entry) => entry.app !== "chat" && entry.app !== id);
  if (victim === undefined) {
    return same;
  }
  // the pinned app takes the slot the tab it replaces had, and that tab goes to the sidebar
  const next = entries.flatMap((entry): AppEntry[] =>
    entry.app === id
      ? []
      : entry.app === victim.app
        ? [
            { app: id, place: "tab" },
            { ...entry, place: "sidebar" },
          ]
        : [entry],
  );
  return valid(next) ? { entries: next, moved: victim.app } : same;
}

/**
 * Keep: `id` made a tab, added first when the person has not added it. The bar's slot holds an app that was only opened (Remote, from Settings or a link),
 * and Pin on it must work then as it does on an app already listed: Add (rule 8) puts it in the record, and Pin takes it from there, in one write. The
 * Hub's own Pin is `pinApp`, which stays for apps that are listed. Nothing happens for an app this build doesn't ship, or for Main chat.
 */
export function keepApp(entries: readonly AppEntry[], id: string, dock: Dock = BAR_DOCK): { entries: AppEntry[]; moved: string | undefined } {
  return pinApp(isAdded(entries, id) ? entries : addApp(entries, id, dock), id, dock);
}

/**
 * `id` moved so that it is entry number `to` (counting from 0, in the whole record), the others keeping their order. Main chat stays first and nothing
 * else takes the first slot. A move that can't be made gives back the list it was given.
 */
export function moveApp(entries: readonly AppEntry[], id: string, to: number): AppEntry[] {
  const from = entries.findIndex((entry) => entry.app === id);
  const target = Math.min(Math.max(Math.trunc(to), 1), entries.length - 1);
  const moved = entries[from];
  if (from < 1 || moved === undefined || target === from) {
    return [...entries];
  }
  const rest = entries.filter((_, at) => at !== from);
  const next = [...rest.slice(0, target), moved, ...rest.slice(target)];
  return valid(next) ? next : [...entries];
}

/** Whether `place` can take one more app in a window with this `dock` (nav/dock-room.ts), for a screen that disables a choice. */
export function hasRoomIn(entries: readonly AppEntry[], place: AppPlace, dock: Dock = BAR_DOCK): boolean {
  return place !== "tab" || entries.filter((entry) => entry.place === "tab").length < dock.room;
}

/** What the hook shows, and what it writes to your Sylo now (rules 7 and 838). */
export interface Reconciled {
  /** The record this device reads. */
  readonly entries: AppEntry[];
  /** The record to send now: a built-in app the record lacked, put in place, or the places this device kept while your Sylo took none. */
  readonly send: AppEntry[] | undefined;
  /** This device's own kept places have gone to your Sylo, and are dropped here. */
  readonly dropLocal: boolean;
}

/**
 * `server` is the record as this device shows it (your Sylo's word with this device's change over it) once the connection takes the record, `local` the
 * places this device kept while it didn't. Before the connection takes it, this device's places stand; after, your Sylo's, and this device's go to it once
 * when it has no record yet.
 */
export function reconcile(takes: boolean, server: readonly AppEntry[] | undefined, local: readonly AppEntry[] | undefined): Reconciled {
  if (!takes) {
    return { entries: entriesOf(local), send: undefined, dropLocal: false };
  }
  if (server === undefined) {
    const entries = entriesOf(local);
    return local === undefined ? { entries, send: undefined, dropLocal: false } : { entries, send: entries, dropLocal: true };
  }
  const entries = entriesOf(server);
  return { entries, send: sameRecord({ apps: entries, saved: [] }, { apps: server, saved: [] }) ? undefined : entries, dropLocal: false };
}

/**
 * What the hook reads before anything is sent. `modern`: this device has met a Sylo that keeps the record; `synced`: this connection takes the record and
 * its sync has come in. A device that met such a Sylo shows the session's record until the sync, and never sends its old places; one that never did shows
 * its own places until the sync, and sends them only after it, when your Sylo turned out to keep no record.
 *
 * Before the sync, and before the session holds a record, the first frame draws `kept`: the entries the last run's snapshot left (core/cache/shell-snapshot.ts),
 * else the build's defaults. It only changes what is drawn: nothing here sends it, and `writeTarget` still refuses every change until the record has come in.
 */
export function showRecord(
  modern: boolean,
  synced: boolean,
  server: readonly AppEntry[] | undefined,
  local: readonly AppEntry[] | undefined,
  kept?: readonly AppEntry[],
): Reconciled {
  if (modern && !synced) {
    return { entries: entriesOf(server ?? kept), send: undefined, dropLocal: false };
  }
  return reconcile(synced, server, local);
}

/**
 * Whether your Sylo's record has come in on this session: its sync has, and it keeps a record (`takes`, true only while connected) or the session
 * already holds one (`hasRecord`: still true when the connection drops). A device that synced and then lost signal still holds the real record, so its
 * changes are safe to keep for the next sync; one that has not synced yet holds only the build's defaults.
 */
export function recordArrived(hasSynced: boolean, takes: boolean, hasRecord: boolean): boolean {
  return hasSynced && (takes || hasRecord);
}

/**
 * Where a change goes. `keeps`: this device has met a Sylo that keeps the record, so its changes go to that Sylo and never stay here; `synced`: the
 * sync has brought the record. Before the sync the record is only the build's defaults, and a change worked out from them would replace the one
 * another device wrote, so it is refused (the screen says so) rather than held and sent later.
 */
export function writeTarget(keeps: boolean, synced: boolean): "session" | "device" | "refused" {
  if (!keeps) {
    return "device";
  }
  return synced ? "session" : "refused";
}
