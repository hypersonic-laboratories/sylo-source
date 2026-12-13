// From sylo3-rs app/src/features/sessions/store.ts @ fe58b765 (the shape: byKey, order, openKey; `open` is a state change, not a route change)
/**
 * Remote's sessions as the new thread reads them: one small store, selected by key. `open(key)` sets `openKey` and the address's parameter (no `replace`, no
 * remount of the screen): the thread shown is a state change. A selector never walks the list: a session is `byKey[key]`.
 *
 * The list arrives two ways and both end in one publish (`written`): the pushed `remote_sessions_delta`, and the list the connection already holds (mirrored in, so the sidebar
 * and the thread name the same session once).
 */
import { router } from "expo-router";
import { useRef } from "react";
import { create } from "zustand";

import { isGuest, isGuestSession, onGuestChange } from "@/core/guest";
import { benchStart } from "../bench";
import { type CodeState, ownerRank, type Session } from "../model";
import { noteEntry, pushEntry } from "./historyEntry";
import type { DataFrame, SessionEntry, StreamState } from "./wire";

type SessionsDeltaFrame = Extract<DataFrame, { type: "data_sessions" }>;

/** The state a stream names, in the words the rest of Remote (the sidebar, the composer) already reads. */
export function remoteStateOf(state: StreamState["state"]): CodeState {
  switch (state) {
    case "working":
      return "working";
    case "needs_you":
      return "asking";
    case "ended":
      return "ended";
    default:
      return "waiting";
  }
}

export function sessionOfRow(row: SessionEntry, hostId: string): Session {
  return {
    key: row.session,
    hostId: row.hostId ?? hostId,
    run: row.run,
    session: row.session,
    folder: row.folder,
    title: row.title,
    state: remoteStateOf(row.state),
    at: row.lastActivityAt,
    harness: row.program ?? "claude",
    // the row says what the list of an older computer said in its own members: a session its computer lists and does not read, and one another Claude is writing now
    ...(row.readable === false ? { readable: false as const } : {}),
    ...(row.writer === "peer" ? { elsewhere: {}, deliver: true as const } : {}),
  };
}

const listed_ = new WeakMap<object, readonly Session[]>();

/** The sessions of a store state, newest first: one array for one `byKey` (a selector returning it draws again only when the list changed). */
export function sessionsOf(state: Pick<SessionsState, "byKey" | "order">): readonly Session[] {
  let list = listed_.get(state.byKey);
  if (list === undefined) {
    list = state.order.flatMap((k) => state.byKey[k] ?? []);
    listed_.set(state.byKey, list);
  }
  return list;
}

export interface SessionsState {
  readonly byKey: Readonly<Record<string, Session>>;
  /** Newest first. */
  readonly order: readonly string[];
  /** The session on show: set by `open`, read by the thread. */
  readonly openKey: string | undefined;
  /** When each session was last seen (ms): what the sidebar's unread dot compares. */
  readonly seen: Readonly<Record<string, number>>;
  upsert(sessions: readonly Session[]): void;
  remove(keys: readonly string[]): void;
  /** The records of computers that are stale copies of a live one (./staleHost.ts): their rows and their plane's rows go; the live record lists the same sessions. */
  dropHosts(ids: ReadonlySet<string>): void;
  /** The whole list replaced (the connection's own list, mirrored). */
  setAll(sessions: readonly Session[]): void;
  /** `hostId` is the computer whose list the frame is, for a row that does not name it. A `full` list replaces that computer's sessions. */
  applyDelta(frame: SessionsDeltaFrame, hostId: string): void;
  open(key: string | undefined): void;
  /** The person's Back or Forward in the browser moved the address to this session: it is shown and the address is already there. */
  showFromHistory(key: string): void;
  markSeen(key: string, at: number): void;
}

/** What a guest's page lists: the sessions its own page started (their ids carry its mark), never the owner's. The store holds the rest; only the order, which every list reads, leaves them out. */
const orderOf = (byKey: Readonly<Record<string, Session>>): string[] =>
  Object.values(byKey)
    .filter((s) => !isGuest() || isGuestSession(s.session ?? s.key))
    .sort((a, b) => b.at - a.at)
    .map((s) => s.key);

