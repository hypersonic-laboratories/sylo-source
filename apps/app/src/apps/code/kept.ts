/**
 * What Remote keeps of the person's sessions on this device, in the app's one sealed cache (core/cache): the same encrypted shelf the chat's last messages
 * lie on (IndexedDB under a per-login key on the web, MMKV sealed by the device's keys on a phone), written the same way (`keepInCache`: a moment after a
 * change, flushed when the app goes to the background), wiped the same way (sign-out, another account), and nowhere else. Nothing of it is plaintext on
 * disk, in a cookie, in the address or in the app's settings.
 *
 *   - each session's newest lines (`remote-thread:<host>:<session>`): the last `KEEP_LINES` described lines, the cursor, where the page above begins and
 *     whether anything is above it, and when. Opening the session paints them in its first frame; the `last` read then settles them by line number
 *     (./store.ts `landed`). The newest `KEEP_THREADS` sessions only: the shelf is shared with the chat, and a slot is at most a megabyte.
 *   - one small slot (`code-kept`): the session that was open, where each session was left (the chat's own `Place`, ../../features/chat/retain-place.ts:
 *     the first row in view and how far under the top it sat; a session left at its end keeps none and comes back at its end), and which sessions have a slot.
 *
 * Turning Coding sessions off forgets all of it (`forgetKept`), as does signing out (the shelf is wiped and `onCacheWipe` clears what is held in memory).
 */
import { isWorkSource } from "@sylo/protocol/client/work-source";
import { create } from "zustand";

import { dropCached, flushCache, isCacheOpen, keepInCache, onCacheOpen, onCacheWipe, readCached } from "@/core/cache/cache";
import { type Place, type StartAt, startFrom } from "@/features/chat/retain-place";

import type { LineAt, SyloMark } from "./model";
import { WORDS_SLOT } from "./words";

export const KEPT_SLOT = "code-kept";
const THREAD_KIND = "remote-thread";
const VERSION = 1;
/** A session's slot is version 2: version 1 slots that left lines out kept where they begin as a count, which is no place the host can read above, so they are not read. */
const THREAD_VERSION = 2;
/** The most lines kept of a session, and the most characters in them (a line may be 12,000): under the shelf's megabyte a slot may take. */
export const KEEP_LINES = 600;
export const KEEP_CHARS = 240_000;
/** The sessions that keep lines, newest first, and the places kept (one per session left part way up). */
export const KEEP_THREADS = 8;
export const KEEP_PLACES = 40;
/** A session's lines older than this are not painted: the host lists no session older than a week, and what lay there is long since read. */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** What is kept of a session's lines. `above`: the number (from 1) of the first line held, as the host says it, or 0 when lines were left out and it is not known; `earlier`: whether lines lie above it. */
export interface KeptThread {
  readonly v: 2;
  readonly host: string;
  readonly key: string;
  readonly lines: readonly string[];
  readonly cursor: number;
  readonly above: number;
  readonly earlier: boolean;
  /** The place of the first line held in the count a row is keyed by (the thread's `top`): painted at it, a row has the key it had, so a kept place still names its row. 0 when not said. */
  readonly top?: number | undefined;
  /** The held lines your Sylo sent (capability `remote_by_sylo`), by the same count as `top`: painted from the cache, they show as its words at once, not as the person's until a read says so. */
  readonly sylo?: readonly SyloMark[] | undefined;
  /** When the held lines were said (capability `remote_line_times`), by the same count as `top`: painted from the cache, the time between messages is the one the last read gave. */
  readonly ats?: readonly LineAt[] | undefined;
  /** When it was written (ms). */
  readonly at: number;
}

export type KeptPlace = Place & { readonly at: number };

/** A session's slot of lines, as the index names it. */
export interface KeptSlot {
  readonly host: string;
  readonly key: string;
  readonly at: number;
}

