/**
 * The list of sessions Remote last saw, kept on this device in the app's sealed cache (core/cache): the computers and the sessions on them, so a cold start
 * draws the sessions and the open thread in its first frame and not a bare canvas while the connection comes up (the way Feed and Tasks draw what they last
 * had). Wiped with the cache at sign-out and forgotten when Remote is turned off (`forgetKeptList`, called from ./turnedOff.ts).
 *
 * What is painted from here is a picture and nothing more: ./store.ts shows it as the snapshot until the source's own first list, marks it as not live (a
 * kept snapshot has no questions to answer, no computer that is online, and nothing in it is sent to), and replaces it with that list. Bounded and checked on
 * read: a shape this build does not know, or a list older than a week (the computer lists no session older than that), paints nothing.
 */
import { create } from "zustand";

import { dropCached, isCacheOpen, keepInCache, onCacheOpen, onCacheWipe } from "@/core/cache/cache";
import type { HarnessId } from "./harness";
import type { CodeState, Host, Session } from "./model";

export const LIST_SLOT = "code-list";
// 2: a computer with no name of its own is kept with an empty label, never the fallback word in the language shown when it was kept
const VERSION = 2;
/** The most sessions and computers kept (the newest sessions), and the longest a title or a folder is. */
export const KEEP_SESSIONS = 60;
export const KEEP_HOSTS = 8;
const TEXT_MAX = 300;
/** A kept list older than this paints nothing, and a session in it older than this is left out: the computer lists none older (as ./kept.ts `KEEP_MS`). */
export const LIST_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

export interface KeptList {
  readonly v: 2;
  /** When the list was seen (ms). */
  readonly at: number;
  readonly hosts: readonly Host[];
  readonly sessions: readonly Session[];
}

const STATES: ReadonlySet<string> = new Set<CodeState>(["working", "waiting", "asking", "needs_computer", "ended", "offline"]);
const HARNESSES: ReadonlySet<string> = new Set<HarnessId>(["claude", "codex"]);
const ACCESS: ReadonlySet<string> = new Set(["desktop", "documents", "downloads", "icloud"]);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max = TEXT_MAX): value is string => typeof value === "string" && value.length <= max;
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function isHost(value: unknown): value is Host {
  return (
    isRecord(value) &&
    isText(value.id, 100) &&
    value.id !== "" &&
    isText(value.label, 100) &&
    typeof value.online === "boolean" &&
    (value.machine === undefined || isText(value.machine, 100)) &&
    Array.isArray(value.harnesses) &&
    value.harnesses.length <= 4 &&
    value.harnesses.every((h) => isRecord(h) && typeof h.id === "string" && HARNESSES.has(h.id))
  );
}

function isSession(value: unknown): value is Session {
  return (
    isRecord(value) &&
    isText(value.key, 100) &&
    value.key !== "" &&
    isText(value.hostId, 100) &&
    (value.run === undefined || isText(value.run, 100)) &&
    (value.session === undefined || isText(value.session, 100)) &&
    // a session is a run or one of the person's own, and its key is whichever it is
    (value.run ?? value.session) === value.key &&
    (value.resumes === undefined || isText(value.resumes, 100)) &&
    (value.readable === undefined || value.readable === false) &&
    (value.access === undefined || (typeof value.access === "string" && ACCESS.has(value.access))) &&
    isText(value.folder) &&
    isText(value.title) &&
    typeof value.state === "string" &&
    STATES.has(value.state) &&
    isTime(value.at) &&
    typeof value.harness === "string" &&
    HARNESSES.has(value.harness)
  );
}

export function isKeptList(value: unknown): value is KeptList {
  return (
    isRecord(value) &&
    value.v === VERSION &&
    isTime(value.at) &&
    Array.isArray(value.hosts) &&
    value.hosts.length <= KEEP_HOSTS &&
    value.hosts.every(isHost) &&
    Array.isArray(value.sessions) &&
    value.sessions.length <= KEEP_SESSIONS &&
    value.sessions.every(isSession)
  );
}

