/**
 * A session's background tasks, in the words and the order the sheet shows them (client protocol, rule 844). The host names them from the program's own records:
 * a sub-agent it started (its own transcript is readable) or a command it left running (what it has printed so far is). Pure: no screen, no source.
 *
 *   tallyOf(tasks)         the badge on Remote's header: how many are running, how many have ended
 *   steadyOf(prev, tasks, now)   the same badge held steady: a task counts as running until STEADY_MS after the last read that said it was
 *                          running (pure: the clock is passed)
 *   pillOf(tasks)         the pill by the sheet's title: the running count, nothing while none runs
 *   groupsOf(tasks)        the sheet's two sections, "Running" and "Finished", each as the host ordered them (newest first)
 *   stateWords             a task's state in a word: "Running", "Done"
 *   factsLine(task, now)   the line under a task's name, as the Mac's own panel says it: "Sonnet 5.5 · 14m 17s · 477.6k tokens · 192 tool uses"; once it has ended,
 *                          "Sonnet 5.5 · Completed 10m ago · ran 4s · 477.6k tokens · 192 tool uses"
 *   timesOf(task)          "Started Nov 7, 2026, 12:47:36 PM PST" and, once it has ended, "Finished ..."
 *   briefCut(text)         the first 8 or so rendered lines of a brief, or nothing when it fits
 *   stepsChip(steps)       a run of tool steps as one chip: "13 tool steps", "done", and each step by its short name
 *   outputOf(lines)        what a command printed, from the host's `output: ` lines
 */
import { plural, t } from "@lingui/core/macro";
import type { Tally } from "@/features/background/model";
import type { LedgerStep } from "@/features/chat/store";
import { i18n } from "@/i18n";
import type { Session } from "./model";
import { modelName } from "./models";
import { type CodeSource, type CodeTask, isRefused } from "./source";

export const isRunning = (task: CodeTask): boolean => task.state === "running";

/** The badge: `working` is the tasks going, `finished` the ones that ended. Nothing here asks a question, so `asking` is none. */
export function tallyOf(tasks: readonly CodeTask[]): Tally {
  const working = tasks.filter(isRunning).length;
  return { working, asking: 0, finished: tasks.length - working };
}

/** How long after the last read that said a task was running it still counts as running: a host that flips a teammate task to finished and back each turn moves nothing. */
export const STEADY_MS = 8000;

/** What the steady tally remembers between reads: when each task was last said to run, and the list it was counted over. */
export interface Steady {
  readonly seen: ReadonlyMap<string, number>;
  readonly list: readonly CodeTask[];
}

export const NO_STEADY: Steady = { seen: new Map(), list: [] };

/**
 * The header circle's tally over the reads so far (`now` is passed, so this is pure). A task counts as running while its read says so, and for STEADY_MS after the
 * last one that did, even when a read says it finished (the host flips a teammate task on each turn) or names no task at all. A task that failed or was
 * stopped is over at once. `next` is what to pass as `prev` at the following read; `expiresAt` when a held task stops counting, to draw again by.
 */
export function steadyOf(
  prev: Steady,
  tasks: readonly CodeTask[],
  now: number,
): { readonly tally: Tally; readonly any: boolean; readonly next: Steady; readonly expiresAt: number | undefined } {
  const seen = new Map<string, number>();
  for (const [id, at] of prev.seen) if (now - at < STEADY_MS) seen.set(id, at);
  const present = new Set(tasks.map((task) => task.id));
  for (const task of tasks) if (isRunning(task)) seen.set(task.id, now);
  const list = [...tasks, ...prev.list.filter((task) => !present.has(task.id) && seen.has(task.id))];
  const counts = (task: CodeTask): boolean => (present.has(task.id) ? isRunning(task) || (task.state === "finished" && seen.has(task.id)) : seen.has(task.id));
  const working = list.filter(counts).length;
  const held = list.filter((task) => counts(task) && !(present.has(task.id) && isRunning(task)));
  const expiresAt = held.length === 0 ? undefined : Math.min(...held.map((task) => (seen.get(task.id) as number) + STEADY_MS));
  return { tally: { working, asking: 0, finished: list.length - working }, any: list.length > 0, next: { seen, list }, expiresAt };
}