/** What the small slot holds. */
export interface KeptIndex {
  readonly v: 1;
  /** The session that was open. */
  readonly open?: string | undefined;
  /** The sessions that have a slot of lines, by the slot's name (the computer and the session): which they are, and when the slot was last written. */
  readonly threads: Readonly<Record<string, KeptSlot>>;
  readonly places: Readonly<Record<string, KeptPlace>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

const isMark = (value: unknown): value is SyloMark =>
  isRecord(value) && typeof value.line === "number" && Number.isFinite(value.line) && (value.from === undefined || isWorkSource(value.from));

const isAt = (value: unknown): value is LineAt =>
  isRecord(value) && typeof value.line === "number" && Number.isFinite(value.line) && typeof value.at === "number" && Number.isFinite(value.at) && value.at > 0;

export function isKeptThread(value: unknown): value is KeptThread {
  return (
    isRecord(value) &&
    value.v === THREAD_VERSION &&
    typeof value.host === "string" &&
    typeof value.key === "string" &&
    Array.isArray(value.lines) &&
    value.lines.length <= KEEP_LINES &&
    value.lines.every((line) => typeof line === "string") &&
    isCount(value.cursor) &&
    isCount(value.above) &&
    typeof value.earlier === "boolean" &&
    (value.top === undefined || (typeof value.top === "number" && Number.isFinite(value.top))) &&
    (value.sylo === undefined || (Array.isArray(value.sylo) && value.sylo.length <= KEEP_LINES && value.sylo.every(isMark))) &&
    (value.ats === undefined || (Array.isArray(value.ats) && value.ats.length <= KEEP_LINES && value.ats.every(isAt))) &&
    isCount(value.at)
  );
}

const isPlace = (value: unknown): value is KeptPlace =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.offset === "number" &&
  Number.isFinite(value.offset) &&
  (value.last === undefined || typeof value.last === "string") &&
  (value.begins === undefined ||
    (isRecord(value.begins) && typeof value.begins.id === "string" && typeof value.begins.offset === "number" && Number.isFinite(value.begins.offset))) &&
  isCount(value.at);

export function isKeptIndex(value: unknown): value is KeptIndex {
  return (
    isRecord(value) &&
    value.v === VERSION &&
    (value.open === undefined || typeof value.open === "string") &&
    isRecord(value.threads) &&
    Object.values(value.threads).every((each) => isRecord(each) && typeof each.host === "string" && typeof each.key === "string" && isCount(each.at)) &&
    isRecord(value.places) &&
    Object.values(value.places).every(isPlace)
  );
}

/** A slot's name takes a kind and at most two ids of `A-Za-z0-9_./-`: a host's or a session's id, as it is, when it is one; anything else is made one. */
const part = (id: string): string => id.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 96) || "_";
export const slotOf = (host: string, key: string): string => `${THREAD_KIND}:${part(host)}:${part(key)}`;

/**
 * The newest lines that fit what a slot keeps, with where they begin (`above`, from 1) and whether lines lie above them. The host numbers a transcript's RAW lines and
 * describes only some, so the number of the first line kept cannot be told from how many lines were left out: when any were, `above` is 0, "not known", and what is
 * read of the page above waits for the newest page to say it (a count added to the host's number would put the page above in the wrong place, and lines would be lost).
 */
export function bounded(
  lines: readonly string[],
  above: number | undefined,
  earlier: boolean,
): { readonly lines: readonly string[]; readonly above: number; readonly earlier: boolean } {
  const floor = Math.max(0, lines.length - KEEP_LINES);
  let start = lines.length;
  let chars = 0;
  for (let i = lines.length - 1; i >= floor; i--) {
    chars += lines[i]?.length ?? 0;
    // the newest line is always kept, whole
    if (chars > KEEP_CHARS && start < lines.length) break;
    start = i;
  }
  return { lines: start === 0 ? lines : lines.slice(start), above: start > 0 ? 0 : (above ?? 1), earlier: earlier || start > 0 };
}

interface KeptState {
  open: string | undefined;
  threads: KeptIndex["threads"];
  places: KeptIndex["places"];
  setOpen: (key: string | undefined) => void;
  /** Where `key` was left; `null` for the end, which keeps nothing. */
  setPlace: (key: string, place: Place | null) => void;
  /** The session `key` on `host` has a slot of lines now: the oldest beyond `KEEP_THREADS` are given back (their slots dropped by the caller). Gives the slots that went. */
  note: (key: string, host: string) => readonly KeptSlot[];
  reset: () => void;
}

const EMPTY: Pick<KeptState, "open" | "threads" | "places"> = { open: undefined, threads: {}, places: {} };