/** What is worth keeping of a list: the newest `KEEP_SESSIONS` sessions of the last week, the first `KEEP_HOSTS` computers, each in the shape kept (nothing a snapshot carries beyond it). */
export function listToKeep(input: { readonly hosts: readonly Host[]; readonly sessions: readonly Session[] }, now: number): KeptList {
  const sessions = [...input.sessions]
    .filter((s) => now - s.at <= LIST_KEEP_MS)
    .sort((a, b) => b.at - a.at)
    .slice(0, KEEP_SESSIONS)
    .map(
      (s): Session => ({
        key: s.key,
        hostId: s.hostId,
        run: s.run,
        session: s.session,
        ...(s.resumes === undefined ? {} : { resumes: s.resumes }),
        ...(s.readable === false ? { readable: false as const } : {}),
        ...(s.access === undefined ? {} : { access: s.access }),
        folder: s.folder.slice(0, TEXT_MAX),
        title: s.title.slice(0, TEXT_MAX),
        state: s.state,
        at: s.at,
        harness: s.harness,
      }),
    );
  const hosts = input.hosts.slice(0, KEEP_HOSTS).map(
    (h): Host => ({
      id: h.id,
      // "Your Mac" is said in the language shown when it is drawn: kept as a name, it stayed in the language of the moment it was kept
      label: h.unnamed === true ? "" : h.label.slice(0, 100),
      online: h.online,
      harnesses: h.harnesses.map((x) => ({ id: x.id })),
      ...(h.machine === undefined ? {} : { machine: h.machine }),
    }),
  );
  return { v: VERSION, at: now, hosts, sessions };
}

/** The list as it stands now: a session older than a week by its own time is left out, whatever the list's (the list is up to a week old when it is read, its sessions older). */
export function freshList(list: KeptList, now: number): KeptList {
  const sessions = list.sessions.filter((s) => now - s.at <= LIST_KEEP_MS);
  return sessions.length === list.sessions.length ? list : { ...list, sessions };
}

const NONE: KeptList = { v: VERSION, at: 0, hosts: [], sessions: [] };

interface ListState {
  /** What was last seen (`at` 0: nothing kept yet, or Remote turned off). */
  readonly list: KeptList;
  /** The list the source gave, kept. */
  keep: (input: { readonly hosts: readonly Host[]; readonly sessions: readonly Session[] }) => void;
  clear: () => void;
}

export const useListKept = create<ListState>((set) => ({
  list: NONE,
  keep: (input) => set({ list: listToKeep(input, Date.now()) }),
  clear: () => set({ list: NONE }),
}));

/** Whether a kept list is there to paint. */
export function hasKeptList(list: KeptList, now = Date.now()): boolean {
  return now - list.at <= LIST_KEEP_MS && (list.sessions.length > 0 || list.hosts.length > 0);
}

let keeping: (() => void) | undefined;

function start(): () => void {
  return keepInCache(useListKept, LIST_SLOT, {
    renamedFrom: "remote-list",
    pick: (state) => state.list,
    isValue: (value): value is KeptList => isKeptList(value),
    // under anything seen since the cache opened
    restore: (kept) => useListKept.setState((s) => (s.list.at === 0 ? { list: freshList(kept, Date.now()) } : s)),
    hasLive: (state) => state.list.at !== 0,
    worth: (value) => value.at !== 0,
  });
}

/** Keeps the store in its slot: restored when the cache opens, written a moment after each change. One for the run, whoever asks first; the stop it gives lets go of it. */
export function keepList(): () => void {
  keeping ??= start();
  return () => {
    keeping?.();
    keeping = undefined;
  };
}

/**
 * Remote turned off: what it kept of the list goes from memory and from the cache, and a write that was waiting goes with it. When the cache is not open yet (a
 * launch that finds Remote off) the same is done the moment it opens, if `stillOff` then says Remote is still off (as ./kept.ts `forgetKept`).
 */
export function forgetKeptList(stillOff: () => boolean = () => true): void {
  const drop = () => {
    const was = keeping !== undefined;
    keeping?.();
    useListKept.getState().clear();
    dropCached(LIST_SLOT);
    keeping = was ? start() : undefined;
  };
  if (isCacheOpen()) {
    drop();
    return;
  }
  waiting?.();
  const stop = onCacheOpen(() => {
    waiting?.();
    if (stillOff()) drop();
  });
  waiting = () => {
    stop();
    waiting = undefined;
  };
}

let waiting: (() => void) | undefined;

// signing out, or another account on this device: the shelf is wiped; what is held in memory goes with it
onCacheWipe(() => {
  useListKept.getState().clear();
});
