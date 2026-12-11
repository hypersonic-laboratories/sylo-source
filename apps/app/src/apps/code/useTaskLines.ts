/**
 * One background task's own lines, read from the host (client protocol, rule 844) into a window of its numbering (./task-lines.ts) that is kept between opens: in
 * memory for the newest few tasks, and on the device's sealed shelf (./task-kept.ts) for the rest of the week. A task seen before paints from what was kept in the
 * first frame, and the read behind it carries on from the host's cursor it kept; it never replaces what is shown and never takes anything away.
 *
 *   open         the newest page at once (`last`), and the brief (line 1) beside it, so a long task shows what it was asked at the top as a short one does
 *   while going  every few seconds the lines after the host's cursor, so the list only grows at its end
 *   scroll up    the page that ends before the first line held (`before`), one at a time, put above it (`pullEarlier`)
 *
 * No button anywhere: the transcript asks for the page above as the top comes near (./useEarlier.ts), as the chat does.
 */
import { useEffect, useMemo } from "react";
import { create } from "zustand";

import { onCacheWipe } from "@/core/cache/cache";

import type { Session } from "./model";
import type { CodeSource } from "./source";
import { keepTask, readKeptTask, whenCacheOpens } from "./task-kept";
import { aboveOf, endOf, mergePage, SAID, type TaskWindow } from "./task-lines";
import { forgetTaskSizes, type KeptSizes, sameSizes, seedTaskRows, threadOf } from "./task-sizes";

export { SAID };

/** How often a running task is read again (ms). */
export const TASK_POLL_MS = 3000;
/** The tasks whose lines stay in memory between opens (the shelf keeps more). */
export const MEMORY_TASKS = 8;
/**
 * How many pages after the last line held one read may fetch while it catches up (a task that grew while it was closed is joined page by page, each page merged
 * as it lands, so what was loaded is never dropped). A bound only so that a host that never stops growing cannot hold the read for ever: past it the newest page
 * takes the place of the lines held, which is never reached by a real task (12,000 lines).
 */
const CATCH_UP_PAGES = 200;

export interface TaskEntry {
  /** What is held: one run of the host's lines. */
  readonly window: TaskWindow | undefined;
  /** Line 1, when the window does not hold it. */
  readonly brief: string | undefined;
  readonly phase: "reading" | "ready" | "missing";
  /** A page above is being read. */
  readonly paging: boolean;
  /** A read has settled what is held (what the cache painted has not). */
  readonly settled: boolean;
  /** Painted from the device's kept copy, not read yet. */
  readonly cached: boolean;
  /** The heights the rows were drawn at, kept with the lines (./task-sizes.ts). */
  readonly sizes: KeptSizes | undefined;
  /** The first line number that is an arrival: every line held when the task was first shown is history. */
  readonly baseline: number;
  /** When it was last touched (ms): the oldest beyond `MEMORY_TASKS` is let go. */
  readonly at: number;
}

interface TasksState {
  entries: Record<string, TaskEntry | undefined>;
}

export const useTasks = create<TasksState>(() => ({ entries: {} }));

export const entryKey = (session: Pick<Session, "hostId" | "key">, task: string): string => `${session.hostId}|${session.key}|${task}`;

function put(key: string, change: (was: TaskEntry | undefined) => TaskEntry | undefined): void {
  useTasks.setState((s) => {
    const next = change(s.entries[key]);
    if (next === s.entries[key]) return s;
    const entries = { ...s.entries, [key]: next };
    const keys = Object.keys(entries).filter((each) => entries[each] !== undefined);
    if (keys.length > MEMORY_TASKS) {
      const oldest = keys.filter((each) => each !== key).sort((a, b) => (entries[a]?.at ?? 0) - (entries[b]?.at ?? 0))[0];
      if (oldest !== undefined) delete entries[oldest];
    }
    return { entries };
  });
}

const fresh = (): TaskEntry => ({
  window: undefined,
  brief: undefined,
  phase: "reading",
  paging: false,
  settled: false,
  cached: false,
  sizes: undefined,
  baseline: 1,
  at: Date.now(),
});

