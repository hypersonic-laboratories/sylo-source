/**
 * What the header's status line says your Sylo is doing. Its own step while the chat turn does something itself ("Checking your calendar…",
 * "Writing…"); else, when it has handed the work to tasks, the latest step of a task this chat started ("Comparing 3 fares…"), one task at a
 * time when several run, each for `ROTATE_MS`. A tap on a task's line opens that task. Pure: the turn's status and the run book go in.
 *
 *   const tasks = doingTasks(book, thread);                  // this chat's tasks at work, each with its line
 *   const { status, task } = headerDoing(turnStatus, tasks, Date.now());
 *
 * The words are the task's own (its latest label, which the model writes in the first person, present tense: `sylo task step --label`), with
 * the "I'm" a line under your Sylo's name does not need. Nothing here writes copy of its own for a kind of work.
 */
// relative: the app's tests run this without the bundler's `@/` paths
import { waitingForBrowser } from "../../core/browser/tasks";
import { plainLine } from "../../fx/markdown";
import type { GoingRun, RunBook } from "../things/runs";
import { DONE, NEEDS_YOU, OFFLINE, READY } from "./name-pill";
import { WORKING_ON_IT } from "./turn-status";

/** How long each task's line stays before the next one's, when several run. */
export const ROTATE_MS = 4000;

/** The turn's words when it has no step of its own to name: work the tasks name better. */
const NO_STEP = WORKING_ON_IT();

export type DoingTask = {
  readonly id: string;
  /** The task's latest step, in the words the header shows: "Comparing 3 fares…". No emoji: the header carries none. */
  readonly line: string;
};

const FIRST_PERSON = /^(?:I['’]m|I am)\s+/u;

/**
 * A task's step as the header says it: "I'm comparing 3 fares" reads "Comparing 3 fares…", as the turn's own steps read under the name. A line in
 * any other shape (another language, "Waiting for the browser") is kept as it is, with no ellipsis added.
 */
export function stepWords(label: string): string {
  const flat = plainLine(label)
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.…]+$/u, "");
  if (!FIRST_PERSON.test(flat)) return flat;
  const rest = flat.replace(FIRST_PERSON, "");
  return rest === "" ? flat : `${rest[0].toUpperCase()}${rest.slice(1)}…`;
}

/** Whether a run is one of this chat's own tasks at work: not a helper inside another, not an import, not waiting on the person's answer. */
function atWork(run: GoingRun, thread: string | null): boolean {
  if (run.thread !== thread || run.parent !== undefined || run.kind === "import") return false;
  // in line for the browser is no wait on the person: it is at work, and its line says what it waits for
  return run.state === "running" || waitingForBrowser(run);
}

/** What a task is doing now: its latest label, else its running step, else its title. */
function wordsOf(run: GoingRun): string {
  const step = run.steps?.findLast((s) => s.state === "running") ?? run.steps?.at(-1);
  return stepWords(run.label ?? step?.label ?? run.title);
}

/** This chat's tasks at work, in the order your Sylo started them, each with its line. `thread`: null for the main chat. */
export function doingTasks(book: RunBook, thread: string | null): readonly DoingTask[] {
  return book.going.filter((run) => atWork(run, thread)).map((run) => ({ id: run.runId, line: wordsOf(run) }));
}

/**
 * The status line, and the task it names when it names one. The turn's own words win when they say something: no connection, something
 * waiting on the person, a step of its own, or its reply being written. Its "Working on it…" (no step yet), the "Done" beat and rest give way
 * to the tasks at work, so a chat whose turn handed everything on still says what is being done.
 */
export function headerDoing(status: string, tasks: readonly DoingTask[], at: number): { readonly status: string; readonly task?: string } {
  if (tasks.length === 0 || status === OFFLINE() || status === NEEDS_YOU()) return { status };
  if (ownWords(status)) return { status };
  const shown = tasks[Math.floor(at / ROTATE_MS) % tasks.length];
  return { status: shown.line, task: shown.id };
}

/** The turn's status names work of its own: anything but rest, the "Done" beat and the turn's "Working on it…". */
function ownWords(status: string): boolean {
  const s = status.trim();
  return s !== "" && s !== READY() && s !== DONE() && s !== NO_STEP;
}
