// Errors to our own GlitchTip through the Sentry SDK for Workers, content-free. Each Durable Object, and each failing request to the Worker, makes
// its own client on its first error and keeps it in a field, never in module scope, which every object in the isolate shares. The SDK's wrappers
// aren't used: they proxy the object's storage, write trace links into it and record request headers, which carry the bearer token.
// Never call the SDK's global API (init, setTag, setUser, setContext, addBreadcrumb, captureException...): its scopes live on globalThis, shared
// by every object in the isolate, and the client merges them into each event, so one person's data could reach another's.
import { CloudflareClient, createTransport, type ErrorEvent, linkedErrorsIntegration, Scope } from "@sentry/cloudflare";
import { contentFreeError, contentFreeEvent, errorCode } from "@sylo/diagnostics/error-event";
import { parseStack } from "@sylo/diagnostics/stack";
import { type Deployment, readDeployment, reportsToUs } from "./env.ts";

/** Production's GlitchTip, the one host its events may go to: a DSN naming any other is refused, so a mistyped secret can't send them elsewhere. */
export const PRODUCTION_GLITCHTIP_HOST = "errors.sylo.im";

/**
 * Staging's GlitchTip on the address Railway generates for it. A staging-only weakening of the host lock: the Worker can't read Railway's variables to
 * know that address exactly, so staging takes any single-label host under it, and what it sends is content-free and scrubbed anyway.
 * Production, and any deployment this code doesn't know, takes only the exact host above.
 */
const GENERATED_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/;

/** Whether a deployment may send its events to `host`: none at all from a standalone server, which sends us nothing (`reportsToUs`). */
export function acceptsGlitchTipHost(deployment: Deployment | undefined, host: string): boolean {
  if (!reportsToUs(deployment)) {
    return false;
  }
  if (host === PRODUCTION_GLITCHTIP_HOST) {
    return true;
  }
  return (deployment === "staging" || deployment === "local") && GENERATED_HOST.test(host);
}

/**
 * A way to the error tracker other than this deployment's own DSN: at a home, the keeper, which holds the address (the home spec, rule 75). `dsn` only lets the
 * SDK make its envelope and never leaves the computer; `component` is the events' tag.
 */
export interface ReportRoute {
  readonly dsn: string;
  readonly component: string;
  readonly send: SendFn;
}

/** The env member a home sets: the way to the tracker through its keeper. Absent in the cloud. */
export interface ReportsEnv {
  readonly HOME_REPORTS?: ReportRoute | undefined;
}

/** The bindings error reporting reads. */
export interface ErrorsEnv {
  /** This environment's GlitchTip DSN, a Worker secret. Unset, as in local dev and the tests, nothing is reported. */
  readonly GLITCHTIP_DSN?: string;
  readonly SYLO_ENV?: string;
  /** The commit this Worker was built from; the deploy passes it with `--var`. */
  readonly SYLO_RELEASE?: string;
}

/** Where an error was caught, as an event's `site` tag: an entry point it escaped from, or a failure its caller handled and carried on. */
export type ErrorSite =
  | "worker.fetch"
  | "pool.refresh"
  | "pictures"
  | "taskkeys"
  | "message_states"
  | "files"
  | "music"
  | "calls"
  | "memory-index"
  | "sylo.start"
  | "sylo.restore"
  | "sylo.fetch"
  | "sylo.alarm"
  | "defaults"
  | "sylo.message"
  | "sylo.close"
  | "turn"
  | "run"
  | "debug.trace"
  | "activity"
  | "client_log"
  | "client_proof"
  | "keeping"
  | "feed"
  | "ideas"
  | "know_how"
  | "core_memory"
  | "learned_skills"
  | "details"
  | "skills"
  | "apps"
  | "voice"
  | "command"
  | "alarm.set"
  | "keys"
  | "outbox"
  | "erase"
  | "error.check"
  | "sylo.oauth"
  | "connectors"
  | "custom"
  | "approvals"
  | "remote"
  | "calls"
  | "sylo.phone"
  | "sylo.cancel"
  | "relay"
  | "relay.alarm"
  | "stamp"
  | "routines"
  | "check-in"
  | "watch"
  | "reminders"
  | "notes"
  | "home"
  | "pages"
  | "receipts"
  | "sweep"
  | "outcomes"
  | "brief"
  | "rejudge"
  | "own-state-cleanup"
  | "cleanup"
  | "slack"
  | "sources"
  | "imports"
  | "stickers"
  | "journal"
  | "work-ledger"
  | "thread-title"
  | "chats"
  | "peers"
  | "artifacts"
  | "attachments"
  | "devices"
  | "onboarding"
  | "todos"
  | "mepedia.seed"
  | "sources.recite"
  | "names.tokenise"
  | "notes.tokenized"
  | "mepedia.rename"
  | "box"
  | "frame"
  | "spend"
  | "model.credit";

/** Whether reporting is on: off with no DSN bound, refused with one that isn't our GlitchTip's. */
export type ReportingState = "on" | "off" | "refused";

