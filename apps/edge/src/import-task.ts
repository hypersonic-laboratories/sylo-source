// An import as a task (client protocol, rules 297 to 303): the run an import that says it is a task opens, its progress as the lines come and
// the filing goes, the filing the server does on its own once the lines reach the total, and what happens when the device stops sending.
// What it keeps in this object's own storage is counts and ids, no word of any note; the run's words are fixed copy, sealed with the run.

import type { ExternalRuns } from "@sylo/loop/runs";
import { MAX_IMPORT_TOTAL } from "@sylo/protocol/client/frames";
import { IMPORT_SOURCE } from "@sylo/protocol/client/work-source";
import type { Log } from "./log.ts";

/**
 * At most this many imports are tasks at once; another is brought in as a plain import, every line kept. Their filings share one filer and wait for
 * one another only `MAX_TRIES` minutes, and the tasks are one row written whole on every op.
 */
export const MAX_IMPORT_TASKS = 3;
/** The run waits for the device after this long without an op (rule 301), and files what came after this long. */
export const STALL_LABEL_MS = 2 * 60_000;
export const STALL_END_MS = 60 * 60_000;
/** A filing that could not start or finish is tried again after this long, a few times. */
const RETRY_MS = 60_000;
const MAX_TRIES = 5;
/** Lines in a filing's chunk, for the progress of the second half. */
const CHUNK_LINES = 50;

const KEY = "importTasks";
const BRINGING = "Bringing them in";
const FILING = "Filing them";
const WAITING = "Open Sylo to finish bringing these in";

type Phase = "receiving" | "filing";

/** One import that is a task: all counts and ids. */
interface Task {
  readonly batch: string;
  readonly runId: string;
  readonly total: number;
  /** Lines the ops brought, and the notes they kept. */
  readonly got: number;
  readonly kept: number;
  /** When the last op came; for a filing that is tried again, when it may be. */
  readonly lastAt: number;
  readonly phase: Phase;
  readonly held: boolean;
  readonly tries: number;
}

/** How a filing the server does on its own ended. */
export type FilingEnd =
  | { readonly outcome: "done"; readonly subjects: number; readonly names: readonly string[] }
  | { readonly outcome: "refused"; readonly code: string; readonly retry: boolean };

export interface ImportTasksHost {
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  readonly runs: () => ExternalRuns;
  readonly now: () => number;
  /** Asks to be driven at `at` or soon after, durably. */
  readonly wakeAt: (at: number) => void;
  /** Whether the notes can be read now: filing needs the keys. */
  readonly ready: () => boolean;
  /** Files the batch's notes, telling `chunk` each time a call of the filing ended with the subjects it filed under; refused while another filing goes; it makes no more calls once `halted` says so. */
  readonly file: (batch: string, chunk: (names: readonly string[]) => void, halted: () => boolean) => Promise<FilingEnd>;
  /** Keeps the object at work until `work` settles. */
  readonly keepAlive: (work: Promise<unknown>) => void;
  /** The import began, or ended with how many notes it kept out of the lines it read, and the names it filed them under. */
  readonly started?: (runId: string) => void;
  readonly ended?: (runId: string, kept: number, names: readonly string[], read: number) => void;
  readonly failed: (error: unknown) => void;
  readonly log: Log;
}

/** What an op of an import that is a task brought: its lines, and the notes it kept. */
export interface Arrival {
  readonly batch: string;
  readonly from: string;
  readonly total: number;
  readonly lines: number;
  readonly kept: number;
}

export class ImportTasks {
  readonly #host: ImportTasksHost;
  /** The filings going in this instance, by batch. */
  readonly #going = new Set<string>();
  #exclusive: Promise<unknown> = Promise.resolve();

  constructor(host: ImportTasksHost) {
    this.#host = host;
  }

  /** Whether an import is waiting on the server: the keys coming, or the clock. */
  pending(): boolean {
    return this.#read().length > 0;
  }

