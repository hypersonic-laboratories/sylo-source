// The one place a run of a pod app's server code begins (spec A.2.3; apps spec rule 26): `AppRuns.start`. In order: the account's mode offers pod bundles, the app is installed and
// declares the function, and then exactly one of two grounds holds. Either a client connection of the person is open now (the object holds keys: a view's `app.call`, an awake
// schedule), or a routine occurrence is being served under keys the key-release Worker released, for a routine whose sealed record names this app and function. Anything else is
// refused before an isolate is loaded, so no run is a paid call on a timer, alarm or webhook without a connected session unless the person signed it. Logs say app, function, trigger, codes and times.
import { runsAt, type ScheduleEntry } from "@sylo/bundle/schedule";
import type { RoutineSchedule } from "@sylo/cli/context";
import type { LogEvent } from "../log.ts";
import type { AppReply, InstalledApp, SelfTest } from "./calls.ts";
import type { RunFault, RunTrigger, ServerSandbox } from "./server-sandbox.ts";
import type { PodKv } from "./store.ts";

/** The most runs under way for one app and for one person. */
export const RUNS_PER_APP = 2;
export const RUNS_PER_PERSON = 4;
/** The most signed runs of one app a day (key release allows 48 times a day in one routine intent), counted in the pod's own store by app and day. */
export const SIGNED_RUNS_A_DAY = 48;
/** The least gap between two interval runs of one function: 30 minutes signed and 15 awake, each less a minute or two so an occurrence served late never makes the next one early. */
const SIGNED_GAP_MS = 28 * 60_000;
const AWAKE_GAP_MS = 14 * 60_000;
const DAY_MS = 86_400_000;
const SIGNED_PREFIX = "podb.signed.";
/** The runs kept for `sylo bundle show`: the last this many of each app. */
export const RUN_HISTORY = 10;
const HISTORY_PREFIX = "podb.runs.";

export type RunCode = "not_now" | "not_available" | "not_found" | "busy" | RunFault | "unavailable";

export type RunWho =
  | { readonly kind: "view" }
  /** The awake schedule: `entry` is the one that is due. */
  | { readonly kind: "schedule"; readonly entry: ScheduleEntry }
  /** The routine whose occurrence is being served now; `RunsHost.occurrence` says what its sealed record names. */
  | { readonly kind: "routine"; readonly routine: string };

export interface RunRequest {
  readonly app: string;
  readonly fn: string;
  readonly args?: unknown;
  readonly who: RunWho;
  readonly signal: AbortSignal;
  /** An install's self-test: the run's calls meet this provisional grant, not the person's (`SelfTest`). */
  readonly selfTest?: SelfTest;
}

/** `cause` is the code of the refusal that ended a run its code did not catch (a fetch over its limit, say), so the caller is told that and not only that it threw. */
export type RunReply = { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly code: RunCode; readonly cause?: string };

/** One line of an app's run history: no argument, no result, no word of the code. */
export interface RunRecord {
  readonly at: number;
  readonly trigger: RunTrigger["kind"];
  readonly fn: string;
  readonly outcome: "ok" | RunCode;
  readonly ms: number;
  readonly fetches: number;
  /** A schedule or routine run of an `every` entry: the runs an interval's gap is counted from. */
  readonly interval?: true;
}

export interface RunsHost {
  /** Whether the account's loop mode offers pod bundles now, read at each start. */
  readonly offered: () => boolean;
  readonly installed: (app: string) => InstalledApp | undefined;
  readonly code: (app: string) => { readonly hash: string; readonly modules: Readonly<Record<string, string>> } | undefined;
  /** Whether a client connection of the person is open now. */
  readonly connected: () => boolean;
  /** What the routine occurrence being served for `routine` names in its sealed record, and the times it was signed for, or undefined when none is being served. */
  readonly occurrence: (routine: string) => { readonly app: string; readonly run: string; readonly schedule?: RoutineSchedule | undefined } | undefined;
  readonly sandbox: () => ServerSandbox | undefined;
  /** The app-call desk a run's capability calls go to (kind `server`); `call` is one per call (`<run>-<n>`), so no two calls of a run share an idempotency key. */
  readonly dispatch: (
    run: string,
    call: string,
    app: string,
    method: string,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    selfTest?: SelfTest,
  ) => Promise<AppReply>;
  readonly kv: PodKv;
  readonly now: () => number;
  readonly log: (event: LogEvent, fields: Readonly<Record<string, string | number>>) => void;
}