/** A session that says the same as the one held is the one held: nothing selecting it draws again. */
const same = (a: Session | undefined, b: Session): boolean =>
  a !== undefined &&
  a.title === b.title &&
  a.state === b.state &&
  a.at === b.at &&
  a.folder === b.folder &&
  a.hostId === b.hostId &&
  a.run === b.run &&
  a.session === b.session &&
  a.resumes === b.resumes &&
  a.readable === b.readable &&
  a.access === b.access &&
  a.elsewhere?.program === b.elsewhere?.program &&
  (a.elsewhere === undefined) === (b.elsewhere === undefined) &&
  a.deliver === b.deliver &&
  a.release === b.release &&
  a.continued?.program === b.continued?.program &&
  a.continued?.computer === b.continued?.computer &&
  (a.continued === undefined) === (b.continued === undefined) &&
  a.harness === b.harness;

/** `was` with `sessions` written over it and `gone` taken out, or undefined when that changes nothing (nothing is published, and nobody draws). */
function written(was: Readonly<Record<string, Session>>, sessions: readonly Session[], gone: readonly string[]): Record<string, Session> | undefined {
  let next: Record<string, Session> | undefined;
  for (const s of sessions) {
    if (same((next ?? was)[s.key], s)) continue;
    next ??= { ...was };
    next[s.key] = s;
  }
  for (const k of gone) {
    if (!(k in (next ?? was))) continue;
    next ??= { ...was };
    delete next[k];
  }
  return next;
}

/**
 * Which source named each key last. The connection's own list (mirrored in by `setAll`) keys a run by its run id and says what the plane does not (another program
 * writing it, a copy, the place macOS guards); the plane's pushed list keys every row by its session id and says how it stands now. Neither may drop or re-key what
 * the other holds: a session one of them names is in the store under one key, whichever came first, until the source that named it says it is gone.
 */
const listed = new Set<string>();
const pushed = new Map<string, Set<string>>();

/** The key a pushed row is held under: the session already held for its run or its session on that computer, else its session id. */
function keyOfRow(byKey: Readonly<Record<string, Session>>, row: Session): string {
  const held = Object.values(byKey);
  const ofRun = row.run === undefined ? undefined : held.find((s) => s.hostId === row.hostId && s.run === row.run);
  const ofSession = held.find((s) => s.hostId === row.hostId && (s.key === row.key || s.session === row.session));
  return (ofRun ?? ofSession)?.key ?? row.key;
}

/** A pushed row over what is held: how it stands, its name and folder are the row's; what only the connection's list says (elsewhere, a copy, the harness) stays. */
function pushedOver(held: Session | undefined, row: Session, key: string): Session {
  if (held === undefined) return { ...row, key };
  return {
    ...held,
    key,
    run: row.run ?? held.run,
    session: row.session ?? held.session,
    resumes: row.resumes ?? held.resumes,
    readable: row.readable,
    access: row.readable === false ? held.access : undefined,
    folder: row.folder,
    title: row.title === "" ? held.title : row.title,
    state: row.state,
    at: row.at,
  };
}

/** The addresses this store asked for and the router has not echoed back yet: the screen takes an echo as its own move, and any other change of address as the person's. */
const echoes = new Set<string>();
let echoClear: ReturnType<typeof setTimeout> | undefined;
let followFrame: (() => void) | undefined;

/** The session the address names now (the screen reports it), undefined while it names none. */
let addressedKey: string | undefined;
export function noteAddress(key: string | undefined): void {
  addressedKey = key;
  noteEntry(key);
}

/** The session on show, as the screen reports it: the first one of a visit is on show before the store has opened any, and the trail starts from it. */
let shownKey: string | undefined;
export function noteShown(key: string | undefined): void {
  shownKey = key;
}

/** The sessions opened, in order, with no repeat of the one before: what the phone's back key walks (the browser walks its own history, ./historyEntry.ts). */
const trail: string[] = [];

/** Forgets the sessions walked (the screen was left). */
export function clearTrail(): void {
  trail.length = 0;
}

/** Back to the session before this one: false when there is none, and the key then leaves for the previous app. */
export function openPrevious(): boolean {
  if (trail.length < 2) return false;
  trail.pop();
  const before = trail[trail.length - 1];
  if (before === undefined) return false;
  useSessions.getState().open(before);
  return true;
}

/** Whether `key` is an address this store asked for (it stays until `takeEcho`). */
export const isEcho = (key: string | undefined): boolean => key !== undefined && echoes.has(key);
export function takeEcho(key: string | undefined): boolean {
  return key !== undefined && echoes.delete(key);
}

