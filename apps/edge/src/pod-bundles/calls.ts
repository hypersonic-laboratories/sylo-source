// The one boundary an app's screen reaches the pod through (spec 2.4; apps spec rule 24): `AppCalls`, in the person's own object. A call is answered only after, in order: the account's
// mode offers pod bundles, the app is installed, the view's rate holds, the method is one the app API names, the person granted the capability it needs (grants are written by the
// `app_grant` frame alone, `grants.ts`), and its arguments pass their schema. Only then does it reach an implementation that already exists: the Hub apps' saved items, files,
// notices and metered AI, the guarded fetch, and the person's linked computers. Results go to the app that asked and nowhere else; nothing here logs more than ids, codes and
// counts. `receive` is the only entry from a connection; a later server-side caller enters `dispatch` with `kind: "server"` and meets the same checks.
import { apiMethod, methodAllowed } from "@sylo/bundle/api";
import { type AppManifest, AUTO_ACTIONS } from "@sylo/bundle/manifest";
import { CommandError } from "@sylo/cli/command";
import type { HostAnswer, HostArg } from "@sylo/cli/context";
import type { GuardedFetch } from "@sylo/cli/guarded-fetch";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readAppSchema } from "@sylo/protocol/client/app-schema";
import { APP_ERROR_CODES, type AppErrorCode, MAX_APP_CALL_BYTES } from "@sylo/protocol/client/pod-bundles";
import {
  AI_CALLS_A_DAY,
  AiMinute,
  type AppAiCall,
  type AppAiRequest,
  type AppAiResult,
  holdsSecret,
  MAX_AI_ANSWER,
  MAX_AI_INPUT,
  MAX_AI_MESSAGES,
  maskAppText,
  readAnswer,
  requestOf,
  secondsToDayEnd,
} from "../hub-apps/ai.ts";
import type { HubAppCaps } from "../hub-apps/caps.ts";
import type { AppFilesDesk } from "../hub-apps/files.ts";
import type { AppKvDesk } from "../hub-apps/kv.ts";
import { AppFailed, SyloError } from "../hub-apps/sandbox.ts";
import type { Log } from "../log.ts";
import type { AppNote, AppNoteResult } from "../notifier.ts";
import { type AppMedia, mediaHandlers } from "./calls-media.ts";
import { type AppMemory, memoryHandlers } from "./calls-memory.ts";
import { type AppChat, type AppDrive, type AppJournal, type AppMepedia, type AppTasks, moreHandlers } from "./calls-more.ts";
import { netOrigins, type PodGrants } from "./grants.ts";
import {
  checkedPicks,
  checkedUrl,
  FETCH_SECONDS,
  type HostFetchResult,
  hostFetchCleanProgram,
  hostFetchProgram,
  hostFetchSliceProgram,
  joinSlices,
  readHostFetch,
  readSlice,
  sliceCount,
} from "./host-fetch.ts";
import { isServerCode, SERVER_CODES, type ServerCode } from "./limits.ts";
import { NET_CALLS_A_DAY, NET_CALLS_A_MINUTE, NetRefusal, netSend } from "./net.ts";
import type { AppRuns, RunCode } from "./runs.ts";
import type { AppSecrets } from "./secrets.ts";
import { TABLE_OPS, type TableHost, TableRefusal } from "./tables.ts";

/** The calls a view may make in a second and have under way at once. */
export const VIEW_CALLS_A_SECOND = 50;
export const VIEW_CALLS_IN_FLIGHT = 32;
/** How long one call may take in all. */
const CALL_MS = 60_000;
const SECOND_MS = 1000;
const DAY_MS = 86_400_000;
/** The most linked computers one call with no `host` named is tried on. */
const MAX_HOST_TRIES = 4;
const MAX_FILE_BYTES_IN_FRAME = 150 * 1024;

/**
 * Who is asking: a connection's view, the app's own server function, or a piece of Sylo's work (a turn or run) running one of the app's actions for the person. Each meets every check below.
 */
export type AppCaller =
  | { readonly kind: "client"; readonly view: string }
  | { readonly kind: "server"; readonly run: string; readonly selfTest?: SelfTest }
  | { readonly kind: "work"; readonly run: string; readonly selfTest?: SelfTest };

/**
 * The provisional grant of an install's one self-test run (spec G.2.2): the capabilities the manifest declares less `background`, for that run alone and never kept. The calls it
 * refused are collected in `refused`, in order, so the install can say which one failed.
 */
export interface SelfTest {
  readonly allow: readonly string[];
  /** `denied` is told here alone: a key the manifest does not declare for that origin. The function and a screen still get `not_allowed`. */
  readonly refused: { readonly method: string; readonly code: AppFailCode | "denied" }[];
  /** Every method the run called, refused or not, in order: what the self-test says it did not check. */
  readonly called?: string[];
}

/** The only methods a self-test run may call: reads of the person's or the app's own data, so the run proves a read without changing a thing (invariant 32). Anything not listed, a future method included, is refused. */
export const SELF_TEST_READS = [
  "db.list",
  "db.get",
  "db.query",
  "context",
  "kv.get",
  "kv.list",
  "files.read",
  "files.list",
  "host.list",
  "host.files.list",
  "host.files.find",
  "host.files.read",
  "secrets.status",
  "host.fetch",
  "net.fetch",
] as const;

/** Whether a self-test run may make this call: a listed read, and `net.fetch` only as a plain GET with no body. */
function selfTestMay(method: string, args: Readonly<Record<string, unknown>> | undefined): boolean {
  if (!(SELF_TEST_READS as readonly string[]).includes(method)) {
    return false;
  }
  if (method !== "net.fetch") {
    return true;
  }
  const verb = args?.method;
  return (verb === undefined || (typeof verb === "string" && verb.toUpperCase() === "GET")) && (args?.body === undefined || args.body === null);
}