/** Sends events; `fetch` unless a test records them. */
export type SendFn = (url: string, init: RequestInit) => Promise<Response>;

export interface ErrorReportsOptions {
  /** Keeps a send alive after the handler returns: the object's or the request's `waitUntil`. */
  readonly waitUntil: (promise: Promise<unknown>) => void;
  readonly send?: SendFn;
  /** Where events go in place of the env's DSN, when the place this runs in has its own way (`Services.keeperReports`). */
  readonly route?: ReportRoute | undefined;
}

/** What the SDK's transport reads back from a send: the status, and GlitchTip's rate-limit headers. */
interface SendResult {
  readonly statusCode: number;
  readonly headers: { readonly "x-sentry-rate-limits": string | null; readonly "retry-after": string | null };
}

/**
 * The `error_code` of an error the runtime threw because it reset this object (a deploy of new code, an abort, a storage fault, an alarm past
 * its time): once reset, the object's storage refuses every call, so whichever call comes next throws, wherever it is. Nothing the object does
 * can prevent it or carry on from it; the runtime starts a fresh instance, which retries the alarm. Reported as a warning under this code, so
 * it is told apart from a fault of ours, and the next one says which it was (GlitchTip #17).
 */
export const OBJECT_RESET_CODE = "object_reset";

const ESCAPED_SITES = ["worker.fetch", "sylo.start", "sylo.fetch", "sylo.alarm", "sylo.message", "sylo.close"] as const;
const TAGS = ["component", "site", "action", "error_code", "processor"] as const;
/**
 * The one message an event may carry: a card field in a processor's frame no recogniser knows (the browser-box spec, rule 101). It is fixed
 * text, and its one tag is the processor's host, so the tracker counts them by host.
 */
export const UNRECOGNISED_PROCESSOR = "card processor not recognised";
const FLUSH_MS = 2000;
/** How many causes deep a reset is looked for, as many as an event keeps. */
const MAX_RESET_CAUSES = 5;
const SEND_MS = 5000;

export class ErrorReports {
  readonly #dsn: string | undefined;
  readonly #state: ReportingState;
  readonly #release: string | undefined;
  readonly #environment: string | undefined;
  readonly #waitUntil: (promise: Promise<unknown>) => void;
  readonly #send: SendFn;
  readonly #component: string;
  #client: CloudflareClient | undefined;

  constructor(env: ErrorsEnv, options: ErrorReportsOptions) {
    const { route } = options;
    // A route's own address is checked where it is held (at a home, by the keeper), so the env's host lock doesn't apply to its placeholder.
    this.#state = route === undefined ? reportingState(env.GLITCHTIP_DSN, readDeployment(env.SYLO_ENV)) : "on";
    this.#dsn = route?.dsn ?? (this.#state === "on" ? env.GLITCHTIP_DSN : undefined);
    this.#release = env.SYLO_RELEASE === "" ? undefined : env.SYLO_RELEASE;
    this.#environment = readDeployment(env.SYLO_ENV);
    this.#waitUntil = options.waitUntil;
    this.#send = route?.send ?? options.send ?? ((url, init) => fetch(url, init));
    this.#component = route?.component ?? "edge";
  }

  get state(): ReportingState {
    return this.#state;
  }

  /**
   * Sends a content-free event for `error`, without waiting, and returns its id; undefined where reporting isn't on. `action` names the command
   * that failed.
   */
  report(error: unknown, site: ErrorSite, action?: string): string | undefined {
    const client = this.#clientOrUndefined();
    if (client === undefined) {
      return undefined;
    }
    const reset = isObjectReset(error);
    const code = errorCode(error) ?? (reset ? OBJECT_RESET_CODE : undefined);
    const scope = new Scope();
    scope.setClient(client);
    if (reset) {
      scope.setLevel("warning");
    }
    scope.setTags({
      component: this.#component,
      site,
      ...(action === undefined ? {} : { action: action.replaceAll(" ", ".") }),
      ...(code === undefined ? {} : { error_code: code }),
    });
    const handled = !ESCAPED_SITES.some((escaped) => escaped === site);
    // Made here, so an error with no frames of its own is shown with where it was reported from.
    const eventId = scope.captureException(contentFreeError(error, new Error()), { mechanism: { type: "generic", handled } });
    this.#waitUntil(this.flush());
    return eventId;
  }

  /**
   * The event for a card processor no recogniser knows (the browser-box spec, rule 101): its message, the level `info` and the tag `processor`
   * with the frame's host, and nothing else of the account, the run, the merchant or the page. Its id; undefined where reporting isn't on.
   */
  processorNotRecognised(host: string): string | undefined {
    const client = this.#clientOrUndefined();
    if (client === undefined) {
      return undefined;
    }
    const scope = new Scope();
    scope.setClient(client);
    scope.setLevel("info");
    scope.setTags({ processor: host });
    const eventId = scope.captureMessage(UNRECOGNISED_PROCESSOR, "info");
    this.#waitUntil(this.flush());
    return eventId;
  }