export class AppRuns {
  readonly #host: RunsHost;
  readonly #running = new Map<string, number>();
  #total = 0;

  constructor(host: RunsHost) {
    this.#host = host;
  }

  /** Whether `app` has a run under way: a schedule run is skipped while its previous one goes on. */
  busy(app: string): boolean {
    return (this.#running.get(app) ?? 0) > 0;
  }

  /** The last runs of `app`, oldest first. */
  history(app: string): readonly RunRecord[] {
    const held = this.#host.kv.get(`${HISTORY_PREFIX}${app}`);
    return Array.isArray(held) ? (held as RunRecord[]) : [];
  }

  /** The time of `app`'s latest run of `fn`, if any, for an interval schedule. */
  lastRun(app: string, fn: string): number | undefined {
    return this.history(app).findLast((each) => each.fn === fn)?.at;
  }

  async start(request: RunRequest): Promise<RunReply> {
    const host = this.#host;
    if (!host.offered()) {
      return { ok: false, code: "not_available" };
    }
    const installed = host.installed(request.app);
    const server = installed?.manifest.app.server;
    if (installed === undefined || server === undefined || !server.functions.includes(request.fn)) {
      return { ok: false, code: "not_found" };
    }
    if (!this.#grounded(request)) {
      host.log("podapp.run", { app: request.app, fn: request.fn, trigger: request.who.kind, outcome: "not_now" });
      return { ok: false, code: "not_now" };
    }
    if ((this.#running.get(request.app) ?? 0) >= RUNS_PER_APP || this.#total >= RUNS_PER_PERSON) {
      return { ok: false, code: "busy" };
    }
    const interval = this.#onInterval(request);
    if (this.#tooSoon(request, interval) || !this.#takeSigned(request)) {
      host.log("podapp.run", { app: request.app, fn: request.fn, trigger: request.who.kind, outcome: "busy" });
      return { ok: false, code: "busy" };
    }
    const sandbox = host.sandbox();
    const code = host.code(request.app);
    if (sandbox === undefined || code === undefined) {
      return { ok: false, code: "unavailable" };
    }
    return this.#run(request, interval, server.functions, sandbox, code);
  }

  // Whether the schedule entry a run belongs to is an interval: one function may be on several entries, so its name alone does not say which.
  #onInterval(request: RunRequest): boolean {
    const { who } = request;
    if (who.kind === "view") {
      return false;
    }
    if (who.kind === "schedule") {
      return "every" in who.entry;
    }
    const signed = this.#host.occurrence(who.routine)?.schedule;
    const entries = this.#host.installed(request.app)?.manifest.app.server?.schedule ?? [];
    return signed !== undefined && entries.some((each) => each.run === request.fn && "every" in each && runsAt(each, signed));
  }

  // An interval's run comes no sooner after the last of its kind than its interval allows. Only an interval has a gap to keep: a time of day is the app's own choice, however soon
  // after another run it falls, and a view's call is the person's own.
  #tooSoon(request: RunRequest, interval: boolean): boolean {
    if (!interval) {
      return false;
    }
    const { kind } = request.who;
    const last = this.history(request.app).findLast((each) => each.fn === request.fn && each.trigger === kind && each.interval === true)?.at;
    return last !== undefined && this.#host.now() - last < (kind === "routine" ? SIGNED_GAP_MS : AWAKE_GAP_MS);
  }