/**
 * The address follows the state once the new thread has been drawn (`ADDRESS_AFTER_MS`), and only for the last session opened: a navigation dispatch re-renders
 * the whole shell, and in the frames of the switch it competes with the thread's own mount and its second wave of rows (a rapid second tap makes the first one's
 * address needless).
 */
const ADDRESS_AFTER_MS = 350;
function followWithAddress(key: string): void {
  followFrame?.();
  let live = true;
  let wait: ReturnType<typeof setTimeout> | undefined;
  followFrame = () => {
    live = false;
    clearTimeout(wait);
  };
  const go = () => {
    // another session was opened, or the person moved the address, since the tap: the address asked for is no longer this one's
    if (!live || useSessions.getState().openKey !== key) return;
    echoes.add(key);
    clearTimeout(echoClear);
    // an address the router did not change (it was there already) is never echoed: forgotten, so a later move to it is the person's
    echoClear = setTimeout(() => echoes.clear(), 1500);
    try {
      // Back and Forward walk between the sessions the person opened: an entry is pushed (./historyEntry.ts), and the one screen takes the new address in it. With no
      // session in the address yet the first one fills that entry in, so Back from it leaves for the previous app and not to a page that shows the same session.
      if (addressedKey !== undefined && addressedKey !== key) pushEntry(key);
      router.setParams({ id: key });
    } catch {
      // no router in a test, or none mounted yet: the state is the truth
      echoes.delete(key);
    }
  };
  wait = setTimeout(go, ADDRESS_AFTER_MS);
}

export const useSessions = create<SessionsState>((set, get) => ({
  byKey: {},
  order: [],
  openKey: undefined,
  seen: {},
  upsert: (sessions) => {
    const next = written(get().byKey, sessions, []);
    if (next) set({ byKey: next, order: orderOf(next) });
  },
  remove: (keys) => {
    const next = written(get().byKey, [], keys);
    if (next) set({ byKey: next, order: orderOf(next) });
  },
  dropHosts: (ids) => {
    for (const id of ids) pushed.delete(id);
    const was = get().byKey;
    const gone = Object.values(was)
      .filter((s) => ids.has(s.hostId))
      .map((s) => s.key);
    if (gone.length === 0) return;
    const next = written(was, [], gone);
    if (next) set({ byKey: next, order: orderOf(next) });
  },
  setAll: (sessions) => {
    const was = get().byKey;
    const next: Record<string, Session> = {};
    const named = new Set(sessions.map((s) => s.key));
    // a row the plane pushed under its session id is the same session as the list's run of it: one key, the list's
    const twin = (s: Session): string | undefined =>
      Object.values(was).find(
        (x) =>
          x.key !== s.key &&
          !named.has(x.key) &&
          x.hostId === s.hostId &&
          ((s.run !== undefined && x.run === s.run) || (s.session !== undefined && x.session === s.session)),
      )?.key;
    const twins = new Set<string>();
    for (const s of sessions) {
      const other = twin(s);
      if (other !== undefined) twins.add(other);
      const plane = pushed.get(s.hostId);
      const live = plane?.has(s.key) ? was[s.key] : other !== undefined ? was[other] : undefined;
      // how it stands now is the plane's, which is pushed as it changes; the list says it as it was when it was asked, to the minute
      const merged = live === undefined ? s : { ...s, state: live.state, at: live.at };
      // one key is one row: where two computers list one session, the owner's record is the one kept (`folded` draws the same one)
      const rival = next[s.key];
      if (rival !== undefined && rival.hostId !== s.hostId && ownerRank(rival) <= ownerRank(s)) continue;
      const held = was[s.key];
      next[s.key] = same(held, merged) && held !== undefined ? held : merged;
      if (other !== undefined) {
        plane?.delete(other);
        plane?.add(s.key);
      }
    }
    // what only the plane names stays: the list is cut to the newest, and a session it leaves out is not gone while its computer still pushes it
    for (const [hostId, keys] of pushed) {
      for (const k of keys) {
        const held = was[k];
        if (held !== undefined && held.hostId === hostId && !(k in next) && !twins.has(k)) next[k] = held;
      }
    }
    listed.clear();
    for (const k of named) listed.add(k);
    const changed = Object.keys(next).length !== Object.keys(was).length || Object.keys(next).some((k) => next[k] !== was[k]);
    if (changed) set({ byKey: next, order: orderOf(next) });
  },
  applyDelta: (frame, hostId) => {
    const was = get().byKey;
    const rows = frame.upserts.map((r) => sessionOfRow(r, hostId));
    const merged = rows.map((row) => {
      const key = keyOfRow(was, row);
      return pushedOver(was[key], row, key);
    });
    const plane = pushed.get(hostId) ?? new Set<string>();
    pushed.set(hostId, plane);
    const gone: string[] = [];
    if (frame.full) {
      const now = new Set(merged.map((s) => s.key));
      for (const k of plane) if (!now.has(k)) gone.push(k);
      plane.clear();
    } else {
      for (const id of frame.removes) {
        const held = Object.values(was).find((s) => s.hostId === hostId && (s.key === id || s.session === id));
        if (held !== undefined) gone.push(held.key);
      }
    }
    for (const s of merged) plane.add(s.key);
    for (const k of gone) plane.delete(k);
    // a session the connection's own list still names is that list's to drop: a push that leaves it out for a moment (a reconnect, a refresh) never takes it away
    // one publish for the whole frame: a list that both changes and drops rows draws its readers once
    const next = written(
      was,
      merged,
      gone.filter((k) => !listed.has(k) && !plane.has(k)),
    );
    if (next) set({ byKey: next, order: orderOf(next) });
  },
  open: (key) => {
    if (get().openKey === key) return;
    benchStart("switch");
    // the session on show when the visit began (the newest, or the one the address named) is where the first Back returns to
    if (trail.length === 0 && shownKey !== undefined && shownKey !== key) trail.push(shownKey);
    set({ openKey: key });
    if (key !== undefined && trail[trail.length - 1] !== key) trail.push(key);
    // the address follows the state; it never decides it (a `replace` would mount the screen again)
    if (key !== undefined) followWithAddress(key);
  },
  showFromHistory: (key) => {
    followFrame?.();
    // the address is `key` now though the router was not told: a later open compares against it
    noteAddress(key);
    if (get().openKey !== key) set({ openKey: key });
  },
  markSeen: (key, at) => {
    if ((get().seen[key] ?? 0) >= at) return;
    set({ seen: { ...get().seen, [key]: at } });
  },
}));

