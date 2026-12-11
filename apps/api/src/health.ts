import { setTimeout as sleep } from "node:timers/promises";
import type pg from "pg";
import { schemaVersion } from "./db/migrate.ts";
import { errFields } from "./errors.ts";
import type { Logger } from "./log.ts";

/** Why this instance can't serve, as a content-free code. Railway's deploy waits for a healthy answer before it moves traffic. */
export type HealthProblem = "draining" | "database_unavailable" | "schema_behind";

export interface HealthDeps {
  readonly pool: Pick<pg.Pool, "query">;
  readonly schema: string;
  /** The newest migration this build ships. A newer database is fine: migrations only ever add what older code can ignore. */
  readonly expectedVersion: number;
  readonly isDraining: () => boolean;
  readonly log: Logger;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 3_000;

export function createHealthCheck(deps: HealthDeps): () => Promise<HealthProblem | undefined> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return async () => {
    if (deps.isDraining()) {
      return "draining";
    }
    // pg has no AbortSignal: race the query, and let a slow one finish on its own.
    const timer = new AbortController();
    const timeout = sleep(timeoutMs, undefined, { signal: timer.signal }).then(() => {
      throw new RangeError("health check timed out");
    });
    let version: number;
    try {
      version = await Promise.race([schemaVersion(deps.pool, deps.schema), timeout]);
    } catch (error) {
      deps.log.event("health.failed", { problem: "database_unavailable", ...errFields(error) });
      return "database_unavailable";
    } finally {
      timer.abort();
    }
    if (version < deps.expectedVersion) {
      deps.log.event("health.failed", { problem: "schema_behind", version, expected: deps.expectedVersion });
      return "schema_behind";
    }
    return undefined;
  };
}