/** The entry as the device kept it, or none: painted in the first frame, before any read. */
export function keptEntry(session: Pick<Session, "hostId" | "key">, task: string): TaskEntry | undefined {
  const kept = readKeptTask(session.hostId, session.key, task);
  if (kept === undefined) return undefined;
  const window: TaskWindow = { top: kept.top, lines: kept.lines, hasEarlier: kept.earlier, cursor: kept.cursor, cuts: kept.cuts };
  return { ...fresh(), window, brief: kept.brief, sizes: kept.sizes, phase: "ready", cached: true, baseline: endOf(window) + 1 };
}

const asking = new Set<string>();

/**
 * Puts what the device kept of a task into memory, when memory holds nothing of it: called as the task is picked (a press, not a render), so that the page's first
 * frame reads memory alone and opening the sealed copy is not part of drawing it. Nothing happens when memory has the task, or the cache is not open yet.
 */
export function primeTask(session: Pick<Session, "hostId" | "key"> | undefined, task: string): void {
  if (session === undefined) return;
  const key = entryKey(session, task);
  if (useTasks.getState().entries[key] !== undefined) return;
  const kept = keptEntry(session, task);
  if (kept === undefined) return;
  put(key, (was) => was ?? kept);
  // the heights the rows had are on the page's shelf too, so its list lays them out at once
  if (kept.sizes !== undefined) seedTaskRows(threadOf(session.key, task), kept.sizes);
}

/** The heights the page drew the task's rows at, to be kept with its lines (when the task is not held in memory nothing is kept: the page is gone). */
export function keepSizes(session: Pick<Session, "hostId" | "key"> | undefined, task: string, sizes: KeptSizes): void {
  if (session === undefined) return;
  put(entryKey(session, task), (was) => (was === undefined || sameSizes(was.sizes, sizes) ? was : { ...was, sizes }));
}

type Read = NonNullable<CodeSource["readTask"]>;

/**
 * What was said to a sub-agent, read once from the start of its lines. Only the brief is taken from the page: its other lines are not put in the window, which is
 * one run joined at the host's cursor and first line, so a page read from elsewhere could only overlap it or leave a hole (./task-lines.ts).
 */
async function readBrief(read: Read, session: Session, task: string, key: string): Promise<void> {
  try {
    const start = await read(session, task, { after: 0 });
    if (start === undefined) return;
    const first = start.lines[0];
    if (first === undefined || !first.startsWith(SAID)) return;
    put(key, (was) => (was === undefined ? was : { ...was, brief: first }));
  } catch {
    // the brief is the top of the list: it comes with the next read
  }
}

/**
 * Reads the task's newest lines into its entry: the newest page the first time; after that the lines after the last one held, a page at a time until the task is
 * caught up. One read at a time for a task.
 */
export async function pull(source: CodeSource | undefined, session: Session | undefined, task: string, agent: boolean): Promise<void> {
  if (!source?.readTask || !session) return;
  const key = entryKey(session, task);
  if (asking.has(key)) return;
  asking.add(key);
  // the entry stands before the first read answers: the brief's read may come back before the newest page's does
  put(key, (was) => was ?? fresh());
  const read = source.readTask.bind(source);
  try {
    for (let pages = 0; ; pages += 1) {
      const held = useTasks.getState().entries[key];
      let win = held?.window;
      const place = win === undefined || pages >= CATCH_UP_PAGES ? ({ last: true } as const) : ({ after: win.cursor } as const);
      const first = win === undefined;
      if (first && agent && held?.brief === undefined) void readBrief(read, session, task, key);
      const got = await read(session, task, place);
      if (got === undefined) {
        put(key, (was) => (was === undefined || was.phase !== "reading" ? was : { ...was, phase: "missing" }));
        return;
      }
      win = useTasks.getState().entries[key]?.window;
      // the host holds fewer lines than are held here: the task began again; what is held is no longer its own
      if ("after" in place && win !== undefined && got.lines.length === 0 && got.cursor < win.cursor) {
        put(key, (was) => (was === undefined ? was : { ...was, window: undefined, cached: false, settled: false }));
        continue;
      }
      const merged = mergePage(win, got, place);
      put(key, (was) => {
        // a read that found nothing new changes nothing: no row is drawn again for it
        if (was !== undefined && was.window === merged && was.phase === "ready" && was.settled && !was.cached) return was;
        const base = was ?? fresh();
        const baseline = base.window === undefined && merged !== undefined ? endOf(merged) + 1 : base.baseline;
        return { ...base, window: merged, phase: "ready", settled: true, cached: false, baseline, at: Date.now() };
      });
      if (!("after" in place) || !got.more) return;
    }
  } catch {
    put(key, (was) => (was === undefined || was.phase !== "reading" ? was : { ...was, phase: "missing" }));
  } finally {
    asking.delete(key);
  }
}

