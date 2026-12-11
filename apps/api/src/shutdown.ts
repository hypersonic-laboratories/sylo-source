import type { Server } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type { Logger } from "./log.ts";

export interface ShutdownDeps {
  readonly server: Server;
  readonly pool: { end(): Promise<void> };
  /** How long requests already in flight get to finish. Keep it under the host's wait between SIGTERM and SIGKILL. */
  readonly graceMs: number;
  readonly log: Logger;
  /** Called first, so health checks answer `draining` while requests finish. */
  readonly onDraining: () => void;
}

const IDLE_SWEEP_MS = 100;

/**
 * Returns the shutdown: stop accepting connections, let requests in flight finish for up to `graceMs`, cut whatever is left, then close the
 * pool. Calling it again returns the same promise.
 */
export function createShutdown(deps: ShutdownDeps): () => Promise<void> {
  let running: Promise<void> | undefined;
  const run = async (): Promise<void> => {
    const started = performance.now();
    deps.onDraining();
    const closed = new Promise<void>((resolve) => deps.server.close(() => resolve()));
    // A keep-alive connection that finishes its request goes idle; close idle ones as they appear, or close() waits for their timeout.
    deps.server.closeIdleConnections();
    const sweep = setInterval(() => deps.server.closeIdleConnections(), IDLE_SWEEP_MS);
    const grace = new AbortController();
    const forced = await Promise.race([closed.then(() => false), sleep(deps.graceMs, true, { signal: grace.signal }).catch(() => false)]);
    grace.abort();
    clearInterval(sweep);
    if (forced) {
      deps.server.closeAllConnections();
      await closed;
    }
    await deps.pool.end();
    deps.log.event("server.stopped", { ms: Math.round(performance.now() - started), forced });
  };
  return () => {
    running ??= run();
    return running;
  };
}
