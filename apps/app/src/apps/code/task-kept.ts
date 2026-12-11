/**
 * What Remote keeps of a background task's lines on this device, in the app's one sealed cache (core/cache): the shelf a session's lines lie on (./kept.ts),
 * written the same way (`keepInCache`: a moment after a change, flushed when the app goes to the background), sealed by the same sealer, wiped the same way (sign-out,
 * another account), and nowhere else. A task opened before paints from its slot in the first frame (`readKeptTask`), and the read behind it merges into what
 * it painted from the host's cursor it kept (./task-lines.ts).
 *
 *   - one slot a task (`code-task:<host>:<session>.<task>`): the newest lines held, where the first of them stands in the host's count, whether lines lie above it,
 *     the brief, the heights the rows were drawn at (./task-sizes.ts: so the page opens with nothing to measure), and when. The newest `KEEP_TASKS` tasks only; a slot is at most a megabyte, and a task's words are no more than the session's own.
 *   - one small slot (`code-tasks`): which tasks have a slot, so the oldest are given back and `forgetKeptTasks` can drop them all.
 *
 * What a task kept is what its session's lines keep: nothing new is stored and nothing leaves the device.
 */
import { create } from "zustand";

import { dropCached, isCacheOpen, keepInCache, onCacheOpen, onCacheWipe, readCached, writeCached } from "@/core/cache/cache";

import { type Cut, cutTo, type TaskWindow } from "./task-lines";
import { KEEP_TASK_SIZES, type KeptSizes } from "./task-sizes";

export const TASKS_SLOT = "code-tasks";
const TASK_KIND = "code-task";
const VERSION = 1;
/**
 * The shape of a task's slot. 2: the host's cursor and the page cuts are kept (./task-lines.ts), so the read behind the copy goes on from the host's own cursor. A slot of
 * the first shape numbered its lines by their count, which is not a host number: it paints nothing and is written over by the next read.
 */
const TASK_VERSION = 2;
/** The most lines kept of a task, and the most characters in them (a line may be 12,000): well under the megabyte a slot may take. */
export const KEEP_TASK_LINES = 400;
export const KEEP_TASK_CHARS = 240_000;
/** The tasks that keep lines, newest first. */
export const KEEP_TASKS = 12;
/** A task's lines older than this are not painted: the host lists no session older than a week. */
export const KEEP_TASK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What is kept of a task. `top`: the key number of the first line held; `earlier`: whether lines lie above it; `cursor`: the host's own `after` for what follows the last
 * line; `cuts`: where pages joined, the first at 0 (./task-lines.ts).
 */
export interface KeptTask {
  readonly v: 2;
  readonly host: string;
  readonly session: string;
  readonly task: string;
  readonly lines: readonly string[];
  readonly top: number;
  readonly earlier: boolean;
  readonly cursor: number;
  readonly cuts: readonly Cut[];
  /** What was said to the task (its line 1), when the lines held do not begin there. */
  readonly brief?: string | undefined;
  /** The heights its rows were drawn at, at a window width (./task-sizes.ts): the page opens with nothing to measure. No word of the task is in it. */
  readonly sizes?: KeptSizes | undefined;
  /** When it was written (ms). */
  readonly at: number;
}

/** What the small slot holds: the tasks that have a slot, by the slot's name. */
export interface KeptTaskIndex {
  readonly v: 1;
  readonly tasks: Readonly<Record<string, { readonly host: string; readonly session: string; readonly task: string; readonly at: number }>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

export function isKeptSizes(value: unknown): value is KeptSizes {
  if (!isRecord(value) || !isCount(value.w) || value.w <= 0 || !isCount(value.f) || value.f <= 0 || !isRecord(value.h)) return false;
  const heights = Object.values(value.h);
  return heights.length <= KEEP_TASK_SIZES && heights.every((each) => isCount(each) && each > 0 && each < 100_000);
}

const isCut = (value: unknown, lines: number): value is Cut => isRecord(value) && isCount(value.at) && value.at <= lines && isCount(value.before);

export function isKeptTask(value: unknown): value is KeptTask {
  return (
    isRecord(value) &&
    value.v === TASK_VERSION &&
    typeof value.host === "string" &&
    typeof value.session === "string" &&
    typeof value.task === "string" &&
    Array.isArray(value.lines) &&
    value.lines.length <= KEEP_TASK_LINES &&
    value.lines.every((line) => typeof line === "string") &&
    Number.isSafeInteger(value.top) &&
    typeof value.earlier === "boolean" &&
    isCount(value.cursor) &&
    Array.isArray(value.cuts) &&
    value.cuts.length >= 1 &&
    value.cuts.length <= KEEP_TASK_LINES + 1 &&
    value.cuts.every((cut) => isCut(cut, (value.lines as readonly unknown[]).length)) &&
    (value.cuts[0] as Cut).at === 0 &&
    value.cuts.every((cut, i) => i === 0 || (cut as Cut).at >= ((value.cuts as Cut[])[i - 1] as Cut).at) &&
    (value.brief === undefined || typeof value.brief === "string") &&
    isCount(value.at)
  );
}

export function isKeptTaskIndex(value: unknown): value is KeptTaskIndex {
  return (
    isRecord(value) &&
    value.v === VERSION &&
    isRecord(value.tasks) &&
    Object.values(value.tasks).every(
      (each) => isRecord(each) && typeof each.host === "string" && typeof each.session === "string" && typeof each.task === "string" && isCount(each.at),
    )
  );
}

/** A slot's name takes a kind and at most two ids of `A-Za-z0-9_./-`: an id as it is when it is one; anything else is made one. */
const part = (id: string, most: number): string => id.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, most) || "_";
/** A task's slot before the rename from Remote to Code. */
const OLD_TASK_KIND = "remote-task";
const renamedSlot = (slot: string): string => (slot.startsWith(`${OLD_TASK_KIND}:`) ? `${TASK_KIND}${slot.slice(OLD_TASK_KIND.length)}` : slot);

