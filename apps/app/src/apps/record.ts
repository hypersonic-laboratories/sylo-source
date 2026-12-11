/**
 * The person's record of apps (apps spec, rules 4 to 8; client protocol, rules 836 to 842) as the app reads and changes it. The record is one list: the apps
 * in the person's order, each with its place. This file is the nav's and Manage apps' one way to read and write it.
 *
 *   const apps = useAppsRecord();
 *   apps.tab / apps.sidebar / apps.hidden        // the apps of this build, by place, in order
 *   apps.added('remote')                         // whether the person added an addable app
 *   apps.add('remote') / apps.uninstall('remote') / apps.place('feed', 'hidden') / apps.move('feed', 2)
 *
 * Local first: a change shows at once and is sent until your Sylo shows it back (the session's `setApps`). Below client protocol 1.85 (an older Sylo)
 * the places stay on this device, and go to your Sylo the first time it takes them. An id this build doesn't ship is kept with its place and order when the
 * record is written back, and shows nowhere (rule 7); a built-in app the record lacks is put at its default place and written back.
 *
 * The pure part (./places.ts, re-exported at the foot) takes and returns lists of entries and never throws: a change that would break rule 4 gives back
 * the list it was given.
 */
import { type AppEntry, type AppPlace, type AppsRecord, emptyAppsRecord, type HubStatus, type Soul, sameRecord } from "@sylo/protocol/client/apps";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { useAppsView, useHubStatus } from "@/core/chat/use-chat";
import { useDock } from "@/nav/use-dock";
import { useSession } from "@/session/session";
import { shell } from "@/state/shell";
import { zustandStorage } from "@/state/storage";

import {
  addApp,
  addHubApp,
  appsChangeOf,
  appsIn,
  hasRoomIn,
  isAdded,
  keepApp,
  moveApp,
  pinApp,
  placeApp,
  recordArrived,
  removeHubApp,
  showRecord,
  uninstallApp,
  valid,
  writeTarget,
} from "./places";
import type { AppDef } from "./registry";

// ---------------------------------------------------------------------------------------------------------------------------------------------
// This device's own places, for a Sylo older than the record

type LocalPlaces = {
  entries: AppEntry[] | undefined;
  /** This device has spoken with a Sylo that keeps the record (client protocol 1.85 or more): from then on every change goes to it, never here. */
  modern: boolean;
  /** Keeps `entries`; `undefined` drops them, and at sign-out forgets `modern` too. */
  set: (entries: AppEntry[] | undefined) => void;
  setModern: () => void;
};

/** The places kept on this device while your Sylo can't keep them (below client protocol 1.85). Sent to it, and dropped here, the first time it takes them. */
export const useLocalPlaces = create<LocalPlaces>()(
  persist(
    (set) => ({
      entries: undefined,
      modern: false,
      set: (entries) => set(entries === undefined ? { entries, modern: false } : { entries }),
      setModern: () => set({ modern: true }),
    }),
    {
      name: "sylo.apps",
      storage: zustandStorage,
      version: 1,
      partialize: ({ entries, modern }) => ({ entries, modern }),
    },
  ),
);

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The hook

const noStore = () => () => {};