/** The list the sidebar, search, header and composer read: this store's, and no other. */
export const useSessionList = (): readonly Session[] => useSessions(sessionsOf);
/** The list now, for a handler. */
export const sessionList = (): readonly Session[] => sessionsOf(useSessions.getState());

/**
 * The list a reader that is not on screen keeps: the one it last drew, until a session comes or goes. A shut drawer mounts the whole sidebar, and a list
 * that only says how its sessions stand now (a time, a state: every line of a working session) drew every row of it behind the page being read.
 */
export function listWhileUnseen(held: readonly Session[] | undefined, now: readonly Session[]): readonly Session[] {
  if (held === undefined || held === now || held.length !== now.length) return now;
  const keys = new Set(held.map((s) => s.key));
  return now.every((s) => keys.has(s.key)) ? held : now;
}

/** The sessions for a list that is on screen only while `seen` (the sidebar): followed while seen, held still (`listWhileUnseen`) while not, and the newest again the moment it is. */
export function useSessionListWhile(seen: boolean): readonly Session[] {
  const held = useRef<readonly Session[] | undefined>(undefined);
  return useSessions((s) => {
    const now = sessionsOf(s);
    held.current = seen ? now : listWhileUnseen(held.current, now);
    return held.current;
  });
}

/** One session by key: a selector that draws again for that session alone. */
export const useSession = (key: string | undefined): Session | undefined => useSessions((s) => (key === undefined ? undefined : s.byKey[key]));

/** Forgets everything (the connection went away, Remote was turned off). */
export function resetSessions(): void {
  followFrame?.();
  echoes.clear();
  addressedKey = undefined;
  shownKey = undefined;
  noteEntry(undefined);
  trail.length = 0;
  listed.clear();
  pushed.clear();
  useSessions.setState({ byKey: {}, order: [], openKey: undefined, seen: {} });
}

// the edge's word that this page is a guest's comes with the welcome, which may follow a list that was already read
// (a new `byKey` object, as `sessionsOf` keeps its list for one)
onGuestChange(() => useSessions.setState((state) => ({ byKey: { ...state.byKey }, order: orderOf(state.byKey) })));