const newest = <T extends { readonly at: number }>(entries: Readonly<Record<string, T>>, count: number): Record<string, T> =>
  Object.fromEntries(
    Object.entries(entries)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, count),
  );

export const useKept = create<KeptState>((set, get) => ({
  ...EMPTY,
  setOpen: (key) => {
    if (get().open !== key) set({ open: key });
  },
  setPlace: (key, place) =>
    set((s) => {
      if (place === null) {
        if (s.places[key] === undefined) return s;
        const { [key]: _gone, ...rest } = s.places;
        return { places: rest };
      }
      const was = s.places[key];
      if (was !== undefined && was.id === place.id && was.offset === place.offset && was.last === place.last) return s;
      return { places: newest({ ...s.places, [key]: { ...place, at: Date.now() } }, KEEP_PLACES) };
    }),
  note: (key, host) => {
    const all = newest({ ...get().threads, [slotOf(host, key)]: { host, key, at: Date.now() } }, Number.POSITIVE_INFINITY);
    const kept = newest(all, KEEP_THREADS);
    const gone = Object.entries(all)
      .filter(([slot]) => kept[slot] === undefined)
      .map(([, each]) => each);
    set({ threads: kept });
    return gone;
  },
  reset: () => set({ ...EMPTY }),
}));

/** Where a session's list starts when it is put back on screen: the row it was left at, if the session still has it, and whether newer rows came since. Null place: its end. */
export function startOf(place: Place | undefined, rows: readonly { readonly id: string }[]): StartAt | undefined {
  return startFrom(place, rows);
}

/**
 * What to keep of where a session's list stands: the place measured (`placeOf`) while the reader is away from its end, and "the end" (null, nothing kept) whenever
 * the reader is not: the list follows its end for a reader who has not left it, and a place kept from a moment it stood a few rows short (a long list whose rows
 * above were still being measured, a jump to the latest that landed short) would bring the session back part way up. A place kept as the end is the end, never
 * an offset. Undefined: nothing to say (the list has no rows or no size yet).
 */
export function placeToKeep(away: boolean, measured: Place | null | undefined): Place | null | undefined {
  if (!away) return measured === undefined ? undefined : null;
  return measured;
}

/** What the screen shows when it names no session: the one that was open while the host still lists it (or before the list has come), else nothing. */
export function rememberedOpen(open: string | undefined, listed: readonly string[], loaded: boolean): string | undefined {
  if (open === undefined) return undefined;
  return !loaded || listed.includes(open) ? open : undefined;
}

/**
 * The session Remote shows: the one the address names (a list tap, a deep link and a new session all arrive as one) always wins; an address that names none
 * shows the one that was left open while it is still listed, else the one already on show while it is still listed, else the default (the newest). The
 * newest is followed only when nothing is on show: a thread being read is never swapped by a newer session arriving, which just appears in the list.
 */
export function chosenSession(input: {
  readonly named: string | undefined;
  readonly left: string | undefined;
  readonly listed: readonly string[];
  readonly loaded: boolean;
  /** what the screen showed last, so a default pick holds still */
  readonly shown?: string | undefined;
  readonly first: string | undefined;
}): string | undefined {
  const holding = input.shown !== undefined && input.listed.includes(input.shown) ? input.shown : undefined;
  return input.named ?? rememberedOpen(input.left, input.listed, input.loaded) ?? holding ?? input.first;
}

/**
 * The person opened `key`: it is the one to come back to. Written to the shelf at once, not a moment later (`keepInCache` waits `WRITE_AFTER_MS`, and a
 * page reloaded or an app killed inside that moment would take the change with it): a switch is rare and small.
 */
