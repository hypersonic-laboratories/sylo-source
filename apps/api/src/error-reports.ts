// Errors to our own GlitchTip through Sentry's core client, content-free. The SDK is handed a stand-in for each error (its class name and frames,
// no message or property) and every event is copied field by field from an allowlist before it leaves (packages/diagnostics). One client for the
// process, and never the SDK's global API (init, setTag, setUser, captureException...): every request shares the process, and the global
// scopes would merge whatever one request set into another's events.
import { createTransport, type ErrorEvent, linkedErrorsIntegration, Scope } from "@sentry/core";
import { ServerRuntimeClient } from "@sentry/core/server";
import { contentFreeError, contentFreeEvent, errorCode } from "@sylo/diagnostics/error-event";
import { parseStack } from "@sylo/diagnostics/stack";

/** Production's GlitchTip: production's events go only here, whatever is configured, so a mistyped variable can't send them elsewhere. */
export const PRODUCTION_GLITCHTIP_HOST = "errors.sylo.im";

/**
 * The one host a deployment's DSN may name, exactly. Production's is fixed above. Elsewhere it's this environment's GlitchTip, by the address
 * Railway generated for it, which .railway/railway.ts sets as GLITCHTIP_HOST from a reference: reviewed code, not a literal. Unset, production's.
 */
export function glitchtipHost(environment: string, configured: string | undefined): string {
  return environment === "production" || configured === undefined ? PRODUCTION_GLITCHTIP_HOST : configured;
}

/** Where an error was caught, as an event's `site` tag; `alert` is not an error but something a maintainer acts on by hand (`edition.ts`, `Alert`). */
export type ErrorSite = "request" | "process" | "migrate" | "alert";

/** Whether reporting is on: off with no DSN set, refused with one that isn't our GlitchTip's. */
export type ReportingState = "on" | "off" | "refused";

/** Sends events; `fetch` unless a test records them. */
export type SendFn = (url: string, init: { method: "POST"; body: string | Uint8Array; signal: AbortSignal }) => Promise<Response>;

export interface ErrorReportsOptions {
  /** The `api` service's DSN in its environment's GlitchTip project. Unset, as in local dev and the tests, nothing is reported. */
  readonly dsn: string | undefined;
  /** The commit this build was deployed from. */
  readonly release: string | undefined;
  readonly environment: string;
  /** `GLITCHTIP_HOST`, outside production the one host the DSN may name. */
  readonly glitchtipHost?: string | undefined;
  readonly send?: SendFn;
}

/** What the SDK's transport reads back from a send: the status, and GlitchTip's rate-limit headers. */
interface SendResult {
  readonly statusCode: number;
  readonly headers: { readonly "x-sentry-rate-limits": string | null; readonly "retry-after": string | null };
}

const TAGS = ["component", "site", "error_code"] as const;
const HANDLED_SITES: readonly ErrorSite[] = ["request", "alert"];
const FLUSH_MS = 2_000;
const SEND_MS = 5_000;

export class ErrorReports {
  readonly state: ReportingState;
  readonly #client: ServerRuntimeClient | undefined;
  readonly #send: SendFn;

  constructor(options: ErrorReportsOptions) {
    this.state = reportingState(options.dsn, glitchtipHost(options.environment, options.glitchtipHost));
    this.#send = options.send ?? ((url, init) => fetch(url, init));
    this.#client = this.state === "on" && options.dsn !== undefined ? this.#newClient(options.dsn, options) : undefined;
  }

  /** Sends a content-free event for `error` without waiting, and returns its id; undefined where reporting isn't on. */
  report(error: unknown, site: ErrorSite): string | undefined {
    if (this.#client === undefined) {
      return undefined;
    }
    const code = errorCode(error);
    const scope = new Scope();
    scope.setClient(this.#client);
    scope.setTags({ component: "api", site, ...(code === undefined ? {} : { error_code: code }) });
    const handled = HANDLED_SITES.includes(site);
    // Made here, so an error with no frames of its own is shown with where it was reported from.
    return scope.captureException(contentFreeError(error, new Error()), { mechanism: { type: "generic", handled } });
  }

  /** Waits for the events in flight, at most 2 s; false if some didn't make it. */
  flush(): Promise<boolean> {
    return this.#client === undefined ? Promise.resolve(true) : Promise.resolve(this.#client.flush(FLUSH_MS));
  }

  // No default integrations: they add breadcrumbs (console, http), request data and trace headers. No tracing, sessions or client reports.
  #newClient(dsn: string, options: ErrorReportsOptions): ServerRuntimeClient {
    const client = new ServerRuntimeClient({
      dsn,
      ...(options.release === undefined ? {} : { release: options.release }),
      environment: options.environment,
      platform: "node",
      runtime: { name: "node" },
      integrations: [linkedErrorsIntegration()],
      stackParser: parseStack,
      transport: (transportOptions) => createTransport(transportOptions, (request) => this.#post(transportOptions.url, request.body)),
      beforeSend: scrubbed,
      beforeBreadcrumb: () => null,
      maxBreadcrumbs: 0,
      sendClientReports: false,
    });
    client.init();
    return client;
  }

  async #post(url: string, body: string | Uint8Array): Promise<SendResult> {
    const response = await this.#send(url, { method: "POST", body, signal: AbortSignal.timeout(SEND_MS) });
    await response.body?.cancel();
    return {
      statusCode: response.status,
      headers: { "x-sentry-rate-limits": response.headers.get("x-sentry-rate-limits"), "retry-after": response.headers.get("retry-after") },
    };
  }
}

/** The event that leaves: only the allowlisted fields. */
function scrubbed(event: ErrorEvent): ErrorEvent {
  return { ...contentFreeEvent(event, { tags: TAGS }), type: undefined };
}

export function reportingState(dsn: string | undefined, host: string): ReportingState {
  if (dsn === undefined || dsn === "") {
    return "off";
  }
  const url = URL.parse(dsn);
  if (url === null) {
    return "refused";
  }
  const isOurs = url.protocol === "https:" && url.hostname === host && url.port === "" && url.username !== "" && /^\/\d+$/.test(url.pathname);
  return isOurs && url.password === "" && url.search === "" && url.hash === "" ? "on" : "refused";
}