export interface AppCallRequest {
  readonly app: string;
  readonly call: string;
  readonly method: string;
  readonly args?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * The words a refusal is told in. A server code (`no_key`, a declared key the person has not typed in, and each code that names a limit) is only ever told to a server function,
 * the install's self-test and Sylo's own work: a screen's call gets its wire code (`SERVER_CODES`), so the wire to a device keeps its fixed set.
 */
export type AppFailCode = AppErrorCode | ServerCode;
type Refusal = { readonly ok: false; readonly code: AppFailCode; readonly retryAfter?: number };
export type AppReply = { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly code: AppFailCode; readonly retryAfter?: number };
/** What a device is answered: the same, never a server code. */
export type DeviceReply = { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly code: AppErrorCode; readonly retryAfter?: number };

/** An installed app as the desk needs it: its version and manifest. Undefined for an id the registry does not hold as an app. */
export interface InstalledApp {
  readonly version: number;
  /** The kept bundle's hash: a screen's last problem is forgotten when the bundle changes. */
  readonly hash?: string;
  readonly title: string;
  readonly manifest: AppManifest;
}

/** A linked computer as an app is shown it by `host.list`. */
export interface AppHostRow {
  readonly id: string;
  readonly name?: string;
  readonly state: string;
  readonly ops: readonly string[];
}

/** The person's linked computers, as `Hosts.callOn` and the rows of `mac-pick.ts` give them. */
export interface AppHosts {
  rows(): readonly AppHostRow[];
  /** The computer a call with no choice goes to when several are online: the one the person's work was last on. */
  preferred(): string | undefined;
  call(hostId: string, op: string, args: Readonly<Record<string, HostArg>>, signal: AbortSignal, key: string): Promise<HostAnswer>;
}

export interface AppCallsHost {
  /** Whether the account's loop mode offers pod bundles now (invariant 1), read at each call. */
  readonly offered: () => boolean;
  readonly installed: (app: string) => InstalledApp | undefined;
  readonly grants: PodGrants;
  readonly now: () => number;
  readonly random: () => number;
  /** The person's time zone, `undefined` when none is known (the day then reads in UTC). */
  readonly zone?: () => string | undefined;
  readonly log: Log;
  readonly kv: AppKvDesk | undefined;
  readonly files: AppFilesDesk | undefined;
  /** The Hub apps' day counts, which every pod app's caps share the mechanism of. */
  readonly limits: HubAppCaps;
  /** One metered call of the person's AI for `app` (the one ledger books it under the app); its words pass the masker in `askApp`. */
  readonly ask: (app: string, request: AppAiRequest, signal: AbortSignal) => Promise<AppAiResult>;
  readonly dailyAiCalls?: number;
  readonly notify?: (note: AppNote) => Promise<AppNoteResult>;
  readonly fetch: GuardedFetch;
  readonly hosts?: AppHosts | undefined;
  /** The keys the person typed in for pod apps (spec A.2.5); none where the deployment keeps none. */
  readonly secrets?: AppSecrets;
  /** Where a function of an app's server code is run (spec A.2.3); none where the deployment has no loader. */
  readonly runs?: AppRuns;
  /** The metered media and search services (`calls-media.ts`), each booked under the app; absent where none is configured. */
  readonly media?: AppMedia;
  /** The person's notes, facts and reminders (`calls-memory.ts`). */
  readonly memory?: AppMemory;
  /** The person's tasks, chat, journal, Mepedia pages and Drive (`calls-more.ts`); each absent where the deployment has none. */
  readonly more?: {
    readonly tasks?: AppTasks;
    readonly chat?: AppChat;
    readonly journal?: AppJournal;
    readonly mepedia?: AppMepedia;
    readonly drive?: AppDrive;
  };
}

/** What one app did, as its detail page lists it: the method and whether it went through, never an argument or a result. */
export interface AppActivity {
  readonly at: number;
  readonly method: string;
  readonly ok: boolean;
  /** Why it did not go through: one of the fixed codes, never a word of the app's or the host's. */
  readonly code?: AppFailCode;
}
/** The most activity kept for each app, and the most apps. */
const MOST_ACTIVITY = 50;
const MOST_ACTIVE_APPS = 64;

/** The kinds a screen's report may name (a message never leaves the device). */
export const VIEW_MESSAGE_CHARS = 160;
export const VIEW_KINDS = ["exception", "rejection", "blocked", "stalled"] as const;

/** `at` as YYYY-MM-DD in `zone`, UTC for none or one `Intl` does not know. */
export function dayInZone(at: number, zone: string | undefined): string {
  const parts = (z: string) => new Intl.DateTimeFormat("en-CA", { timeZone: z, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  try {
    return parts(zone ?? "UTC");
  } catch {
    return parts("UTC");
  }
}

const ok = (result: unknown): AppReply => ({ ok: true, result });
// The code is read through the fixed set so a log line or an activity row can never carry anything else.
const fixed = (code: string): AppFailCode => (isServerCode(code) || (APP_ERROR_CODES as readonly string[]).includes(code) ? (code as AppFailCode) : "failed");
const no = (code: AppFailCode, retryAfter?: number): Refusal =>
  retryAfter === undefined ? { ok: false, code: fixed(code) } : { ok: false, code: fixed(code), retryAfter };

/** What a handler is given: the app, its record id (the key its saved items, files and spend are kept under), its manifest and the call's signal. */
interface Ctx {
  readonly app: string;
  readonly record: string;
  readonly installed: InstalledApp;
  readonly signal: AbortSignal;
  readonly call: string;
  readonly stands: () => boolean;
  readonly caller: AppCaller;
}

type Handler = (ctx: Ctx, args: Record<string, unknown>) => Promise<unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** The words of a refusal a handler threw, as the one code the app is told. */
function replyOf(error: unknown): Refusal {
  if (error instanceof SyloError) {
    return no(codeOf(error.code), error.retryAfter);
  }
  if (error instanceof TableRefusal) {
    return no(error.code);
  }
  if (error instanceof NetRefusal) {
    return no(error.code === "denied" ? "not_allowed" : error.code);
  }
  if (error instanceof AppFailed) {
    return no("invalid");
  }
  if (error instanceof CommandError) {
    return no(codeOf(error.error.code));
  }
  if (error instanceof Refused) {
    return no(error.code, error.retryAfter);
  }
  return no("failed");
}

/** What a screen is told when its function did not run or did not finish: fixed words, never the code's own. A limit is named; a screen gets its wire code (`SERVER_CODES`). */
const RUN_CODES: Readonly<Record<RunCode, AppFailCode>> = Object.freeze({
  not_now: "unavailable",
  not_available: "not_available",
  not_found: "not_found",
  busy: "rate_limited",
  threw: "failed",
  timeout: "run_time",
  too_large: "run_answer",
  unavailable: "unavailable",
});

const ERROR_CODES: Readonly<Record<string, AppErrorCode>> = Object.freeze({
  too_large: "too_large",
  drive_full: "limit_reached",
  rate_limited: "rate_limited",
  unavailable: "unavailable",
  not_found: "not_found",
  not_allowed: "not_allowed",
  invalid: "invalid",
  // What `Hosts` throws when no Mac is chosen, online or unique; `unreachable` arrives as `unavailable`.
  not_connected: "no_host",
  several_macs: "no_host",
  limit_reached: "limit_reached",
  out_of_sparks: "out_of_sparks",
  model_unavailable: "model_unavailable",
  provider_unavailable: "provider_unavailable",
  content_refused: "content_refused",
});
const codeOf = (code: string): AppErrorCode => ERROR_CODES[code] ?? "failed";

/** What a Mac's answer that did not serve the call means to the app: a permission refusal is final, a failed run is `failed`, anything else `unavailable`. */
function refusalOf(answer: HostAnswer): Refused {
  if (answer.outcome === "done") {
    return new Refused("unavailable");
  }
  if (answer.code === "not_allowed" || answer.code === "needs_permission") {
    return new Refused("not_allowed");
  }
  return new Refused(answer.outcome === "failed" ? "failed" : "unavailable");
}

/** The joined bytes read as the program's envelope, or undefined when they are not the JSON of a status, a type and a body. */
function envelopeOf(bytes: Uint8Array): { status: number; type: string; body: unknown } | undefined {
  try {
    // biome-ignore lint/style/useNamingConvention: `ignoreBOM` is the platform option's name, which the types require.
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)) as { status?: unknown; type?: unknown; body?: unknown };
    return typeof value.status === "number" && typeof value.type === "string" && "body" in value
      ? { status: value.status, type: value.type, body: value.body }
      : undefined;
  } catch {
    return undefined;
  }
}

/** A parsed body with each string value masked the way the host masks what it prints (numbers and keys stay, so the JSON keeps its shape). */
function maskStrings(value: unknown): unknown {
  if (typeof value === "string") {
    return maskAppText(value);
  }
  if (Array.isArray(value)) {
    return value.map(maskStrings);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, maskStrings(each)]));
  }
  return value;
}