/** The record as the nav and Manage apps read and change it. */
export interface AppsRecordApi {
  /** The whole record this build reads, unknown ids included: what is written back. */
  readonly entries: readonly AppEntry[];
  /** The apps of this build by place, in order (rule 6). */
  readonly tab: readonly AppDef[];
  readonly sidebar: readonly AppDef[];
  readonly hidden: readonly AppDef[];
  /** Whether the person added the addable app `id`. */
  added(id: string): boolean;
  /** Add (rule 8). Does nothing for an app this build doesn't ship or one already added. */
  add(id: string): boolean;
  /** Whether the record travels on this connection now (open, and a Sylo that keeps it): false when a change made now would not be sent. */
  readonly linked: boolean;
  /** Whether adding `id` would be refused on this connection, and why: a browser's companion may add only an offered app (rules 253 and 836). */
  bar(id: string): "device_required" | undefined;
  /** Uninstall (rule 8): an addable app only. */
  uninstall(id: string): boolean;
  /** Add and remove for a Hub tool app, which this build has no screen for (rule 21). `shown` is the hash of the manifest the person was shown: it goes with the add. */
  addHub(id: string, shown: string): boolean;
  removeHub(id: string): boolean;
  /**
   * Updates a Hub tool app your Sylo holds for asking for more than it was added with: the add sent again, with the hash of the manifest the page shows, so the
   * Sylo grants what that one asks (rule 21). Does nothing before the record has arrived.
   */
  refreshHub(id: string, shown: string): boolean;
  /** How each Hub tool app of the record stands on your Sylo (client protocol, rule 837); undefined where it does not say. */
  readonly hub: HubStatus | undefined;
  /** Places `id` in `place` (rule 6). Does nothing where it would break rule 4. */
  place(id: string, place: AppPlace): boolean;
  /** Pin: `id` made a tab, a full dock (this window's: nav/dock-room.ts) giving up its last tab to the sidebar for it. Gives the app that moved, if one did, or false when nothing changed. */
  pin(id: string): { moved: string | undefined } | false;
  /** Keep: Pin for an app that may not be listed yet (the bar's slot): added if need be, then pinned, in one write. Same answer as `pin`. */
  keep(id: string): { moved: string | undefined } | false;
  /** Moves `id` to entry number `to` of the record (counting from 0). Main chat's slot is fixed. */
  move(id: string, to: number): boolean;
  /** Writes a whole record at once (Manage apps' drop, which can move two apps). Does nothing where it would break rule 4. */
  replace(next: readonly AppEntry[]): boolean;
  /**
   * Whether a change is taken now. A device whose Sylo keeps the record changes it only once the sync has brought it: a change made before would be
   * worked out from the build's defaults and replace what another device wrote. Every writer below returns whether its change was taken.
   */
  readonly ready: boolean;
  /**
   * Whether `entries` are your Sylo's own word: its record has come in on this session. False while the first frame draws the last run's snapshot
   * (core/cache/shell-snapshot.ts) or the build's defaults; only a live record is kept for the next launch.
   */
  readonly live: boolean;
  /**
   * Whether the sync has come in and read that your Sylo keeps no record (a person who never changed the bar has none): the order is the build's own, and the
   * next launch should draw the build's own too, whatever the last run left. A sync that read nothing (a sealed Sylo's, held for keys) says nothing of the kind.
   */
  readonly empty: boolean;
  /** Whether `place` has room for one more app, for a screen that disables a choice. */
  hasRoomIn(place: AppPlace): boolean;
  /** The skills the person saved, newest first (rule 839). */
  readonly saved: readonly string[];
  /** The Hub soul in use (rule 840), if any. */
  readonly soul: Soul | undefined;
}

/** `held` when `next` lists the same apps in the same places and order (so whoever reads it draws nothing again), else `next`. */
export function sameEntries(held: readonly AppEntry[], next: readonly AppEntry[]): readonly AppEntry[] {
  return held === next || sameRecord({ apps: held, saved: [] }, { apps: next, saved: [] }) ? held : next;
}