  // The day's count of signed runs of one app; false once it is spent. Kept in the store so a reset of the object does not give the day back.
  #takeSigned(request: RunRequest): boolean {
    if (request.who.kind !== "routine") {
      return true;
    }
    const day = Math.floor(this.#host.now() / DAY_MS);
    const held = this.#host.kv.get(`${SIGNED_PREFIX}${request.app}`) as { day?: number; count?: number } | undefined;
    const count = held?.day === day ? (held.count ?? 0) : 0;
    if (count >= SIGNED_RUNS_A_DAY) {
      return false;
    }
    this.#host.kv.put(`${SIGNED_PREFIX}${request.app}`, { day, count: count + 1 });
    return true;
  }

  // The two grounds, and nothing else: a connection that is open, or an occurrence served under released keys for exactly this app and function.
  #grounded(request: RunRequest): boolean {
    if (request.who.kind === "routine") {
      const named = this.#host.occurrence(request.who.routine);
      return named !== undefined && named.app === request.app && named.run === request.fn;
    }
    return this.#host.connected();
  }

  async #run(
    request: RunRequest,
    interval: boolean,
    functions: readonly string[],
    sandbox: ServerSandbox,
    code: { hash: string; modules: Readonly<Record<string, string>> },
  ): Promise<RunReply> {
    const host = this.#host;
    const id = crypto.randomUUID();
    this.#running.set(request.app, (this.#running.get(request.app) ?? 0) + 1);
    this.#total += 1;
    const started = host.now();
    let calls = 0;
    const refused = new Map<string, number>();
    try {
      const answer = await sandbox.run(
        {
          app: request.app,
          hash: code.hash,
          modules: code.modules,
          functions,
          fn: request.fn,
          args: request.args,
          trigger: { kind: request.who.kind },
          call: async (method, args) => {
            calls += 1;
            const reply = await host.dispatch(id, `${id}-${calls}`, request.app, method, args, request.signal, request.selfTest);
            if (!reply.ok) {
              refused.set(reply.code, (refused.get(reply.code) ?? 0) + 1);
            }
            return reply.ok ? { ok: true, result: reply.result } : { ok: false, code: reply.code };
          },
        },
        request.signal,
      );
      const outcome = answer.ok ? "ok" : answer.fault;
      this.#record(
        request,
        {
          at: started,
          trigger: request.who.kind,
          fn: request.fn,
          outcome,
          ms: host.now() - started,
          fetches: answer.fetches,
          ...(interval ? { interval } : {}),
        },
        { calls, refused },
      );
      if (answer.ok) {
        return { ok: true, result: answer.result };
      }
      return answer.code === undefined ? { ok: false, code: answer.fault } : { ok: false, code: answer.fault, cause: answer.code };
    } finally {
      const left = (this.#running.get(request.app) ?? 1) - 1;
      if (left <= 0) {
        this.#running.delete(request.app);
      } else {
        this.#running.set(request.app, left);
      }
      this.#total -= 1;
    }
  }

  #record(request: RunRequest, line: RunRecord, calls: { readonly calls: number; readonly refused: ReadonlyMap<string, number> }): void {
    // Log fields are flat, so the refusals are one string of fixed codes: "no_host:1,not_allowed:2".
    const refused = [...calls.refused].map(([code, n]) => `${code}:${n}`).join(",");
    this.#host.log("podapp.run", {
      app: request.app,
      fn: request.fn,
      trigger: line.trigger,
      outcome: line.outcome,
      ms: line.ms,
      fetches: line.fetches,
      calls: calls.calls,
      ...(refused === "" ? {} : { refused }),
    });
    this.#host.kv.put(`${HISTORY_PREFIX}${request.app}`, [...this.history(request.app), line].slice(-RUN_HISTORY));
  }

  /** The app was removed: its history goes with it. */
  forget(app: string): void {
    this.#host.kv.delete(`${HISTORY_PREFIX}${app}`);
    this.#host.kv.delete(`${SIGNED_PREFIX}${app}`);
  }
}
