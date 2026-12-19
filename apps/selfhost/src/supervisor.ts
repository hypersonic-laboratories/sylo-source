// The image's first process: it starts each service as its own user, in order, each once the one before answers, and stops them newest first.
// The rule when one ends on its own: the others are stopped in that order and the container exits non-zero, so the host's restart policy starts
// the whole server again through the same steps (keys, Postgres, migrations, backend, edge, front door). No service is restarted alone. It reads
// the start's time as it is made, before it runs anything, and tells it to a process that asks (`startTimeIn`).
import type { User } from "./layout.ts";

export interface Exit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

/** A process the supervisor started. */
export interface Child {
  kill(signal: NodeJS.Signals): void;
  readonly exited: Promise<Exit>;
  /** Its standard output, when the spec captured it. */
  readonly output: Promise<string>;
}

export interface ProcessSpec {
  /** Its name in the container's output and the supervisor's log. */
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly user: User;
  /** Its whole environment: nothing of the container's own is passed on. */
  readonly env: Readonly<Record<string, string>>;
  readonly cwd?: string;
  /** Written to its standard input, which is then closed. */
  readonly input?: string;
  /** Its standard output is kept for the caller rather than written to the container's: a key tool's JSON. */
  readonly capture?: true;
  /** Reads each line it writes once the line is passed on, changing nothing: the edge's, for what its model calls say of the person's settings. */
  readonly watch?: (line: string) => void;
  /** The variable of its environment the supervisor sets to when this start began (`Supervisor.began`), in milliseconds since the epoch. */
  readonly startTimeIn?: string;
}

export type Spawn = (spec: ProcessSpec) => Child;

/** A process that runs until the server stops. */
export interface Service extends ProcessSpec {
  /**
   * Whether it answers yet, asked until it does: `true` once it does, `false` while it may still; text, a content-free reason it never will
   * as configured (the edge's health code), which stops the start at once.
   */
  readonly ready: () => Promise<boolean | string>;
  readonly readyTimeoutMs: number;
  /** The signal that stops it cleanly, and how long it gets before it is killed. */
  readonly stopSignal: NodeJS.Signals;
  readonly stopTimeoutMs: number;
}

export interface SupervisorDeps {
  readonly spawn: Spawn;
  /** One content-free line of the supervisor's own. */
  readonly log: (event: string, fields?: Readonly<Record<string, string | number>>) => void;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** How long the whole stop may take: a service gets its own time or what is left of this, whichever is less. Unset, no bound but each service's. */
  readonly stopBudgetMs?: number;
}

/** A start that couldn't go on: a service that ended or never answered, or a one-shot step that failed. */
export class StartError extends Error {
  override readonly name = "StartError";
}

const READY_POLL_MS = 200;

interface Running {
  readonly service: Service;
  readonly child: Child;
  done: Exit | undefined;
}

export class Supervisor {
  readonly #deps: SupervisorDeps;
  readonly #running: Running[] = [];
  #stopping: Promise<void> | undefined;
  #endedOnItsOwn: (ended: { readonly name: string; readonly exit: Exit }) => void = () => undefined;
  /** The first service to end while the server runs, rather than because it was stopped. */
  readonly ended: Promise<{ readonly name: string; readonly exit: Exit }>;
  /**
   * When this start began: the clock as the supervisor is made, before it runs or starts any process, so before any token this start's backend issues
   * and after every one an earlier start's issued. A standalone edge takes no token issued before it.
   */
  readonly began: number;

  constructor(deps: SupervisorDeps) {
    this.#deps = deps;
    this.began = deps.now();
    this.ended = new Promise((resolve) => {
      this.#endedOnItsOwn = resolve;
    });
  }

  get stopping(): boolean {
    return this.#stopping !== undefined;
  }

  /** Runs a one-shot step to its end, refusing a non-zero exit. Its output, when captured, is returned and never logged. */
  async run(spec: ProcessSpec): Promise<string> {
    if (this.stopping) {
      throw new StartError(`${spec.name}: the server is stopping`);
    }
    const child = this.#spawn(spec);
    const exit = await child.exited;
    if (exit.code !== 0) {
      throw new StartError(`${spec.name} failed (${describe(exit)})`);
    }
    return spec.capture === true ? await child.output : "";
  }

  /** Starts a service and waits until it answers; it ending first, or not answering in time, stops the start. */
  async start(service: Service): Promise<void> {
    if (this.stopping) {
      throw new StartError(`${service.name}: the server is stopping`);
    }
    const started = this.#deps.now();
    const running: Running = { service, child: this.#spawn(service), done: undefined };
    this.#running.push(running);
    void running.child.exited.then((exit) => {
      running.done = exit;
      if (!this.stopping) {
        this.#deps.log("service.ended", { service: service.name, exit: describe(exit) });
        this.#endedOnItsOwn({ name: service.name, exit });
      }
    });
    for (;;) {
      if (running.done !== undefined) {
        throw new StartError(`${service.name} ended before it answered (${describe(running.done)})`);
      }
      if (this.stopping) {
        throw new StartError(`${service.name}: the server is stopping`);
      }
      const answer = await service.ready().catch(() => false);
      if (typeof answer === "string") {
        throw new StartError(`${service.name} refuses its configuration: ${answer}`);
      }
      if (answer) {
        this.#deps.log("service.ready", { service: service.name, ms: this.#deps.now() - started });
        return;
      }
      if (this.#deps.now() - started >= service.readyTimeoutMs) {
        throw new StartError(`${service.name} didn't answer in ${Math.round(service.readyTimeoutMs / 1000)} s`);
      }
      await this.#deps.sleep(READY_POLL_MS);
    }
  }

  #spawn(spec: ProcessSpec): Child {
    return this.#deps.spawn(spec.startTimeIn === undefined ? spec : { ...spec, env: { ...spec.env, [spec.startTimeIn]: String(this.began) } });
  }

  /** Stops every service, newest first, each with its own signal and then a kill once its time is up. Calling it again waits for the same stop. */
  stop(): Promise<void> {
    this.#stopping ??= this.#stopAll();
    return this.#stopping;
  }

  async #stopAll(): Promise<void> {
    const deadline = this.#deps.now() + (this.#deps.stopBudgetMs ?? Number.POSITIVE_INFINITY);
    for (const running of [...this.#running].reverse()) {
      if (running.done !== undefined) {
        continue;
      }
      const started = this.#deps.now();
      running.child.kill(running.service.stopSignal);
      const wait = Math.max(0, Math.min(running.service.stopTimeoutMs, deadline - started));
      const timedOut = await Promise.race([running.child.exited.then(() => false), this.#deps.sleep(wait).then(() => true)]);
      if (timedOut && running.done === undefined) {
        running.child.kill("SIGKILL");
        await running.child.exited;
      }
      this.#deps.log("service.stopped", { service: running.service.name, ms: this.#deps.now() - started, killed: timedOut ? 1 : 0 });
    }
  }
}

function describe(exit: Exit): string {
  return exit.signal === null ? `exit ${exit.code ?? "unknown"}` : `signal ${exit.signal}`;
}