/** Moves a task's slot from its old name to its new one, once: written under the new name, then dropped. Nothing is read again once the old one is gone. */
function moveTaskSlot(slot: string): void {
  const next = renamedSlot(slot);
  if (next === slot) return;
  if (readCached(next, isKeptTask) === undefined) {
    const old = readCached(slot, isKeptTask);
    if (old !== undefined && !writeCached(next, old)) return;
  }
  dropCached(slot);
}

export const slotOfTask = (host: string, session: string, task: string): string => `${TASK_KIND}:${part(host, 96)}:${part(session, 47)}.${part(task, 48)}`;

/** The newest lines of `win` that fit what a slot keeps, from a page boundary, with where they begin and whether lines lie above them. */
export function boundedTask(win: TaskWindow): TaskWindow {
  const floor = Math.max(0, win.lines.length - KEEP_TASK_LINES);
  let start = win.lines.length;
  let chars = 0;
  for (let i = win.lines.length - 1; i >= floor; i -= 1) {
    chars += win.lines[i]?.length ?? 0;
    // the newest line is always kept, whole
    if (chars > KEEP_TASK_CHARS && start < win.lines.length) break;
    start = i;
  }
  return cutTo(win, start);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The index

interface IndexState {
  tasks: KeptTaskIndex["tasks"];
  /** `slot` is the newest now: the oldest beyond `KEEP_TASKS` are given back, and come back here. */
  note: (slot: string, of: { host: string; session: string; task: string }) => readonly string[];
  reset: () => void;
}

const useIndex = create<IndexState>((set, get) => ({
  tasks: {},
  note: (slot, of) => {
    const all = Object.entries({ ...get().tasks, [slot]: { ...of, at: Date.now() } }).sort(([, a], [, b]) => b.at - a.at);
    const kept = Object.fromEntries(all.slice(0, KEEP_TASKS));
    set({ tasks: kept });
    return all.slice(KEEP_TASKS).map(([gone]) => gone);
  },
  reset: () => set({ tasks: {} }),
}));

let indexKeeper: (() => void) | undefined;

function keepIndex(): void {
  if (indexKeeper !== undefined) return;
  indexKeeper = keepInCache(useIndex, TASKS_SLOT, {
    renamedFrom: "remote-tasks",
    pick: (state): KeptTaskIndex => ({ v: VERSION, tasks: state.tasks }),
    isValue: isKeptTaskIndex,
    restore: (kept) => {
      for (const old of Object.keys(kept.tasks)) moveTaskSlot(old);
      const moved = Object.fromEntries(Object.entries(kept.tasks).map(([slot, of]) => [renamedSlot(slot), of]));
      const all = Object.entries({ ...moved, ...useIndex.getState().tasks }).sort(([, a], [, b]) => b.at - a.at);
      for (const [gone] of all.slice(KEEP_TASKS)) dropCached(gone);
      useIndex.setState({ tasks: Object.fromEntries(all.slice(0, KEEP_TASKS)) });
    },
    hasLive: () => false,
    worth: (value) => Object.keys(value.tasks).length > 0,
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// A task's lines

/** What a task's entry must show for `keepTask` to read it: the store's, narrowed (so this file needs none of the store's code). */
export interface TaskFacts {
  readonly window: TaskWindow | undefined;
  readonly brief: string | undefined;
  /** The heights its rows were drawn at (./task-sizes.ts). */
  readonly sizes: KeptSizes | undefined;
  readonly settled: boolean;
  /** Painted from the cache and not yet settled by a read: nothing to write, it is what the slot holds. */
  readonly cached: boolean;
}
interface TaskSource {
  getState(): { readonly entries: Readonly<Record<string, TaskFacts | undefined>> };
  subscribe(
    listener: (
      state: { readonly entries: Readonly<Record<string, TaskFacts | undefined>> },
      previous: { readonly entries: Readonly<Record<string, TaskFacts | undefined>> },
    ) => void,
  ): () => void;
}

const NOTHING: KeptTask = {
  v: TASK_VERSION,
  host: "",
  session: "",
  task: "",
  lines: [],
  top: 1,
  earlier: false,
  cursor: 0,
  cuts: [{ at: 0, before: 1 }],
  at: 0,
};
const keepers = new Map<string, () => void>();

/**
 * Keeps the task's lines in the cache from now on, a moment after they change (never what the cache painted, never an unsettled first read): the store's entry is
 * read as it is, and the slot is written whole, sealed, in place of what it held. Once per task and run; the slot is the newest of the index again.
 */
export function keepTask(source: TaskSource, entry: string, of: { host: string; session: string; task: string }): void {
  keepIndex();
  const slot = slotOfTask(of.host, of.session, of.task);
  for (const gone of useIndex.getState().note(slot, of)) {
    keepers.get(gone)?.();
    keepers.delete(gone);
    dropCached(gone);
  }
  if (keepers.has(slot)) return;
  let memo: { readonly of: readonly unknown[]; readonly value: KeptTask } | undefined;
  const stop = keepInCache(source, slot, {
    pick: (state): KeptTask => {
      const held = state.entries[entry];
      if (held === undefined || held.window === undefined || !held.settled || held.cached || held.window.lines.length === 0) return NOTHING;
      const at = [held.window, held.brief, held.sizes];
      if (memo === undefined || memo.of.some((each, i) => each !== at[i])) {
        const kept = boundedTask(held.window);
        memo = {
          of: at,
          value: {
            v: TASK_VERSION,
            ...of,
            lines: kept.lines,
            top: kept.top,
            earlier: kept.hasEarlier,
            cursor: kept.cursor,
            cuts: kept.cuts,
            ...(held.brief === undefined ? {} : { brief: held.brief }),
            ...(held.sizes === undefined ? {} : { sizes: held.sizes }),
            at: Date.now(),
          },
        };
      }
      return memo.value;
    },
    isValue: isKeptTask,
    // read when the task is opened (`readKeptTask`), not all at launch
    restore: () => {},
    hasLive: () => true,
    worth: (value) => value.lines.length > 0,
  });
  keepers.set(slot, stop);
}

/** What the cache holds of the task, when it holds some that is still worth painting. Undefined while the cache is not open. */
export function readKeptTask(host: string, session: string, task: string, now: number = Date.now()): KeptTask | undefined {
  const slot = slotOfTask(host, session, task);
  moveTaskSlot(`${OLD_TASK_KIND}${slot.slice(TASK_KIND.length)}`);
  const kept = readCached(slot, isKeptTask);
  // a slot another task's id was made into, or one gone stale, paints nothing
  if (kept === undefined || kept.host !== host || kept.session !== session || kept.task !== task || now - kept.at > KEEP_TASK_MS) return undefined;
  // the heights are a hint for the first frame: a set of a shape this app does not know (an older or a newer one) is let go, not the task with its lines
  if (kept.sizes === undefined || isKeptSizes(kept.sizes)) return kept;
  const { sizes: _unknown, ...lines } = kept;
  return lines;
}

/** Calls `listener` once, when the cache opens (at once when it is open): a task opened before it did is painted then, if nothing is painted yet. */
export function whenCacheOpens(listener: () => void): () => void {
  if (isCacheOpen()) {
    listener();
    return () => {};
  }
  return onCacheOpen(listener);
}

function stopAll(): void {
  for (const stop of keepers.values()) stop();
  keepers.clear();
  indexKeeper?.();
  indexKeeper = undefined;
}

/**
 * Coding sessions turned off: every slot of a task is dropped from the cache, the index with it, and what is held in memory goes too. The index is read back first
 * (a launch that finds Remote off has not opened a task); when the cache is not open yet this waits for it, as `forgetKept` does (./kept.ts).
 */
export function forgetKeptTasks(stillOff: () => boolean = () => true): void {
  keepIndex();
  whenCacheOpens(() => {
    // a cache that opens later finds Remote turned on again: nothing is dropped (as `forgetKept` does)
    if (!stillOff()) return;
    for (const slot of Object.keys(useIndex.getState().tasks)) dropCached(slot);
    dropCached(TASKS_SLOT);
    stopAll();
    useIndex.getState().reset();
  });
}

// signing out, or another account on this device: the shelf is wiped; what is held in memory goes with it, and nothing waits to be written
onCacheWipe(() => {
  stopAll();
  useIndex.getState().reset();
});
