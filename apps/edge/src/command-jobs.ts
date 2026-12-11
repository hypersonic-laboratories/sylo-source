import type { ActionRun } from "@sylo/cli/command-line";

/** The longest a command is taken for running, even when its handler never ends: so a job that hangs holds the object awake for no more than this. */
export const JOB_MAX_MS = 10 * 60_000;

interface Job {
  readonly action: ActionRun;
  readonly since: number;
  /** It began in a turn that is kept from the person's sight, so it is never shown as work. */
  readonly quiet: boolean;
  /** The turn it began in, whose calls to the person's computers it makes. */
  readonly work: string | undefined;
}

/** A command shown as work, and the turn it began in. */
export interface ShownJob {
  readonly action: ActionRun;
  readonly work: string | undefined;
}

/**
 * The commands a conversation's turns have started that have not ended. A turn that goes on without a command leaves it running, so while one runs
 * the object is busy (its keys held, so the command's end can be told) and, once no turn runs, your Sylo shows as working on it.
 */
export class CommandJobs {
  readonly #live = new Map<number, Job>();
  readonly #now: () => number;
  #next = 0;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** A command's handler began, in the turn `work`; returns what to call when it ends, however it ends. */
  begin(action: ActionRun, quiet: boolean, work?: string): () => void {
    this.#next += 1;
    const id = this.#next;
    this.#live.set(id, { action, since: this.#now(), quiet, work });
    return () => void this.#live.delete(id);
  }

  /** Whether any command still runs. */
  get running(): boolean {
    return this.#shown(false).length > 0;
  }

  /** The commands to show as work, oldest first: those a person's own turn started. */
  shown(): readonly ActionRun[] {
    return this.#shown(true).map((job) => job.action);
  }

  /** `shown`, each with the turn it began in. */
  shownWork(): readonly ShownJob[] {
    return this.#shown(true).map(({ action, work }) => ({ action, work }));
  }

  /** Every command is forgotten, as when the keys go: what ended later has nobody to tell. */
  forget(): void {
    this.#live.clear();
  }

  #shown(visibleOnly: boolean): Job[] {
    const now = this.#now();
    return [...this.#live.values()].filter((job) => now - job.since < JOB_MAX_MS && (!visibleOnly || !job.quiet));
  }
}
