// A guard around the edge tests' pool, so a test file whose worker never says it finished fails fast, or is let go with a warning, rather than
// holding its slot until the job's 20 minute timeout.
//
// Vitest gives a test file a slot in the pool and takes it back only when the file's worker posts `testfileFinished`. The edge's files run in
// workerd, where a file's last Durable Object event (an alarm pass, a socket close, a call to another object made after it returned) can still
// be on its way to the Node host when the file's worker is torn down. The host's reply is then lost, the worker's `await rpcDone()` never ends, and
// the message never leaves it: every test of the file has reported, and `tests (edge 2/8)` waits for the rest of the 20 minutes with the files
// all shown as passed (cloudflare/workers-sdk#15920). The pool has no timeout of its own for this.
//
// This watches each file's run from the host side, where the pool's worker is wrapped:
// - a file whose tests have all reported but whose worker has not posted `testfileFinished` after SETTLED_GRACE_MS is let go: its slot is freed,
//   its `stop` is answered at once, and a warning names the file. Its results are the ones the tests reported; nothing is made up.
// - a file whose tests have not all reported after FILE_LIMIT_MS is failed, with its name and how long it ran, instead of hanging.
// Remove it when the pool frees a file's slot whatever is in flight.
import type { Plugin } from "vitest/config";

/** A tuning knob from the environment, which only the proof of the guard sets (the numbers below are what runs). */
function knob(name: string): string | undefined {
  // biome-ignore lint/style/noProcessEnv: a test-config file's knobs, set by hand to prove the guard.
  return process.env[name];
}

/** How long a file whose tests have all reported may go without its worker saying it finished. */
const SETTLED_GRACE_MS = Number(knob("SYLO_POOL_GUARD_GRACE_MS") ?? 20_000);
/** How long a file may run, from the request to run it to its last report. A file takes seconds; the slowest of a loaded runner, under a minute. */
const FILE_LIMIT_MS = Number(knob("SYLO_POOL_GUARD_LIMIT_MS") ?? 300_000);
/** How often the watch looks. */
const TICK_MS = 1000;
/** Set to a path fragment to make that file's worker's `testfileFinished` vanish, as the lost reply does: how the guard is proven, and nothing else. */
const DROP_FINISH = knob("SYLO_POOL_GUARD_DROP_FINISH") ?? "";

/** What the pool's worker sends and hears, as far as the guard reads it. */
interface PoolMessage {
  readonly type?: string;
  // biome-ignore lint/style/useNamingConvention: Vitest's own message field.
  readonly __vitest_worker_response__?: boolean;
  readonly context?: { readonly files?: readonly { readonly filepath?: string }[] };
  readonly error?: unknown;
}

interface PoolWorker {
  send(message: PoolMessage): void;
  on(event: string, callback: (message: PoolMessage) => void): void;
}

interface TaskResult {
  readonly state?: string;
}

interface VitestState {
  readonly filesMap: ReadonlyMap<string, readonly { readonly result?: TaskResult }[]>;
}

interface PoolOptions {
  readonly project: { readonly vitest: { readonly state: VitestState } };
}

interface PoolRunner {
  createPoolWorker(options: PoolOptions): PoolWorker;
}

/** Whether every project's copy of the file has a final result: Vitest sets it when the file's last test and hook have reported. */
function reported(state: VitestState, filepaths: readonly string[]): boolean {
  return filepaths.every((filepath) => {
    const copies = state.filesMap.get(filepath);
    return (
      copies !== undefined &&
      copies.length > 0 &&
      copies.every((file) => file.result?.state === "pass" || file.result?.state === "fail" || file.result?.state === "skip")
    );
  });
}

/** `worker`, its runs watched. */
function guard(worker: PoolWorker, options: PoolOptions): PoolWorker {
  let deliver: ((message: PoolMessage) => void) | undefined;
  let lastFiles: readonly string[] = [];
  let watch: ReturnType<typeof setInterval> | undefined;
  let letGo = false;
  const send = worker.send.bind(worker);
  const on = worker.on.bind(worker);

  /** Frees the file's slot as the worker would have. */
  const finish = (error?: Error): void => {
    letGo = true;
    clearInterval(watch);
    deliver?.(reply("testfileFinished", error === undefined ? undefined : serializable(error)));
  };

  worker.on = (event, callback) => {
    if (event !== "message") {
      on(event, callback);
      return;
    }
    deliver = callback;
    on(event, (message) => {
      if (message.__vitest_worker_response__ === true && message.type === "testfileFinished") {
        if (DROP_FINISH !== "" && lastFiles.some((file) => file.includes(DROP_FINISH))) {
          return;
        }
        clearInterval(watch);
      }
      callback(message);
    });
  };

  worker.send = (message) => {
    // The worker is let go: it is not asked to stop, which it could not answer.
    if (letGo && message.type === "stop") {
      deliver?.(reply("stopped"));
      return;
    }
    send(message);
    if (message.type !== "run") {
      return;
    }
    const files = (message.context?.files ?? []).flatMap((file) => (file.filepath === undefined ? [] : [file.filepath]));
    lastFiles = files;
    const name = files.map((file) => file.split("/").slice(-2).join("/")).join(", ");
    const startedAt = Date.now();
    let reportedAt: number | undefined;
    watch = setInterval(() => {
      const now = Date.now();
      if (reported(options.project.vitest.state, files)) {
        reportedAt ??= now;
        if (now - reportedAt >= SETTLED_GRACE_MS) {
          process.stderr.write(
            `[pool guard] ${name}: all its tests reported ${Math.round((now - reportedAt) / 1000)} s ago, but its worker never said it finished. ` +
              "Its slot is freed (cloudflare/workers-sdk#15920).\n",
          );
          finish();
        }
      } else if (now - startedAt >= FILE_LIMIT_MS) {
        finish(
          new Error(`${name}: its tests had not all reported after ${Math.round((now - startedAt) / 1000)} s, so the file was failed rather than waited on`),
        );
      }
    }, TICK_MS);
    watch.unref();
  };
  return worker;
}

/** A message the pool's worker would have sent the host. */
function reply(type: string, error?: unknown): PoolMessage {
  // biome-ignore lint/style/useNamingConvention: Vitest's own message field.
  return { type, __vitest_worker_response__: true, ...(error === undefined ? {} : { error }) };
}

/** A thrown error as Vitest's own message carries it. */
function serializable(error: Error): { name: string; message: string; stack?: string } {
  return { name: error.name, message: error.message, ...(error.stack === undefined ? {} : { stack: error.stack }) };
}

/** A plugin that wraps the pool the Cloudflare plugin set, so it goes after `cloudflareTest` in the config's plugins. */
export function poolGuard(): Plugin {
  return {
    name: "sylo:pool-guard",
    configureVitest(context) {
      // Vitest types the pool as the name of one, and the Cloudflare plugin sets it to the pool itself.
      const config = context.project.config as unknown as { poolRunner?: PoolRunner };
      const inner = config.poolRunner;
      if (inner === undefined) {
        throw new Error("The Cloudflare plugin has not set the pool yet: poolGuard() goes after cloudflareTest() in the plugins.");
      }
      config.poolRunner = { ...inner, createPoolWorker: (options) => guard(inner.createPoolWorker(options), options) };
    },
  };
}