/** The pill by the sheet's title: how many tasks are running; none while none is (a count of everything that ever ran only grows). */
export function pillOf(tasks: readonly CodeTask[]): number | undefined {
  const { working } = tallyOf(tasks);
  return working === 0 ? undefined : working;
}

export function groupsOf(tasks: readonly CodeTask[]): { readonly running: readonly CodeTask[]; readonly finished: readonly CodeTask[] } {
  return { running: tasks.filter(isRunning), finished: tasks.filter((task) => !isRunning(task)) };
}

export const kindWords = (kind: CodeTask["kind"]): string => (kind === "agent" ? t`Task` : t`Command`);

export function stateWords(state: CodeTask["state"]): string {
  switch (state) {
    case "running":
      return t`Running`;
    case "finished":
      return t`Done`;
    case "failed":
      return t`Failed`;
    case "stopped":
      return t`Stopped`;
  }
}

/** How long, in the Mac panel's own way: "45s", "14m 17s", "2h 5m". */
export function elapsedWords(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return t`${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rest = seconds % 60;
    return t`${minutes}m ${rest}s`;
  }
  const hours = Math.floor(minutes / 60);
  const left = minutes % 60;
  return t`${hours}h ${left}m`;
}

/** A count in few characters: 999, "41.2k", "1.4m". */
export function compactCount(value: number): string {
  if (value < 1000) return `${value}`;
  const scaled = value < 1_000_000 ? value / 1000 : value / 1_000_000;
  const shown = scaled.toFixed(1);
  const figure = shown.endsWith(".0") ? shown.slice(0, -2) : shown;
  return value < 1_000_000 ? t`${figure}k` : t`${figure}m`;
}

/** How long a task has run: since it began while it goes, from its start to its end once it has ended; nothing where the records say no start. */
export function ranFor(task: CodeTask, now: number): string | undefined {
  const started = task.facts?.startedMs;
  if (started === undefined) return undefined;
  const ended = isRunning(task) ? now : task.facts?.endedMs;
  return ended === undefined ? undefined : elapsedWords(ended - started);
}

/** How long ago, as the Mac's panel says it: "just now", "45s ago", "10m ago", "3h ago", "2d ago". */
export function agoWords(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 10) return t`just now`;
  if (seconds < 60) return t`${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t`${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t`${hours}h ago`;
  const days = Math.floor(hours / 24);
  return t`${days}d ago`;
}

/** The word an ended task's time is said with: "Completed 10m ago", "Failed 2m ago", "Stopped 1h ago". */
const endedWords = (state: CodeTask["state"], ago: string): string => {
  switch (state) {
    case "running":
      return "";
    case "finished":
      return t`Completed ${ago}`;
    case "failed":
      return t`Failed ${ago}`;
    case "stopped":
      return t`Stopped ${ago}`;
  }
};

/**
 * When a task's time is said, as the Mac's panel says it: while it goes, how long it has run ("4m 16s"); once it has ended, when it did and how long it took
 * ("Completed 10m ago · ran 4s"). What the records leave out is left out.
 */
export function timeWords(task: CodeTask, now: number): string | undefined {
  if (isRunning(task)) return ranFor(task, now);
  const ended = task.facts?.endedMs;
  const ran = ranFor(task, now);
  const when = ended === undefined ? undefined : endedWords(task.state, agoWords(now - ended));
  return [when, ran === undefined ? undefined : t`ran ${ran}`].filter((part) => part !== undefined).join(" · ") || undefined;
}

/**
 * What a task's row says under its name: "Sonnet 5.5 · 1m 4s · 115k tokens · 19 tool uses", or once it has ended "Sonnet 5.5 · Completed 10m ago · ran 4s · 115k
 * tokens · 19 tool uses". A command has no model or tokens, so it says "Command" and its time. A task of an older Mac, which gives no figure, says only what kind
 * it is.
 */
export function factsLine(task: CodeTask, now: number): string {
  const facts = task.facts;
  const time = timeWords(task, now);
  if (task.kind === "shell") return [t`Command`, time].filter((part) => part !== undefined).join(" · ");
  const parts = [
    facts?.model === undefined ? undefined : (modelName(facts.model) ?? facts.model),
    time,
    facts === undefined || facts.tokens <= 0 ? undefined : tokensWords(facts.tokens),
    facts === undefined || facts.uses <= 0 ? undefined : toolUses(facts.uses),
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? kindWords(task.kind) : parts.join(" · ");
}

const clock = (ms: number): string => i18n.date(ms, { dateStyle: "medium", timeStyle: "long" });

const toolUses = (uses: number): string => plural(uses, { one: "# tool use", other: "# tool uses" });
const toolSteps = (count: number): string => plural(count, { one: "# tool step", other: "# tool steps" });

const tokensWords = (tokens: number): string => {
  const shown = compactCount(tokens);
  return t`${shown} tokens`;
};

/** The task's own clock times, the Mac's: "Started Nov 7, 2026, 12:47:36 PM PST", then "Finished ..." once it has ended. */
export function timesOf(task: CodeTask): string[] {
  const { startedMs, endedMs } = task.facts ?? {};
  const start = startedMs === undefined ? "" : clock(startedMs);
  const end = endedMs === undefined ? "" : clock(endedMs);
  return [startedMs === undefined ? undefined : t`Started ${start}`, endedMs === undefined || isRunning(task) ? undefined : t`Finished ${end}`].filter(
    (line) => line !== undefined,
  );
}

/**
 * How much of a task's brief is shown before "Show the whole brief": about 8 lines as they are drawn, in a bubble that holds about 30 characters of a line on a
 * phone. A paragraph is cut as a paragraph of newlines is, so a brief's length is what counts, not how it was broken.
 */
export const BRIEF_LINES = 8;
export const BRIEF_LINE_CHARS = 30;

const drawn = (line: string): number => Math.max(1, Math.ceil(line.length / BRIEF_LINE_CHARS));

/** A brief cut to its first lines with an ellipsis, or nothing when it is short enough to show whole. */
export function briefCut(text: string): string | undefined {
  const lines = text.trim().split("\n");
  if (lines.reduce((sum, line) => sum + drawn(line), 0) <= BRIEF_LINES) return undefined;
  const kept: string[] = [];
  let room = BRIEF_LINES;
  for (const line of lines) {
    const need = drawn(line);
    if (need <= room) {
      kept.push(line);
      room -= need;
      if (room === 0) break;
      continue;
    }
    // the line that does not fit is cut at a word
    const head = line.slice(0, room * BRIEF_LINE_CHARS);
    const space = head.lastIndexOf(" ");
    kept.push(space > BRIEF_LINE_CHARS ? head.slice(0, space) : head);
    break;
  }
  return `${kept.join("\n").trimEnd()}…`;
}

/** A tool step's label by its short name: its path is its last part ("Read /Users/me/notes/part1.txt" is "Read part1.txt"). */
export function shortStep(label: string): string {
  return label
    .split(/\s+/)
    .map((word) => {
      if (!word.includes("/")) return word;
      const last = word.replace(/\/+$/, "").split("/").pop();
      return last === undefined || last === "" ? word : last;
    })
    .join(" ");
}

/** A run of a task's tool steps as one chip: how many, how they stand, and each by its short name. */
export interface StepsChip {
  readonly words: string;
  readonly state: string;
  readonly steps: readonly { readonly id: string; readonly name: string; readonly state: LedgerStep["state"] }[];
}

export function stepsChip(steps: readonly LedgerStep[]): StepsChip {
  const failed = steps.filter((step) => step.state === "failed").length;
  const going = steps.some((step) => step.state === "running");
  return {
    words: toolSteps(steps.length),
    state: going ? t`working` : failed > 0 ? t`${failed} failed` : t`done`,
    steps: steps.map((step) => ({ id: step.id, name: shortStep(step.label), state: step.state })),
  };
}

const OUTPUT = "output: ";

/** What a command printed, one entry to a line the host sent. */
export function outputOf(lines: readonly string[]): string[] {
  return lines.map((line) => (line.startsWith(OUTPUT) ? line.slice(OUTPUT.length) : line));
}

// ── reading them for the header (./useSessionTasks.ts) ──

export const TASKS_FAST_MS = 4000;
export const TASKS_SLOW_MS = 20000;

/** The same tasks in the same state: the list is not replaced (nothing that holds it draws again). */
export function sameTaskList(a: readonly CodeTask[], b: readonly CodeTask[]): boolean {
  return (
    a.length === b.length &&
    a.every((t, i) => {
      const o = b[i];
      return (
        o !== undefined &&
        t.id === o.id &&
        t.kind === o.kind &&
        t.state === o.state &&
        t.text === o.text &&
        t.facts?.tokens === o.facts?.tokens &&
        t.facts?.uses === o.facts?.uses &&
        t.facts?.endedMs === o.facts?.endedMs
      );
    })
  );
}

/** How soon the next read is: quick while something runs or the list is open. */
export function nextTasksReadMs(tasks: readonly CodeTask[], open: boolean): number {
  return open || tasks.some((t) => t.state === "running") ? TASKS_FAST_MS : TASKS_SLOW_MS;
}

/** One read of the session for what the host names: the newest page the first time (it gives the cursor), then what came past the cursor. Nothing when it came to nothing. */
export async function readTasks(
  source: CodeSource,
  session: Session,
  cursor: number | undefined,
): Promise<{ readonly cursor: number; readonly tasks: readonly CodeTask[] | undefined } | undefined> {
  const answer =
    cursor === undefined ? ((await source.readTail?.(session, { last: true })) ?? (await source.read(session, 0))) : await source.read(session, cursor);
  return isRefused(answer) ? undefined : { cursor: answer.cursor, tasks: answer.tasks };
}

/** The part of the app state the poll reads, so a test can stand one in. */
export interface AppStateLike {
  readonly currentState: string;
  addEventListener(type: "change", listener: (state: string) => void): { remove(): void };
}

/**
 * The poll itself: one read at once, then one per `nextTasksReadMs`, a read only while the app is in front, and again at once on coming back. It runs only as long as
 * the caller keeps it (the effect that starts it ends with the thread on screen), and the returned function stops it.
 */
export function startTasksPoll(o: {
  source: CodeSource;
  session: Session;
  open: () => boolean;
  onTasks: (tasks: readonly CodeTask[]) => void;
  appState: AppStateLike;
}): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cursor: number | undefined;
  let held: readonly CodeTask[] = [];
  const tick = async () => {
    timer = undefined;
    if (o.appState.currentState === "active") {
      try {
        const got = await readTasks(o.source, o.session, cursor);
        if (stopped) return;
        if (got !== undefined) {
          cursor = got.cursor;
          if (got.tasks !== undefined && !sameTaskList(held, got.tasks)) {
            held = got.tasks;
            o.onTasks(held);
          }
        }
      } catch {
        // the list stays as it was; the next read tries again
      }
    }
    if (!stopped) timer = setTimeout(() => void tick(), nextTasksReadMs(held, o.open()));
  };
  void tick();
  const back = o.appState.addEventListener("change", (s) => {
    if (s !== "active" || stopped || timer === undefined) return;
    clearTimeout(timer);
    void tick();
  });
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    back.remove();
  };
}