  /** An op of an import that is a task was kept (rule 298): the run opens with the first, and moves with each. Never throws. */
  arrived(arrival: Arrival): Promise<void> {
    return this.#serialized(async () => {
      try {
        await this.#arrive(arrival);
      } catch (error) {
        this.#host.failed(error);
      }
    });
  }

  /** The clock or the keys came (rules 300 and 301): imports that waited carry on. */
  due(): Promise<void> {
    return this.#serialized(async () => {
      try {
        await this.#carryOn();
      } catch (error) {
        this.#host.failed(error);
      }
    });
  }

  #serialized(task: () => Promise<void>): Promise<void> {
    const result = this.#exclusive.then(task);
    this.#exclusive = result;
    return result;
  }

  async #arrive(arrival: Arrival): Promise<void> {
    if (!this.#host.ready()) {
      // The runs are sealed with the keys: nothing can be said of this one now, and the clock files what came.
      return;
    }
    const runs = this.#host.runs();
    const tasks = this.#read();
    const found = tasks.find((each) => each.batch === arrival.batch);
    const runId = `import-${arrival.batch}`;
    let task: Task;
    if (found === undefined) {
      if (tasks.length >= MAX_IMPORT_TASKS) {
        return;
      }
      const opened = await runs.open({ runId, kind: "import", title: titleOf(arrival.from), source: IMPORT_SOURCE });
      if (!opened) {
        return;
      }
      task = {
        batch: arrival.batch,
        runId,
        total: Math.min(arrival.total, MAX_IMPORT_TOTAL),
        got: 0,
        kept: 0,
        lastAt: this.#host.now(),
        phase: "receiving",
        held: false,
        tries: 0,
      };
      // Kept as soon as the run is open, so a failure after it leaves a run the clock still ends.
      this.#store(task);
      this.#host.log("import.task", { stage: "opened", total: task.total });
      await runs.step(runId, BRINGING, 0);
      this.#host.started?.(runId);
    } else if (!runs.has(found.runId)) {
      // The person stopped it: what came stays, and nothing more is done for it.
      this.#write(tasks.filter((each) => each !== found));
      return;
    } else if (found.phase !== "receiving") {
      return;
    } else {
      task = found;
    }
    const got = Math.min(task.total, task.got + arrival.lines);
    task = { ...task, got, kept: task.kept + arrival.kept, lastAt: this.#host.now(), held: false };
    await runs.hold(runId, undefined);
    await runs.step(runId, BRINGING, Math.floor((50 * got) / task.total));
    this.#store(task);
    if (got >= task.total) {
      this.#start(task, false);
    } else {
      this.#host.wakeAt(task.lastAt + STALL_LABEL_MS);
    }
  }

  async #carryOn(): Promise<void> {
    if (!this.#host.ready()) {
      // The runs are sealed with the keys; the keys coming ask for this again.
      return;
    }
    const runs = this.#host.runs();
    for (const task of this.#read()) {
      if (!runs.has(task.runId)) {
        this.#drop(task.batch);
      } else if (task.phase === "filing") {
        this.#again(task);
      } else {
        await this.#stalled(task, runs);
      }
    }
  }

  /** A filing that waits to be tried again: at its time, or the alarm is asked for that time. */
  #again(task: Task): void {
    if (this.#going.has(task.batch) || !this.#host.ready()) {
      return;
    }
    if (this.#host.now() >= task.lastAt) {
      this.#start(task, false);
    } else {
      this.#host.wakeAt(task.lastAt);
    }
  }

  /** An import that is still receiving: it waits with a label once the device has been quiet a while, and has what came filed after longer (rule 301). */
  async #stalled(task: Task, runs: ExternalRuns): Promise<void> {
    const quiet = this.#host.now() - task.lastAt;
    if (task.held) {
      // The wait is kept in memory only, so a run read again after a restart or a seal is made to wait again.
      await runs.hold(task.runId, WAITING);
    }
    if (quiet >= STALL_END_MS) {
      if (this.#host.ready()) {
        this.#start(task, true);
      }
    } else if (quiet >= STALL_LABEL_MS && !task.held) {
      await runs.hold(task.runId, WAITING);
      this.#store({ ...task, held: true });
      this.#host.wakeAt(task.lastAt + STALL_END_MS);
    } else {
      this.#host.wakeAt(task.lastAt + (task.held ? STALL_END_MS : STALL_LABEL_MS));
    }
  }

  /** Files the notes that came, in a task of its own beside the ops (rule 299): the lines reached the total, or the device stopped sending. */
  #start(task: Task, partial: boolean): void {
    if (this.#going.has(task.batch)) {
      return;
    }
    this.#going.add(task.batch);
    const work = this.#file(task, partial)
      .catch((error: unknown) => this.#thrown(task, error))
      .finally(() => this.#going.delete(task.batch));
    this.#host.keepAlive(work);
  }

  /** A filing threw: it counts as a try, and is tried again later; after the last the run ends and the notes stay unfiled for the next pass. */
  async #thrown(task: Task, error: unknown): Promise<void> {
    this.#host.failed(error);
    const current = this.#read().find((each) => each.batch === task.batch) ?? task;
    if (current.tries + 1 < MAX_TRIES) {
      this.#store({ ...current, tries: current.tries + 1, lastAt: this.#host.now() + RETRY_MS });
      this.#host.wakeAt(this.#host.now() + RETRY_MS);
      return;
    }
    this.#drop(task.batch);
    await this.#host
      .runs()
      .end(task.runId, "failed")
      .catch((reason: unknown) => this.#host.failed(reason));
  }

  async #file(task: Task, partial: boolean): Promise<void> {
    const runs = this.#host.runs();
    if (task.phase === "receiving") {
      await runs.hold(task.runId, undefined);
      await runs.step(
        task.runId,
        partial ? `Brought in ${task.got} of ${task.total}` : `Brought in ${task.kept} ${task.kept === 1 ? "memory" : "memories"}`,
        50,
      );
      await runs.step(task.runId, FILING, 50);
      this.#store({ ...task, phase: "filing", held: false });
    }
    const chunks = Math.max(1, Math.ceil(task.kept / CHUNK_LINES));
    const names: string[] = [];
    let called = 0;
    const halted = (): boolean => !runs.has(task.runId);
    const ended = await this.#host.file(
      task.batch,
      (told) => {
        called += 1;
        names.push(...told);
        runs
          .step(task.runId, FILING, Math.min(99, 50 + Math.floor((50 * Math.min(called, chunks)) / chunks)))
          .catch((error: unknown) => this.#host.failed(error));
      },
      halted,
    );
    if (halted()) {
      // The person stopped it (rule 303): what was filed stands, nothing more is said of it.
      this.#host.log("import.task", { stage: "stopped" });
      this.#drop(task.batch);
      return;
    }
    if (ended.outcome === "refused" && ended.retry && task.tries + 1 < MAX_TRIES) {
      this.#store({ ...task, phase: "filing", tries: task.tries + 1, lastAt: this.#host.now() + RETRY_MS });
      this.#host.wakeAt(this.#host.now() + RETRY_MS);
      return;
    }
    this.#host.log("import.task", {
      stage: "ended",
      outcome: ended.outcome,
      code: ended.outcome === "refused" ? ended.code : undefined,
      notes: task.kept,
      partial,
    });
    const sorted = ended.outcome === "done" && ended.subjects > 0;
    await runs.step(task.runId, sorted ? `Filed under ${ended.subjects} ${ended.subjects === 1 ? "subject" : "subjects"}` : "They are in your Mepedia", 100);
    await runs.end(task.runId, "done");
    this.#drop(task.batch);
    this.#host.ended?.(task.runId, task.kept, ended.outcome === "done" ? [...new Set(ended.names)] : [], task.got);
  }

  #read(): Task[] {
    const held = this.#host.kv.get(KEY);
    return Array.isArray(held) ? held.flatMap(taskOf) : [];
  }

  #write(tasks: readonly Task[]): void {
    this.#host.kv.put(KEY, tasks.length === 0 ? undefined : tasks.map((task) => ({ ...task })));
  }

  #store(task: Task): void {
    const rest = this.#read().filter((each) => each.batch !== task.batch);
    this.#write([...rest, task]);
  }

  #drop(batch: string): void {
    this.#write(this.#read().filter((each) => each.batch !== batch));
  }
}

/**
 * The run's title: fixed copy, naming the assistant only when the import says one of the few fixed words a device sends for them, and never
 * echoing any other.
 */
export function titleOf(from: string): string {
  switch (from) {
    case "chatgpt":
      return "Adding memories from ChatGPT";
    case "claude":
      return "Adding memories from Claude";
    case "gemini":
      return "Adding memories from Gemini";
    case "meta-ai":
      return "Adding memories from Meta AI";
    case "muse":
      return "Adding memories from Muse";
    default:
      return "Adding memories";
  }
}

function taskOf(value: unknown): Task[] {
  if (typeof value !== "object" || value === null) {
    return [];
  }
  const { batch, runId, total, got, kept, lastAt, phase, held, tries } = value as Record<string, unknown>;
  const whole = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  const known = phase === "receiving" || phase === "filing" ? phase : undefined;
  if (
    typeof batch !== "string" ||
    typeof runId !== "string" ||
    !whole(total) ||
    !whole(got) ||
    !whole(kept) ||
    !whole(lastAt) ||
    known === undefined ||
    !whole(tries)
  ) {
    return [];
  }
  return [{ batch, runId, total, got, kept, lastAt, phase: known, held: held === true, tries }];
}