/** A refusal of the desk's own, carrying the code the app is told. */
class Refused extends Error {
  readonly code: AppFailCode;
  readonly retryAfter: number | undefined;
  constructor(code: AppFailCode, retryAfter?: number) {
    super(`refused: ${code}`);
    this.name = "Refused";
    this.code = code;
    // Whole seconds within a day, as the wire's `retryAfter` takes them.
    this.retryAfter = retryAfter === undefined || !Number.isFinite(retryAfter) ? undefined : Math.min(86_400, Math.max(1, Math.ceil(retryAfter)));
  }
}

class Window {
  readonly times: number[] = [];
  inFlight = 0;
}

export class AppCalls {
  readonly #host: AppCallsHost;
  readonly #views = new Map<string, Window>();
  readonly #aiMinute = new AiMinute();
  readonly #net = new AiMinute(NET_CALLS_A_MINUTE);
  readonly #netDay = new Map<string, { day: number; count: number }>();
  readonly #extra: Readonly<Record<string, Handler>>;
  readonly #activity = new Map<string, AppActivity[]>();

  constructor(host: AppCallsHost) {
    this.#host = host;
    const media =
      host.media === undefined
        ? {}
        : mediaHandlers({ media: host.media, limits: host.limits, now: host.now, random: host.random }, (who, work) =>
            this.#withFiles(who, (files) => work({ put: async (bytes, name) => files.put(bytes, { name }), read: (id) => files.read(id) })),
          );
    const memory = memoryHandlers({ memory: host.memory, limits: host.limits, now: host.now });
    const bound =
      (run: (who: { record: string; title: string; signal: AbortSignal; stands: () => boolean }, args: Record<string, unknown>) => Promise<unknown>): Handler =>
      (ctx, args) =>
        run({ record: ctx.record, title: ctx.installed.title, signal: ctx.signal, stands: ctx.stands }, args);
    const more = moreHandlers({
      tasks: host.more?.tasks,
      chat: host.more?.chat,
      journal: host.more?.journal,
      mepedia: host.more?.mepedia,
      drive: host.more?.drive,
      limits: host.limits,
      now: host.now,
      folders: (app, capability) => host.grants.foldersOf(app, capability),
    });
    const forApp = Object.entries(more).map(([method, run]): [string, Handler] => [
      method,
      (ctx, args) => run({ app: ctx.app, record: ctx.record, title: ctx.installed.title, signal: ctx.signal }, args),
    ]);
    const kept = [...Object.entries(media), ...Object.entries(memory)].map(([method, run]): [string, Handler] => [method, bound(run)]);
    this.#extra = Object.fromEntries([...kept, ...forApp]);
  }