/**
 * Reads the page above the first line held and merges it above: every line held stays where it is. True when lines were added; false when nothing is above, a
 * page is on its way, or the read did not come (the caller does not ask again at once).
 */
export async function pullEarlier(source: CodeSource | undefined, session: Session | undefined, task: string): Promise<boolean> {
  if (!source?.readTask || !session) return false;
  const key = entryKey(session, task);
  const held = useTasks.getState().entries[key];
  const win = held?.window;
  if (held === undefined || win === undefined || !win.hasEarlier || held.paging) return false;
  put(key, (was) => (was === undefined ? was : { ...was, paging: true }));
  try {
    const place = { before: aboveOf(win) } as const;
    const got = await source.readTask(session, task, place);
    if (got === undefined) return false;
    const now = useTasks.getState().entries[key]?.window ?? win;
    // nothing came, or it came no further up: there is nothing above (`mergePage` says it); a page for a place the window no longer stands at joins nothing
    const merged = mergePage(now, got, place) ?? now;
    put(key, (was) => (was === undefined ? was : { ...was, window: merged, at: Date.now() }));
    return merged.top < now.top;
  } catch {
    return false;
  } finally {
    put(key, (was) => (was === undefined ? was : { ...was, paging: false }));
  }
}

/** Keeps a task's lines in the cache from now on, as the page that shows it does (the tests keep one without a screen). */
export function keepTaskForTests(session: Pick<Session, "hostId" | "key">, task: string): void {
  keepTask(useTasks, entryKey(session, task), { host: session.hostId, session: session.key, task });
}

/** Forgets what memory holds: Coding sessions turned off, and (below) a sign-out or another account, when the shelf is wiped. */
export function forgetTasks(): void {
  asking.clear();
  forgetTaskSizes();
  useTasks.setState({ entries: {} });
}

onCacheWipe(forgetTasks);

export interface TaskLines {
  readonly window: TaskWindow | undefined;
  readonly brief: string | undefined;
  readonly phase: TaskEntry["phase"];
  readonly hasEarlier: boolean;
  readonly paging: boolean;
  /** Reads the page above. */
  readonly showEarlier: () => Promise<boolean>;
  readonly baseline: number;
  readonly cached: boolean;
}

const NONE = fresh();

export function useTaskLines(source: CodeSource | undefined, session: Session | undefined, task: string, running: boolean, agent = true): TaskLines {
  const key = session === undefined ? "" : entryKey(session, task);
  // the first frame is memory alone (`primeTask` put what the device kept there when the task was picked): no seal is opened and no state is set while drawing it
  const entry = useTasks((s) => s.entries[key]) ?? NONE;
  const missing = source?.readTask === undefined || session === undefined;

  useEffect(() => {
    if (session === undefined || !source?.readTask) return;
    // a page opened some other way than a press (a link) finds its kept copy now
    primeTask(session, task);
    keepTask(useTasks, key, { host: session.hostId, session: session.key, task });
    // a cache that opens after the first frame still paints what it kept, when nothing has been read yet
    return whenCacheOpens(() => {
      const late = keptEntry(session, task);
      if (late !== undefined) put(key, (was) => (was === undefined || (was.window === undefined && !was.settled) ? late : was));
    });
  }, [key]);

  useEffect(() => {
    if (missing) return;
    void pull(source, session, task, agent);
    const timer = running ? setInterval(() => void pull(source, session, task, agent), TASK_POLL_MS) : undefined;
    return () => {
      if (timer !== undefined) clearInterval(timer);
    };
  }, [source, session, task, running, agent, missing]);

  const showEarlier = useMemo(() => () => pullEarlier(source, session, task), [source, session, task]);
  return {
    window: entry.window,
    brief: entry.brief,
    phase: missing ? "missing" : entry.phase,
    hasEarlier: entry.window?.hasEarlier ?? false,
    paging: entry.paging,
    showEarlier,
    baseline: entry.baseline,
    cached: entry.cached,
  };
}