export function keepOpen(key: string | undefined): void {
  if (useKept.getState().open === key) return;
  useKept.getState().setOpen(key);
  flushCache();
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The small slot

let index: { stop: () => void } | undefined;

/**
 * Keeps the open session, the places and the index of slots in the cache: restored under anything set since it opened. One for the run, whoever asks first;
 * the stop it gives lets go of it.
 */
export function keepIndex(): () => void {
  index ??= { stop: startIndex() };
  return stopIndex;
}

function stopIndex(): void {
  index?.stop();
  index = undefined;
}

/** The index keeper made new: what it had waiting to write (a change of the last moments) is never written. */
function restartIndex(): void {
  if (index === undefined) return;
  index.stop();
  index.stop = startIndex();
}

function startIndex(): () => void {
  let last: { readonly of: readonly unknown[]; readonly value: KeptIndex } | undefined;
  return keepInCache(useKept, KEPT_SLOT, {
    renamedFrom: "remote-kept",
    pick: (state): KeptIndex => {
      const of = [state.open, state.threads, state.places];
      if (last === undefined || last.of.some((each, i) => each !== of[i])) {
        last = { of, value: { v: VERSION, open: state.open, threads: state.threads, places: state.places } };
      }
      return last.value;
    },
    isValue: isKeptIndex,
    restore: (kept) => {
      const all = { ...kept.threads, ...useKept.getState().threads };
      const threads = newest(all, KEEP_THREADS);
      // what the index held beyond the newest few has no entry now: its slot goes with it
      for (const [slot, each] of Object.entries(all)) {
        if (threads[slot] === undefined) dropCached(slotOf(each.host, each.key));
      }
      useKept.setState((s) => ({
        open: s.open ?? kept.open,
        threads,
        places: newest({ ...kept.places, ...s.places }, KEEP_PLACES),
      }));
    },
    hasLive: () => false,
    worth: (value) => value.open !== undefined || Object.keys(value.threads).length > 0 || Object.keys(value.places).length > 0,
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// A session's lines

/** What a thread must show for `keepThread` to read it: Remote's store, narrowed (so this file needs none of the store's code). */
export interface ThreadFacts {
  readonly lines: readonly string[];
  readonly cursor: number;
  readonly above?: number | undefined;
  readonly top: number;
  readonly syloSaid?: readonly SyloMark[] | undefined;
  readonly ats?: readonly LineAt[] | undefined;
  readonly hasEarlier: boolean;
  readonly loaded: boolean;
  readonly settled: boolean;
  /** Painted from the cache and not yet settled by a read: nothing to write, it is what the slot holds. */
  readonly cached?: true | undefined;
}
interface ThreadSource {
  getState(): { readonly threads: Readonly<Record<string, ThreadFacts>> };
  subscribe(
    listener: (
      state: { readonly threads: Readonly<Record<string, ThreadFacts>> },
      previous: { readonly threads: Readonly<Record<string, ThreadFacts>> },
    ) => void,
  ): () => void;
}

/** A forget that waits for the cache to open (`forgetKept`): Remote turned on again before that cancels it. */
let waitingForget: (() => void) | undefined;

const NOTHING: KeptThread = { v: THREAD_VERSION, host: "", key: "", lines: [], cursor: 0, above: 1, earlier: false, at: 0 };
const keepers = new Map<string, () => void>();

/**
 * Keeps `key`'s lines in the cache from now on, a moment after they change (never what the cache painted, never an unsettled first read): the thread's own
 * facts are read as they are, and the slot is written whole, sealed, in place of what it held.
 */
export function keepThread(source: ThreadSource, key: string, host: string, hostNow: () => string | undefined = () => host): void {
  waitingForget?.();
  const slot = slotOf(host, key);
  // opened again: it is the newest
  for (const gone of useKept.getState().note(key, host)) letGo(gone);
  if (keepers.has(slot)) return;
  let memo: { readonly of: readonly unknown[]; readonly value: KeptThread } | undefined;
  const stop = keepInCache(source, slot, {
    pick: (state): KeptThread => {
      const thread = state.threads[key];
      // a session that the list now puts on another computer is not this slot's
      if (thread === undefined || !thread.loaded || !thread.settled || thread.cached === true || thread.lines.length === 0 || hostNow() !== host)
        return NOTHING;
      const of = [thread.lines, thread.cursor, thread.above, thread.hasEarlier, thread.top, thread.syloSaid, thread.ats];
      if (memo === undefined || memo.of.some((each, i) => each !== of[i])) {
        const kept = bounded(thread.lines, thread.above, thread.hasEarlier);
        // the slot's first line is as many places further on in the count as lines were left out; marks on lines it leaves out go with them
        const top = thread.top + (thread.lines.length - kept.lines.length);
        const sylo = (thread.syloSaid ?? []).filter((mark) => mark.line >= top && mark.line < top + kept.lines.length);
        const ats = (thread.ats ?? []).filter((mark) => mark.line >= top && mark.line < top + kept.lines.length);
        memo = {
          of,
          value: {
            v: THREAD_VERSION,
            host,
            key,
            lines: kept.lines,
            cursor: thread.cursor,
            above: kept.above,
            earlier: kept.earlier,
            // the lines the slot leaves out were the first ones: its first line is that many places further on in the count
            top,
            ...(sylo.length === 0 ? {} : { sylo }),
            ...(ats.length === 0 ? {} : { ats }),
            at: Date.now(),
          },
        };
      }
      return memo.value;
    },
    isValue: isKeptThread,
    // read when the session is opened (`readKeptThread`), not all at launch
    restore: () => {},
    hasLive: () => true,
    worth: (value) => value.lines.length > 0,
  });
  keepers.set(slot, stop);
}

/** Whether the session `key` on `host` is being kept now (its slot has a keeper). */
export function isKeeping(host: string, key: string): boolean {
  return keepers.has(slotOf(host, key));
}

/** A slot the index gave back: it is no longer kept, and what it held leaves the shelf. */
function letGo({ host, key }: KeptSlot): void {
  const slot = slotOf(host, key);
  keepers.get(slot)?.();
  keepers.delete(slot);
  dropCached(slot);
}

/** The computer the index names for the session `key`, the newest when it names more than one: for a launch that opens a session before the list says where it is. */
export function keptHostOf(key: string): string | undefined {
  return Object.values(useKept.getState().threads)
    .filter((each) => each.key === key)
    .sort((a, b) => b.at - a.at)[0]?.host;
}

/** What the cache holds of the session `key` on `host`, when it holds some that are still worth painting: read from the slot the index names for that computer and session. */
export function readKeptThread(key: string, host: string, now: number = Date.now()): KeptThread | undefined {
  const slot = slotOf(host, key);
  const named = useKept.getState().threads[slot];
  if (named === undefined) return undefined;
  const kept = readCached(slot, isKeptThread);
  // a slot another session's id was made into, or one that is gone stale, paints nothing
  return kept !== undefined && kept.key === key && kept.host === host && now - kept.at <= KEEP_MS ? kept : undefined;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Forgetting

/**
 * One session deleted: its lines, its place and its open key leave this device (the slot for every computer it was kept on, its place, and the
 * mark that it was open). Nothing else is touched: the other sessions keep theirs. Written to the shelf as the change is made.
 */
export function forgetKeptSession(key: string): void {
  const slots = Object.entries(useKept.getState().threads).filter(([, each]) => each.key === key);
  for (const [slot, each] of slots) {
    keepers.get(slot)?.();
    keepers.delete(slot);
    dropCached(slotOf(each.host, each.key));
  }
  useKept.setState((s) => {
    const { [key]: _place, ...places } = s.places;
    const threads = Object.fromEntries(Object.entries(s.threads).filter(([, each]) => each.key !== key));
    return { threads, places, open: s.open === key ? undefined : s.open };
  });
}

function stopAll(): void {
  for (const stop of keepers.values()) stop();
  keepers.clear();
}

/**
 * Coding sessions turned off: every slot Remote kept is dropped from the cache, the index with them, and what is held in memory goes too. When the cache is
 * not open yet (a launch that finds Remote off) the same is done the moment it opens, once it has given the index back, if `stillOff` then says Remote is
 * still off (a screen that turned it on, or a scripted host, meanwhile keeps what it has).
 */
export function forgetKept(stillOff: () => boolean = () => true): void {
  const drop = () => {
    for (const { host, key } of Object.values(useKept.getState().threads)) dropCached(slotOf(host, key));
    dropCached(KEPT_SLOT);
    dropCached(WORDS_SLOT);
    stopAll();
    useKept.getState().reset();
    // a change of the last moments was waiting to write the index again: it is not
    restartIndex();
  };
  if (isCacheOpen()) {
    drop();
    return;
  }
  waitingForget?.();
  const stop = onCacheOpen(() => {
    waitingForget?.();
    if (stillOff()) drop();
  });
  waitingForget = () => {
    stop();
    waitingForget = undefined;
  };
}

// signing out, or another account on this device: the shelf is wiped; what is held in memory goes with it, and nothing waits to be written
onCacheWipe(() => {
  stopAll();
  useKept.getState().reset();
});