  /** Waits for the events in flight, at most 2 s; false if some didn't make it. */
  flush(): Promise<boolean> {
    return this.#client === undefined ? Promise.resolve(true) : this.#client.flush(FLUSH_MS);
  }

  /** Runs `work`, and reports what it throws before throwing it on: for an entry point whose errors would otherwise reach only the runtime. */
  run<T>(site: ErrorSite, work: () => T): T {
    try {
      return work();
    } catch (error) {
      this.report(error, site);
      throw error;
    }
  }

  /**
   * `run` for work that returns a promise. It waits for the event to be sent (2 s at most) before throwing on: an alarm or a start-up that fails
   * ends the invocation, and a Durable Object's `waitUntil` doesn't promise to keep it running for the send.
   */
  async runAsync<T>(site: ErrorSite, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      this.report(error, site);
      await this.flush();
      throw error;
    }
  }

  #clientOrUndefined(): CloudflareClient | undefined {
    if (this.#dsn === undefined) {
      return undefined;
    }
    this.#client ??= this.#newClient(this.#dsn);
    return this.#client;
  }

  // No default integrations: they add breadcrumbs (console, fetch), request data and trace headers. No tracing, sessions or client reports either.
  #newClient(dsn: string): CloudflareClient {
    const client = new CloudflareClient({
      dsn,
      ...(this.#release === undefined ? {} : { release: this.#release }),
      ...(this.#environment === undefined ? {} : { environment: this.#environment }),
      integrations: [linkedErrorsIntegration()],
      stackParser: parseStack,
      transport: (options) => createTransport(options, (request) => this.#post(options.url, request.body)),
      beforeSend: scrubbed,
      beforeSendTransaction: () => null,
      beforeBreadcrumb: () => null,
      maxBreadcrumbs: 0,
      sendClientReports: false,
      enhanceFetchErrorMessages: false,
      cacheClient: false,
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

/** Whether `error`, or an error it was caused by, is the runtime's reset of this object, which marks its errors `durableObjectReset`. */
export function isObjectReset(error: unknown): boolean {
  let each: unknown = error;
  for (let depth = 0; depth <= MAX_RESET_CAUSES && each instanceof Error; depth++) {
    if ((each as Error & { readonly durableObjectReset?: unknown }).durableObjectReset === true) {
      return true;
    }
    each = each.cause;
  }
  return false;
}

/** The event that leaves: only the allowlisted fields, and a message only when it is the one fixed text an event may carry. */
function scrubbed(event: ErrorEvent): ErrorEvent {
  const fixed = event.message === UNRECOGNISED_PROCESSOR || event.logentry?.message === UNRECOGNISED_PROCESSOR;
  const kept = contentFreeEvent(event, { tags: TAGS });
  if (!fixed) {
    return { ...kept, type: undefined };
  }
  // The message's event says nothing but its host: the stack the SDK attaches to a message is where it was sent from, which counts nothing.
  const { exception: _, debug_meta: __, ...bare } = kept;
  return { ...bare, message: UNRECOGNISED_PROCESSOR, type: undefined };
}

function reportingState(dsn: string | undefined, deployment: Deployment | undefined): ReportingState {
  if (dsn === undefined || dsn === "") {
    return "off";
  }
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    return "refused";
  }
  const isOurs =
    url.protocol === "https:" && acceptsGlitchTipHost(deployment, url.hostname) && url.port === "" && url.username !== "" && /^\/\d+$/.test(url.pathname);
  return isOurs && url.password === "" && url.search === "" && url.hash === "" ? "on" : "refused";
}

/** The live check's route on the Worker: only where dev tokens are taken, so production answers 404. */
export const ERROR_CHECK_PATH = "/dev/error-check";

/** The live check's answer: whether reporting is on, the event's id, and whether it was sent. */
export interface ErrorCheck {
  readonly reporting: ReportingState;
  readonly eventId: string | null;
  readonly sent: boolean;
}

const CANARY = /^[A-Za-z0-9-]{8,64}$/;

/** The canary from a check's body, `{"canary": "<8 to 64 letters, digits and ->"}`. */
export function readCanary(body: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  const canary = typeof value === "object" && value !== null && "canary" in value ? value.canary : undefined;
  return typeof canary === "string" && CANARY.test(canary) ? canary : undefined;
}

/** Throws an error with the check's canary in it, reports it as a failure your Sylo carries on from is reported, and waits for it to be sent. */
export async function checkErrors(reports: ErrorReports, canary: string): Promise<ErrorCheck> {
  let eventId: string | undefined;
  try {
    throw plantedError(canary);
  } catch (error) {
    eventId = reports.report(error, "error.check");
  }
  const sent = eventId !== undefined && (await reports.flush());
  return { reporting: reports.state, eventId: eventId ?? null, sent };
}

/** An error with a canary in its message, in a frame its message forges, in its cause and in a property. */
export function plantedError(canary: string): Error {
  const error = new Error(`error check ${canary}\n    at ${canary} (${canary}.js:1:1)`, { cause: new Error(canary) });
  return Object.assign(error, { canary });
}