/** Reads and changes the person's record of apps. Re-renders only when the record or this device's places change. */
export function useAppsRecord(): AppsRecordApi {
  const store = useSession((s) => s.chat);
  const view: AppsRecord | undefined = useAppsView(store);
  const hub = useHubStatus(store);
  const local = useLocalPlaces((s) => s.entries);
  const modern = useLocalPlaces((s) => s.modern);
  // how many apps this window docks: a phone's bar five, the rail beside the page what its height holds (nav/dock-room.ts); every pin and add is worked out for it
  const dock = useDock();
  const takes = store?.takesApps === true;
  // Nothing is sent before the sync has brought your Sylo's record, or shown it keeps none: a sealed Sylo's sync comes only after the session keys, and
  // places sent before it would replace the record another device wrote.
  const hasSynced = useSyncExternalStore(store?.subscribe ?? noStore, () => store?.getSnapshot().hasSynced === true);
  const synced = hasSynced && takes;
  useEffect(() => {
    if (takes && !modern) {
      useLocalPlaces.getState().setModern();
    }
  }, [takes, modern]);

  // Your Sylo's record once it takes one; this device's places before that, only while it has never spoken with a Sylo that keeps one. A record that
  // lacks a built-in app of this build is written back with it (rule 7), and places this device kept while your Sylo took none go to it once.
  // What the last run left of the bar, for the frames before the sync (core/cache/shell-snapshot.ts): drawn, never sent and never a base for a change
  const kept = useSyncExternalStore(shell.subscribe, shell.entries, shell.entries);
  const read = useMemo(() => showRecord(modern, synced, view?.apps, local, kept), [modern, synced, view, local, kept]);
  // one list for one record: `takes` is false between a connection's close and its welcome, and the list read on each side of it says the same apps;
  // a new array there drew the bar, the sidebar's apps and every screen that reads a placement once per step of every reconnect
  const heldEntries = useRef<readonly AppEntry[]>(read.entries);
  heldEntries.current = sameEntries(heldEntries.current, read.entries);
  const entries = heldEntries.current;
  useEffect(() => {
    if (store === undefined || read.send === undefined) {
      return;
    }
    store.setApps({ apps: read.send });
    if (read.dropLocal) {
      useLocalPlaces.getState().set(undefined);
    }
  }, [store, read]);

  // Whether this device's changes go to your Sylo's record (once it has met one that keeps it) and so wait for its sync; false for a device that
  // keeps places of its own.
  const keeps = takes || modern;
  const arrived = recordArrived(hasSynced, takes, view?.apps !== undefined);
  // A device that has not met a Sylo that keeps the record knows nothing until the first sync: before it `keeps` is false only because no welcome has come, and
  // "not added" would be the build's defaults, not the person's word (Code would read as off for as long as the connection takes to open).
  const ready = keeps ? arrived : store === undefined || hasSynced;
  // your Sylo's own record is on screen: the session holds one, and this device keeps its places there
  const live = keeps && arrived && view?.apps !== undefined;
  // the sync read the record and found none; a sync held for keys read nothing, so it says neither
  const syncHeld = useSyncExternalStore(store?.subscribe ?? noStore, () => store?.getSnapshot().isSyncHeld === true);
  const empty = keeps && arrived && view?.apps === undefined && !syncHeld;

  const write = useCallback(
    (next: readonly AppEntry[], shown?: Readonly<Record<string, string>>): boolean => {
      // a change that changed nothing (a move that can't be made, an app already added) is not sent
      if (sameRecord({ apps: next, saved: [] }, { apps: entries, saved: [] })) {
        return false;
      }
      // Once this device has met a Sylo that keeps the record, a change goes to the session, and only after the sync has brought the record: before it,
      // `entries` are the build's defaults, and a change worked out from them would replace the record another device wrote. Only a device that never
      // met such a Sylo keeps places of its own.
      const to = writeTarget(keeps, arrived);
      if (to === "session" && store !== undefined) {
        // The session refuses what a companion may not write and keeps nothing of it, so a change it refuses is not a change taken.
        const change = appsChangeOf(next, shown);
        if (store.refusesApps(change) !== undefined) {
          return false;
        }
        store.setApps(change);
      } else if (to === "device") {
        useLocalPlaces.getState().set(next.map((entry) => ({ ...entry })));
      } else {
        return false;
      }
      return true;
    },
    [store, keeps, arrived, entries],
  );

  return useMemo<AppsRecordApi>(
    () => ({
      entries,
      tab: appsIn(entries, "tab"),
      sidebar: appsIn(entries, "sidebar"),
      hidden: appsIn(entries, "hidden"),
      added: (id) => isAdded(entries, id),
      add: (id) => write(addApp(entries, id, dock)),
      bar: (id) => store?.refusesApps(appsChangeOf(addApp(entries, id, dock))),
      uninstall: (id) => write(uninstallApp(entries, id)),
      addHub: (id, shown) => write(addHubApp(entries, id), { [id]: shown }),
      removeHub: (id) => write(removeHubApp(entries, id)),
      refreshHub: (id, shown) => {
        if (store === undefined || writeTarget(keeps, arrived) !== "session") {
          return false;
        }
        const change = appsChangeOf(entries, { [id]: shown });
        if (store.refusesApps(change) !== undefined) {
          return false;
        }
        store.setApps(change);
        return true;
      },
      hub,
      place: (id, place) => write(placeApp(entries, id, place)),
      pin: (id) => {
        const pinned = pinApp(entries, id, dock);
        return write(pinned.entries) ? { moved: pinned.moved } : false;
      },
      keep: (id) => {
        const kept = keepApp(entries, id, dock);
        return write(kept.entries) ? { moved: kept.moved } : false;
      },
      move: (id, to) => write(moveApp(entries, id, to)),
      replace: (next) => valid(next) && write(next),
      linked: takes,
      ready,
      live,
      empty,
      hasRoomIn: (place) => hasRoomIn(entries, place, dock),
      saved: view?.saved ?? emptyAppsRecord().saved,
      soul: view?.soul,
    }),
    [entries, write, takes, ready, live, empty, view, hub, store, keeps, arrived, dock],
  );
}

export {
  addApp,
  addHubApp,
  appsIn,
  entriesOf,
  hasRoomIn,
  isAdded,
  keepApp,
  moveApp,
  pinApp,
  placeApp,
  reconcile,
  recordArrived,
  removeHubApp,
  showRecord,
  uninstallApp,
  valid,
  writeTarget,
} from "./places";