  /**
   * The last problem an app's screen reported: its kind, how many times, the day, and the start of its message (masked, never logged). Undefined once the bundle `hash`
   * differs from the one it was reported on, so a replaced app starts clean.
   */
  viewReport(app: string, hash?: string): { readonly kind: string; readonly count: number; readonly day: string; readonly message: string } | undefined {
    const kept = this.#reports.get(app);
    return kept === undefined || (hash !== undefined && kept.hash !== hash) ? undefined : kept;
  }

  readonly #reports = new Map<string, { kind: string; count: number; day: string; message: string; hash: string | undefined }>();

  #report(ctx: Ctx, args: Record<string, unknown>): null {
    const kind = (VIEW_KINDS as readonly unknown[]).includes(args.kind) ? (args.kind as string) : "exception";
    const before = this.#reports.get(ctx.app);
    const hash = ctx.installed.hash;
    const same = before !== undefined && before.hash === hash;
    // The words are the app's own and reach only the owner's `sylo bundle show`: cut, masked as the host masks a result, and dropped whole if they hold one of the app's keys.
    const said = typeof args.message === "string" ? args.message.replace(/\s+/gu, " ").trim().slice(0, VIEW_MESSAGE_CHARS) : "";
    const message = this.#host.secrets?.values(ctx.app).some((value) => value !== "" && said.includes(value)) === true ? "" : maskAppText(said);
    this.#reports.set(ctx.app, { kind, count: (same ? before.count : 0) + 1, day: this.#day(this.#host.now()), message, hash });
    this.#host.log("podapp.view", { app: ctx.app.slice(0, 40), outcome: kind === "stalled" ? "stalled" : "error", kind });
    return null;
  }

  /** The person's day as YYYY-MM-DD in their zone (UTC when none is held), the one day an app, Sylo's writes and the view share. */
  #day(at: number): string {
    return dayInZone(at, this.#host.zone?.());
  }

  /** What `app` did lately, newest last: for its detail page, which the person reads before they revoke anything. */
  activity(app: string): readonly AppActivity[] {
    return this.#activity.get(app) ?? [];
  }

  /** A row the pod itself puts on an app's list (an update from the Hub): the method's name and that it went through. */
  note(app: string, method: string): void {
    this.#noted(app, method);
  }

  #noted(app: string, method: string, code?: AppFailCode): void {
    const kept = this.#activity.get(app) ?? [];
    kept.push({ at: this.#host.now(), method, ok: code === undefined, ...(code === undefined ? {} : { code }) });
    if (kept.length > MOST_ACTIVITY) {
      kept.shift();
    }
    this.#activity.delete(app);
    this.#activity.set(app, kept);
    if (this.#activity.size > MOST_ACTIVE_APPS) {
      this.#activity.delete(this.#activity.keys().next().value as string);
    }
  }

  /**
   * A call from a connected device's view (invariant 2): the only way a call of a connection becomes one. `view` names the connection and the app's screen, so one screen's flood
   * does not spend another's rate.
   */
  async receive(view: string, request: AppCallRequest, signal: AbortSignal): Promise<DeviceReply> {
    const reply = await this.dispatch({ kind: "client", view }, request, signal);
    return reply.ok || !isServerCode(reply.code) ? (reply as DeviceReply) : { ...reply, code: SERVER_CODES[reply.code] };
  }

  /** The checks in their order, then the call. Never throws: a refusal and a failure are replies. */
  async dispatch(caller: AppCaller, request: AppCallRequest, signal: AbortSignal): Promise<AppReply> {
    const reply = await this.#dispatch(caller, request, signal);
    if (caller.kind === "server" && caller.selfTest !== undefined) {
      caller.selfTest.called?.push(request.method.slice(0, 40));
      if (!reply.ok) {
        caller.selfTest.refused.push({ method: request.method.slice(0, 40), code: this.#denied.has(reply) ? "denied" : reply.code });
      }
    }
    return reply;
  }

  // Replies that were a net `denied` before they became `not_allowed`, for the self-test's record only.
  readonly #denied = new WeakSet<AppReply>();

  #noteDenied(error: unknown, reply: AppReply): void {
    if (error instanceof NetRefusal && error.code === "denied") {
      this.#denied.add(reply);
    }
  }

  /** A refusal before any check of the call itself: logged like the later ones, so a call that never got as far as its handler still leaves a line. */
  #refused(request: AppCallRequest, code: Parameters<typeof no>[0], retryAfter?: number): AppReply {
    this.#host.log("podapp.call", { method: request.method.slice(0, 40), outcome: "error", code });
    return retryAfter === undefined ? no(code) : no(code, retryAfter);
  }

  async #dispatch(caller: AppCaller, request: AppCallRequest, signal: AbortSignal): Promise<AppReply> {
    const host = this.#host;
    if (!host.offered()) {
      return this.#refused(request, "not_available");
    }
    const installed = host.installed(request.app);
    if (installed === undefined) {
      return this.#refused(request, "not_available");
    }
    const key = caller.kind === "client" ? `c:${caller.view}` : `${caller.kind === "work" ? "w" : "s"}:${caller.run}`;
    const window = this.#views.get(key) ?? new Window();
    this.#views.set(key, window);
    const now = host.now();
    while ((window.times[0] ?? now) <= now - SECOND_MS) {
      window.times.shift();
    }
    if (window.times.length >= VIEW_CALLS_A_SECOND) {
      return this.#refused(request, "rate_limited", 1);
    }
    if (window.inFlight >= VIEW_CALLS_IN_FLIGHT) {
      return this.#refused(request, "too_many_calls");
    }
    window.times.push(now);
    window.inFlight += 1;
    try {
      return await this.#checked(caller, request, installed, signal);
    } catch (error) {
      const reply = replyOf(error);
      host.log("podapp.call", { method: request.method.slice(0, 40), outcome: "error", code: reply.code });
      this.#noteDenied(error, reply);
      return reply;
    } finally {
      window.inFlight -= 1;
      if (window.inFlight === 0 && window.times.length === 0) {
        this.#views.delete(key);
      }
    }
  }

  async #checked(caller: AppCaller, request: AppCallRequest, installed: InstalledApp, signal: AbortSignal): Promise<AppReply> {
    const host = this.#host;
    const entry = apiMethod(request.method);
    // A function calling an action would call itself: `app.call` is a screen's alone.
    if (entry === undefined || entry.need === "ui" || (caller.kind === "server" && (request.method === "app.call" || request.method === "apps.call"))) {
      return no("unknown_method");
    }
    const named = installed.manifest.app.capabilities.map((capability) => capability.api);
    const selfTest = caller.kind === "server" ? caller.selfTest : undefined;
    if (selfTest !== undefined && !selfTestMay(request.method, request.args)) {
      host.log("podapp.call", { method: request.method, outcome: "self_test_refused" });
      return no("not_allowed");
    }
    const granted =
      selfTest === undefined
        ? host.grants.granted(request.app, { version: installed.version, capabilities: named, origins: netOrigins(installed.manifest.app) })
        : selfTest.allow.filter((capability) => (named as readonly string[]).includes(capability));
    if (!methodAllowed(request.method, granted)) {
      host.log("podapp.call", { method: request.method, outcome: "not_granted" });
      return no("not_granted");
    }
    const args = request.args ?? {};
    if (!isRecord(args) || new TextEncoder().encode(JSON.stringify(args)).length > MAX_APP_CALL_BYTES) {
      return no("invalid");
    }
    const handler = this.#handlers[request.method] ?? this.#extra[request.method];
    if (handler === undefined) {
      return no("unavailable");
    }
    const started = host.now();
    const ctx: Ctx = {
      app: request.app,
      record: `a-${request.app}`,
      installed,
      signal: AbortSignal.any([signal, AbortSignal.timeout(CALL_MS)]),
      call: request.call,
      caller,
      stands: () => host.offered() && host.installed(request.app)?.version === installed.version,
    };
    let result: unknown;
    try {
      result = await handler(ctx, args);
    } catch (error) {
      const reply = replyOf(error);
      this.#noted(request.app, request.method, reply.code);
      throw error;
    }
    this.#noted(request.app, request.method);
    host.log("podapp.call", { method: request.method, outcome: "ok", ms: host.now() - started });
    return ok(result);
  }

  // The saved items of one call: a fresh `KvCall` that is committed once when the call has answered, abandoned when it threw.
  async #withKv<T>(ctx: Ctx, work: (kv: ReturnType<AppKvDesk["forCall"]>) => Promise<T>): Promise<T> {
    const desk = this.#host.kv;
    if (desk === undefined) {
      throw new SyloError("unavailable");
    }
    const kv = desk.forCall(ctx.record, ctx.stands);
    let result: T;
    try {
      result = await work(kv);
    } catch (error) {
      kv.abandon();
      throw error;
    }
    const outcome = await kv.commit();
    if (outcome === "gone" || outcome === "failed") {
      throw new SyloError(outcome === "gone" ? "unavailable" : "too_large");
    }
    return result;
  }

  #table<T>(ctx: Ctx, run: (host: TableHost) => Promise<T>): Promise<T> {
    return this.#withKv(ctx, (kv) => run({ tables: ctx.installed.manifest.app.tables, kv, now: this.#host.now, random: this.#host.random }));
  }

  readonly #handlers: Readonly<Record<string, Handler>> = {
    "db.list": (ctx, args) => this.#table(ctx, (host) => TABLE_OPS.list(host, args)),
    "db.get": (ctx, args) => this.#table(ctx, (host) => TABLE_OPS.get(host, args)),
    "db.add": (ctx, args) => this.#table(ctx, (host) => TABLE_OPS.add(host, args)),
    "db.update": (ctx, args) => this.#table(ctx, (host) => TABLE_OPS.update(host, args)),
    "db.remove": (ctx, args) => this.#table(ctx, (host) => TABLE_OPS.remove(host, args)),
    "db.query": (ctx, args) => this.#table(ctx, (host) => TABLE_OPS.query(host, args)),
    "app.call": (ctx, args) => this.#action(ctx, args),
    context: async () => {
      const zone = this.#host.zone?.() ?? "UTC";
      const now = this.#host.now();
      return { timeZone: zone, today: this.#day(now), now };
    },
    "view.report": async (ctx, args) => this.#report(ctx, args),
    "apps.call": (ctx, args) => this.#appsCall(ctx, args),
    "kv.get": (ctx, args) => this.#withKv(ctx, async (kv) => (await kv.get(args.key)) ?? null),
    "kv.set": (ctx, args) => this.#withKv(ctx, async (kv) => void (await kv.set(args.key, args.value ?? null))),
    "kv.delete": (ctx, args) => this.#withKv(ctx, async (kv) => void (await kv.delete(args.key))),
    "kv.list": (ctx, args) => this.#withKv(ctx, async (kv) => ({ keys: await kv.list(args.prefix) })),
    "ai.ask": (ctx, args) => this.#ask(ctx, args),
    "ai.chat": (ctx, args) => this.#chat(ctx, args),
    "files.put": (ctx, args) => this.#filePut(ctx, args),
    "files.read": (ctx, args) => this.#fileRead(ctx, args),
    "files.list": (ctx) => this.#withFiles(ctx, async (files) => ({ files: await files.list() })),
    "files.remove": (ctx, args) => this.#withFiles(ctx, async (files) => void (await files.remove(args.id))),
    notify: (ctx, args) => this.#notify(ctx, args),
    "net.fetch": (ctx, args) => this.#netFetch(ctx, args),
    "secrets.status": async (ctx) => ({ items: this.#host.secrets?.status(ctx.app, ctx.installed.manifest.app.secrets ?? []) ?? [] }),
    "host.list": async () => ({
      hosts: (this.#host.hosts?.rows() ?? []).map((row) => ({
        id: row.id,
        ...(row.name === undefined ? {} : { name: row.name }),
        state: row.state,
        ops: row.ops,
      })),
    }),
    "host.files.list": (ctx, args) => this.#hostOp(ctx, args, "files_list", { ...(typeof args.path === "string" ? { folder: args.path } : {}), limit: 200 }),
    "host.files.find": (ctx, args) =>
      this.#hostOp(ctx, args, "files_find", { query: String(args.name ?? ""), ...(typeof args.path === "string" ? { folder: args.path } : {}) }),
    "host.files.read": (ctx, args) => this.#hostOp(ctx, args, "files_read", { path: String(args.path ?? "") }),
    "host.fetch": (ctx, args) => this.#hostFetch(ctx, args),
    "host.exec": (ctx, args) => this.#hostExec(ctx, args),
  };

  // ---- app.call: the generated actions of the declared tables (a custom action is a server function of a later slice) ----
  async #action(ctx: Ctx, args: Record<string, unknown>): Promise<unknown> {
    const action = args.action;
    const inner = isRecord(args.args) ? args.args : {};
    const server = ctx.installed.manifest.app.server;
    if (typeof action === "string" && server?.functions.includes(action) && Object.hasOwn(ctx.installed.manifest.app.actions, action)) {
      return this.#serverRun(ctx, action, args.args);
    }
    if (typeof action !== "string" || Object.keys(ctx.installed.manifest.app.tables).length === 0) {
      throw new Refused("not_found");
    }
    switch (action) {
      case "list":
        return this.#table(ctx, (host) => TABLE_OPS.list(host, { table: inner.table, query: { limit: inner.limit, after: inner.after } }));
      case "get":
      case "add":
      case "update":
      case "remove":
      case "search":
        return this.#table(ctx, (host) => TABLE_OPS[action](host, inner));
      default:
        // A declared custom action runs as a server function of the app (a later slice); until then it is not there to run.
        throw new Refused(action in ctx.installed.manifest.app.actions ? "unavailable" : "not_found");
    }
  }

  // ---- apps.call: a declared action of another installed app, which the person has allowed, run as that app's own ----
  async #appsCall(ctx: Ctx, args: Record<string, unknown>): Promise<unknown> {
    const host = this.#host;
    const { app: target, action } = args;
    if (typeof target !== "string" || typeof action !== "string" || target === ctx.app) {
      throw new Refused("invalid");
    }
    const other = host.installed(target);
    if (other === undefined) {
      throw new Refused("not_found");
    }
    // The target must be one the person allowed: an app that names capabilities and holds none of them was never shown to them, so nothing reaches it through another app.
    const named = other.manifest.app.capabilities.map((capability) => capability.api);
    if (named.length > 0 && host.grants.granted(target, { version: other.version, capabilities: named }).length === 0) {
      throw new Refused("not_granted");
    }
    const declared =
      Object.hasOwn(other.manifest.app.actions, action) ||
      (Object.keys(other.manifest.app.tables).length > 0 && (AUTO_ACTIONS as readonly string[]).includes(action));
    if (!declared) {
      throw new Refused("not_found");
    }
    host.log("podapp.appscall", { action: action.slice(0, 40), outcome: "start" });
    const inner: Ctx = {
      ...ctx,
      app: target,
      record: `a-${target}`,
      installed: other,
      stands: () => host.offered() && host.installed(target)?.version === other.version && host.installed(ctx.app)?.version === ctx.installed.version,
    };
    return this.#action(inner, { action, args: args.args });
  }

  // ---- a function of the app's server code, run for a screen's `app.call` of a declared action of that name ----
  async #serverRun(ctx: Ctx, fn: string, args: unknown): Promise<unknown> {
    const runs = this.#host.runs;
    if (runs === undefined) {
      throw new Refused("unavailable");
    }
    const selfTest = ctx.caller.kind === "work" ? ctx.caller.selfTest : undefined;
    const reply = await runs.start({ app: ctx.app, fn, args, who: { kind: "view" }, signal: ctx.signal, ...(selfTest === undefined ? {} : { selfTest }) });
    if (reply.ok) {
      return reply.result;
    }
    // A run its code did not finish because a call was refused says that refusal, so a fetch over its limit is not told as a bare failure.
    const cause = reply.cause === undefined ? undefined : fixed(reply.cause);
    throw new Refused(cause !== undefined && cause !== "failed" ? cause : RUN_CODES[reply.code], reply.code === "busy" ? 5 : undefined);
  }

  // ---- ai ----
  async #ai(ctx: Ctx, call: AppAiCall): Promise<unknown> {
    const host = this.#host;
    const now = host.now();
    const daily = host.dailyAiCalls ?? AI_CALLS_A_DAY;
    if (!host.limits.takeAi(ctx.record, daily)) {
      throw new SyloError("rate_limited", secondsToDayEnd(now));
    }
    const wait = this.#aiMinute.take(ctx.record, now);
    if (wait !== undefined) {
      host.limits.giveAi(ctx.record);
      throw new SyloError("rate_limited", wait);
    }
    const request = requestOf(call);
    // A key never reaches a provider: words that hold one of the app's keys are refused before anything is sent, and the minute and day are given back.
    if (holdsSecret(request, host.secrets?.values(ctx.app) ?? [])) {
      host.limits.giveAi(ctx.record);
      this.#aiMinute.give(ctx.record, now);
      throw new Refused("not_allowed");
    }
    let result: AppAiResult;
    try {
      result = await host.ask(ctx.record, request, ctx.signal);
    } catch {
      result = { ok: false, code: "provider_unavailable", counts: false, sent: true };
    }
    if (!result.ok) {
      if (!result.sent) {
        host.limits.giveAi(ctx.record);
        this.#aiMinute.give(ctx.record, now);
      }
      throw new SyloError(result.code, result.retryAfter);
    }
    if (call.schema === undefined) {
      return { text: result.text.slice(0, MAX_AI_ANSWER) };
    }
    const read = readAnswer(result.text, call.schema);
    if (!read.ok) {
      throw new SyloError("invalid");
    }
    return { value: read.value };
  }

  #ask(ctx: Ctx, args: Record<string, unknown>): Promise<unknown> {
    const { prompt, schema } = args;
    if (typeof prompt !== "string" || prompt.trim() === "" || prompt.length > MAX_AI_INPUT) {
      throw new Refused("invalid");
    }
    const read = schema === undefined ? undefined : readAppSchema(schema);
    if (read !== undefined && !read.ok) {
      throw new Refused("invalid");
    }
    return this.#ai(ctx, { instruction: "", turns: [{ role: "user", content: prompt }], ...(read?.ok ? { schema: read.schema } : {}) });
  }

  #chat(ctx: Ctx, args: Record<string, unknown>): Promise<unknown> {
    const messages = args.messages;
    if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_AI_MESSAGES) {
      throw new Refused("invalid");
    }
    const turns: { role: "user" | "assistant"; content: string }[] = [];
    let total = 0;
    for (const each of messages as unknown[]) {
      const turn = each as { role?: unknown; content?: unknown };
      if ((turn.role !== "user" && turn.role !== "assistant") || typeof turn.content !== "string") {
        throw new Refused("invalid");
      }
      total += turn.content.length;
      turns.push({ role: turn.role, content: turn.content });
    }
    if (total > MAX_AI_INPUT || turns.at(-1)?.role !== "user") {
      throw new Refused("invalid");
    }
    return this.#ai(ctx, { instruction: "", turns });
  }

  // ---- files ----
  async #withFiles<T>(ctx: Pick<Ctx, "record" | "stands">, work: (files: ReturnType<AppFilesDesk["forCall"]>) => Promise<T>): Promise<T> {
    const desk = this.#host.files;
    if (desk === undefined) {
      throw new SyloError("unavailable");
    }
    const files = desk.forCall(ctx.record, ctx.stands, new Map());
    let result: T;
    try {
      result = await work(files);
    } catch (error) {
      await files.abandon();
      throw error;
    }
    await files.commit();
    return result;
  }

  #filePut(ctx: Ctx, args: Record<string, unknown>): Promise<unknown> {
    const bytes = typeof args.data === "string" ? decodeBase64url(args.data) : undefined;
    if (bytes === undefined || typeof args.name !== "string" || (args.type !== undefined && typeof args.type !== "string")) {
      throw new Refused("invalid");
    }
    return this.#withFiles(ctx, async (files) => ({
      id: await files.put(bytes, { name: args.name, ...(args.type === undefined ? {} : { type: args.type }) }),
    }));
  }

  #fileRead(ctx: Ctx, args: Record<string, unknown>): Promise<unknown> {
    return this.#withFiles(ctx, async (files) => {
      const { bytes, ...info } = await files.read(args.id);
      if (bytes.length > MAX_FILE_BYTES_IN_FRAME) {
        throw new SyloError("too_large");
      }
      return { ...info, data: encodeBase64url(bytes) };
    });
  }

  // ---- notify ----
  async #notify(ctx: Ctx, args: Record<string, unknown>): Promise<unknown> {
    const notify = this.#host.notify;
    if (notify === undefined) {
      throw new SyloError("unavailable");
    }
    if (typeof args.title !== "string" || (args.body !== undefined && typeof args.body !== "string")) {
      throw new Refused("invalid");
    }
    const sent = await notify({ app: ctx.record, from: ctx.installed.title, title: args.title, body: args.body as string | undefined, open: ctx.stands });
    if (sent.ok) {
      return { sent: true };
    }
    throw sent.code === "rate_limited"
      ? new SyloError("rate_limited", sent.retryAfter)
      : new Refused(sent.code === "unavailable" ? "unavailable" : codeOf(sent.code));
  }

  // ---- net ----
  async #netFetch(ctx: Ctx, args: Record<string, unknown>): Promise<unknown> {
    const origins = ctx.installed.manifest.app.capabilities.find((capability) => capability.api === "net")?.origins ?? [];
    const now = this.#host.now();
    const day = Math.floor(now / DAY_MS);
    const kept = this.#netDay.get(ctx.record);
    const today = kept?.day === day ? kept.count : 0;
    if (today >= NET_CALLS_A_DAY) {
      throw new Refused("fetch_day", secondsToDayEnd(now));
    }
    const wait = this.#net.take(ctx.record, now);
    if (wait !== undefined) {
      throw new Refused("fetch_minute", wait);
    }
    this.#netDay.set(ctx.record, { day, count: today + 1 });
    const secrets = this.#host.secrets;
    const declared = ctx.installed.manifest.app.secrets ?? [];
    // A key goes into a request only for a server function or a screen that the person's allowed `net` for, and only to the origins the key lists (invariant 18).
    const ring = {
      declared,
      value: (name: string) => secrets?.value(ctx.app, name),
      write: (name: string, value: string) => secrets?.set(ctx.app, name, value) === true,
    };
    return netSend(this.#host.fetch, origins, ring, args, ctx.signal);
  }

  // ---- host.* : the person's own computer, as the person, within what that computer allows ----
  /** The computers a call may go to, in the order tried: the one named (by id or by name), else every online one that lists the op, the preferred first. */
  #targets(args: Record<string, unknown>, op: string, failover: boolean): string[] {
    const hosts = this.#host.hosts;
    if (hosts === undefined) {
      throw new Refused("no_host");
    }
    const rows = hosts.rows().filter((row) => row.state !== "offline" && row.ops.includes(op));
    if (args.host !== undefined) {
      const named = typeof args.host === "string" ? args.host : undefined;
      const lower = named?.toLowerCase();
      const row = rows.find((each) => each.id === named) ?? rows.find((each) => each.name !== undefined && each.name.toLowerCase() === lower);
      if (row === undefined) {
        throw new Refused("no_host");
      }
      return [row.id];
    }
    const first = rows.find((row) => row.id === hosts.preferred()) ?? rows[0];
    if (first === undefined) {
      throw new Refused("no_host");
    }
    // Only a read may move to another Mac: a program that runs code could otherwise run twice.
    return [first.id, ...rows.filter((row) => row.id !== first.id).map((row) => row.id)].slice(0, failover ? MAX_HOST_TRIES : 1);
  }

  /** Asks each candidate in turn and keeps the first answer `usable` accepts; a permission refusal is final, and when none is usable the last refusal stands (`unavailable` when every answer was unusable). */
  async #hostCall(
    ctx: Ctx,
    args: Record<string, unknown>,
    op: string,
    hostArgs: Readonly<Record<string, HostArg>>,
    failover: boolean,
    usable: (text: string) => boolean = () => true,
  ): Promise<string> {
    return (await this.#hostCallFrom(ctx, args, op, hostArgs, failover, usable)).text;
  }

  /** `#hostCall`, with the computer that answered. */
  async #hostCallFrom(
    ctx: Ctx,
    args: Record<string, unknown>,
    op: string,
    hostArgs: Readonly<Record<string, HostArg>>,
    failover: boolean,
    usable: (text: string) => boolean = () => true,
  ): Promise<{ text: string; hostId: string }> {
    const hosts = this.#host.hosts as AppHosts;
    let failure: unknown = new Refused("unavailable");
    let attempt = 0;
    for (const hostId of this.#targets(args, op, failover)) {
      if (ctx.signal.aborted) {
        break;
      }
      attempt += 1;
      try {
        const answer = await hosts.call(hostId, op, hostArgs, ctx.signal, `app-${ctx.record}-${ctx.call}-${attempt}`);
        if (answer.outcome === "done" && usable(answer.text)) {
          return { text: answer.text, hostId };
        }
        failure = refusalOf(answer);
      } catch (error) {
        failure = error;
      }
      if (failure instanceof Refused && failure.code === "not_allowed") {
        throw failure;
      }
    }
    throw failure;
  }

  async #hostOp(ctx: Ctx, args: Record<string, unknown>, op: string, hostArgs: Readonly<Record<string, HostArg>>): Promise<unknown> {
    return { text: await this.#hostCall(ctx, args, op, hostArgs, true) };
  }

  async #hostFetch(ctx: Ctx, args: Record<string, unknown>): Promise<unknown> {
    const url = checkedUrl(args.url);
    const picks = checkedPicks(args.pick);
    if (url === undefined || picks === undefined) {
      throw new Refused("invalid");
    }
    // Status 0 is the program's own report that it could not connect: that Mac cannot see the address, so the next one is asked.
    const first = await this.#hostCallFrom(
      ctx,
      args,
      "code_exec",
      { language: "python", code: hostFetchProgram(url, picks), seconds: FETCH_SECONDS, changes: true },
      true,
      (printed) => (readHostFetch(printed)?.status ?? 1) !== 0,
    );
    const read = readHostFetch(first.text);
    if (read === undefined) {
      throw new Refused("failed");
    }
    // A body is never handed over cut: one over the cap, or that the program says it had to cut, is named.
    if (read.tooLarge === true || read.truncated === true) {
      throw new Refused("too_large");
    }
    if (read.kept === undefined) {
      return read;
    }
    return this.#hostFetchKept(ctx, first.hostId, read.kept);
  }

  /** An answer that did not fit one `code_exec` output: read back from the file on the same computer in slices, joined, checked against the size and hash, and its strings masked as the host masks a result. */
  async #hostFetchKept(ctx: Ctx, hostId: string, kept: NonNullable<HostFetchResult["kept"]>): Promise<unknown> {
    const hosts = this.#host.hosts as AppHosts;
    const ask = async (code: string, key: string, signal: AbortSignal = ctx.signal): Promise<string> => {
      const answer = await hosts.call(
        hostId,
        "code_exec",
        { language: "python", code, seconds: FETCH_SECONDS, changes: true },
        signal,
        `app-${ctx.record}-${ctx.call}-${key}`,
      );
      if (answer.outcome !== "done") {
        throw refusalOf(answer);
      }
      return answer.text;
    };
    try {
      const slices: Uint8Array[] = [];
      for (let index = 0; index < sliceCount(kept.size); index += 1) {
        if (ctx.signal.aborted) {
          throw new Refused("unavailable");
        }
        const slice = readSlice(await ask(hostFetchSliceProgram(kept.token, index), `s${index}`), index, kept.size);
        if (slice === undefined) {
          throw new Refused("failed");
        }
        slices.push(slice);
      }
      const joined = await joinSlices(slices, kept.size, kept.sha256);
      if (joined === undefined) {
        throw new Refused("failed");
      }
      const envelope = envelopeOf(joined);
      if (envelope === undefined) {
        throw new Refused("failed");
      }
      return { status: envelope.status, type: envelope.type, body: maskStrings(envelope.body) };
    } finally {
      // Best effort, on a signal of its own so a cancelled call still deletes the file; the program also sweeps what is ten minutes old the next time it runs.
      await ask(hostFetchCleanProgram(kept.token), "x", AbortSignal.timeout(10_000)).catch(() => undefined);
    }
  }

  async #hostExec(ctx: Ctx, args: Record<string, unknown>): Promise<unknown> {
    const { language, code, seconds, changes } = args;
    if ((language !== "shell" && language !== "python") || typeof code !== "string" || code.length === 0 || code.length > 12_000) {
      throw new Refused("invalid");
    }
    if (seconds !== undefined && (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1 || seconds > 120)) {
      throw new Refused("invalid");
    }
    // Without `changes` the Mac runs the program under its own sandbox, which refuses every write and the network: the app asks for them by name.
    return {
      text: await this.#hostCall(
        ctx,
        args,
        "code_exec",
        { language, code, seconds: seconds ?? 30, ...(changes === true ? { changes: true as const } : {}) },
        false,
      ),
    };
  }
}
