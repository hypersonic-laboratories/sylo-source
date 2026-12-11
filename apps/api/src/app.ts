import type { IncomingMessage, ServerResponse } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { type AuthDeps, addAuthRoutes } from "./auth/routes.ts";
import { errFields } from "./errors.ts";
import type { HealthProblem } from "./health.ts";
import type { Logger } from "./log.ts";
import { STOP_PATH } from "./mail/outbox.ts";
import { addStopRoutes, type StopDeps } from "./mail/stop.ts";

export interface AppDeps {
  readonly health: () => Promise<HealthProblem | undefined>;
  readonly log: Logger;
  /** Reports a request's failure to the error tracker, without the request. */
  readonly report: (error: unknown) => void;
  /** The sign-in routes; without them only the health check answers here. */
  readonly auth?: AuthDeps;
  /** The page a reminder's stop link opens (rule 214); without it `/mail/stop` is a 404. */
  readonly mail?: StopDeps;
  /**
   * The edition's own routes, added after sign-in's: the commercial edition's billing where it is set up. Where none are added every `/billing` path
   * is a 404, which is how a deployment with billing closed answers.
   */
  readonly routes?: (app: Hono) => void;
}

/** The routes outside the backend API spec: the health check, sign-in, the reminder's stop page and the edition's own (billing). */
export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  app.use(secureHeaders());
  app.get("/health", async (c) => {
    c.header("cache-control", "no-store");
    const problem = await deps.health();
    return problem === undefined ? c.text("ok") : c.text(problem, 503);
  });
  if (deps.auth !== undefined) {
    addAuthRoutes(app, deps.auth);
  }
  if (deps.mail !== undefined) {
    addStopRoutes(app, deps.mail);
  }
  if (deps.routes !== undefined) {
    deps.routes(app);
  }
  app.notFound((c) => c.json({ error: "not_found" }, 404));
  // Without this Hono writes the raw error with console.error; a client only ever sees a fixed code.
  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return error.getResponse();
    }
    deps.log.event("request.failed", errFields(error));
    deps.report(error);
    return c.json({ error: "internal" }, 500);
  });
  return app;
}

export type NodeListener = (incoming: IncomingMessage, outgoing: ServerResponse) => Promise<void>;

/**
 * One listener for the whole backend. The health check, sign-in, the stop page and billing go to the Hono app. Everything else is the backend API spec's, handled from
 * the request as it came: Hono would read the target through `URL`, which resolves `..` and percent-escapes, and the spec routes only targets
 * exactly as they were signed (rule 2).
 */
export function createListener(app: Hono, v1: NodeListener): NodeListener {
  const hono = getRequestListener(app.fetch);
  return (incoming, outgoing) => {
    const path = (incoming.url ?? "").split("?", 1)[0] ?? "";
    return path === "/health" || path.startsWith("/auth/") || path === STOP_PATH || path === "/billing" || path.startsWith("/billing/")
      ? hono(incoming, outgoing)
      : v1(incoming, outgoing);
  };
}
