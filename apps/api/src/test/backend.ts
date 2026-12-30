// The real backend for a test: its own empty database, migrated, served on a free local port, with test keys, a clock the test moves, and an
// email transport that keeps what it would send. Requests go over HTTP as written, raw headers and targets included.
import { generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import { request as httpRequest, type Server } from "node:http";
import { devSignInInput, emailStartedSchema, signedInSchema } from "@sylo/protocol/api/auth";
import { DEFAULT_APNS_APP } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { KeySet } from "@sylo/protocol/keyrelease/binding";
import pg from "pg";
import { endUnlistedAtStart } from "../auth/allowlist.ts";
import type { EmailMessage, EmailSender, SendResult } from "../auth/email.ts";
import type { PhoneVerifier } from "../auth/firebase.ts";
import type { OpenSendLimits } from "../auth/open-send-limits.ts";
import { codeDelivery } from "../auth/printed-codes.ts";
import { createBackend } from "../backend.ts";
import { type BlobStore, memoryStore } from "../blob-store.ts";
import { clientAddressHeaderOf, PROXY_ADDRESS_HEADER } from "../client-address.ts";
import type { Config, Deployment, Environment, ReviewLogin } from "../config.ts";
import { ed25519PrivateKey, isLenient, loadConfig } from "../config.ts";
import type { Core } from "../core.ts";
import { migrate, readMigrations } from "../db/migrate.ts";
import { clientConfig } from "../db/pool.ts";
import type { EdgeClose } from "../edge-close.ts";
import { EDITION_NAMES, type Edition, type EditionName } from "../edition.ts";
import { openEdition } from "../edition-open.ts";
import type { LogEvent, LogFields } from "../log.ts";
import type { PushSenders } from "../push/notifications.ts";
import { boundPort, listen } from "../server.ts";
import type { EdgeWipe, PurgePass } from "../v1/deletion.ts";
import { emailNotice } from "../v1/feedback.ts";
import type { PairingLimits } from "../v1/limits.ts";
import type { Outcome, RawRequest as PipelineRequest } from "../v1/pipeline.ts";
import { createTestDatabase, type TestDatabase } from "./database.ts";
import { FAKE_IDENTITY, FakeCore } from "./fake-core.ts";

export const START = Date.UTC(2026, 9, 8, 9, 0, 0);
/** A deletion's wait unless a test gives one: production's 7 days. */
const DEFAULT_WAIT_MS = 7 * 86_400_000;
// The line the sign-in email puts its code on: 6 digits, or a standalone server's letters in two groups of four.
const CODE_LINE = /\n([0-9]{6}|[A-Z]{4}-[A-Z]{4})\n/;
const MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url);

export interface KeyPair {
  readonly privateKey: KeyObject;
  readonly seed: Uint8Array;
  readonly publicKey: Uint8Array;
}

export function newKeyPair(): KeyPair {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  const seed = decodeBase64url(String(jwk.d)) ?? new Uint8Array();
  return { privateKey: ed25519PrivateKey(seed), seed, publicKey: decodeBase64url(String(jwk.x)) ?? new Uint8Array() };
}

export interface RawRequest {
  readonly method: string;
  readonly target: string;
  /** Header names and values in order, repeats kept: what the request line is followed by. */
  readonly headers?: readonly (readonly [string, string])[];
  readonly body?: Uint8Array | string;
  /** Send the body chunked, without a Content-Length. */
  readonly chunked?: boolean;
}

/** The origin the test backends answer as: what a dev sign-in signs for. */
export const TEST_ORIGIN = "https://api.example.com";
/** The team's address reports' notices go to, through the same transport as sign-in codes. */
export const FEEDBACK_TO = "team@example.com";

export interface RawAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: Uint8Array;
  /** The body as JSON, or undefined when it isn't. */
  readonly json: Record<string, unknown> | undefined;
}

export interface TestBackend {
  readonly url: string;
  /** The test's own connections, as the database's owner. */
  readonly pool: pg.Pool;
  /** The backend's connections, which hold its role `api_app`: what a test spies on. */
  readonly served: pg.Pool;
  readonly core: Core;
  readonly deployment: Deployment;
  /** The environment the backend checks under, which every signature and digest a test makes for it names. */
  readonly environment: Environment;
  readonly clock: { now: number };
  readonly emails: EmailMessage[];
  /** The lines a standalone backend with email off printed for sign-in codes, in order, each with its newline; none on any other deployment. */
  readonly printed: string[];
  /** How the email transport ends each send now, or that it never answers; a test may switch it. */
  readonly sending: { outcome: SendResult | "never" };
  readonly logged: { readonly event: LogEvent; readonly fields: LogFields }[];
  /** What the backend told a maintainer through the error tracker (`Alert`), in order. */
  readonly alerted: Error[];
  /** The key session tokens are signed with, named `session-1`. */
  readonly sessionKey: KeyPair;
  /** The edge's service key, named `edge-1`. */
  readonly serviceKey: KeyPair;
  /** The key-release Worker's service key, named `keyrelease-1`. */
  readonly keyreleaseKey: KeyPair;
  /** The review page's service key, named `review` (rule 180), which the backend holds unless the test turned review keys off. */
  readonly reviewKey: KeyPair;
  /** The Slack gateway's service key, named `slack` (rule 216), which the backend holds unless the test turned Slack keys off. */
  readonly slackKey: KeyPair;
  /** Dev users' sign-in keys, by name. */
  readonly devKeys: ReadonlyMap<string, KeyPair>;
  /** Where blobs' bytes went: memory unless a test gave a store, none when it turned blobs off. */
  readonly blobs: BlobStore | undefined;
  send(request: RawRequest): Promise<RawAnswer>;
  /** Runs a request held in memory through the same checks, for one HTTP can't carry. */
  check(request: PipelineRequest): Promise<Outcome>;
  /** One pass of the purge, as the minute's sweep runs it, at the test's clock. */
  purge(): Promise<PurgePass>;
  /** One pass of the queued notices' emails (rules 211 and 212), as the minute's sweep runs it, at the test's clock. */
  notices(): Promise<number>;
  /** One pass of the reminders (rule 213), as the hourly sweep runs it, at the test's clock. */
  nudges(): Promise<number>;
  /** One pass of the asking to close groups (rule 242), as the minute's sweep runs it, at the test's clock. */
  closes(): Promise<number>;
  /**
   * The backend's process started again on the same database, keys and clock, with nothing of its memory kept: its edition's counts among it. A
   * standalone one keeps its unlisted challenges' key, as its volume does, takes `allowedEmails` as its new list where given, and ends the sessions
   * that list doesn't hold before it listens, as a start does.
   */
  restart(options?: { readonly allowedEmails?: readonly string[] }): Promise<void>;
  close(): Promise<void>;
}

export interface BackendOptions {
  readonly deployment?: Deployment;
  /** The environment a standalone backend checks under: production unless given. Any other deployment checks under its own name. */
  readonly environment?: Environment;
  /** Who may sign in to a standalone backend: `STANDALONE_ALLOWED` unless given. Any other deployment has no list. */
  readonly allowedEmails?: readonly string[];
  readonly core?: Core;
  /** Whether email sign-in is on; it is unless this is false. */
  readonly email?: boolean;
  /** How the email transport ends every send: `sent` unless given. */
  readonly emailOutcome?: SendResult;
  readonly devNames?: readonly string[];
  /** Further public keys session tokens may name, beside the signing key. */
  readonly extraSessionKeys?: ReadonlyMap<string, Uint8Array>;
  /** Dev sign-in keys even where the deployment isn't lenient, which the config refuses: so the dev route's own check is tested alone. */
  readonly devKeysInProduction?: boolean;
  /** Where blobs' bytes go: memory unless given, and none for null, which leaves the blob routes unserved. */
  readonly blobs?: BlobStore | null;
  /** The web app's origins, as APP_ORIGINS gives them: none unless given. */
  readonly appOrigins?: readonly string[];
  /** The iOS apps a device may name for its APNs token, as APNS_TOPIC and APNS_TOPICS give them: the default app alone unless given. */
  readonly apnsApps?: readonly string[];
  /** Checks Firebase ID tokens; none unless given, which leaves phone verification unavailable. */
  readonly phone?: PhoneVerifier;
  /** The key-release Worker's public keys receipts are checked with; none unless given, which refuses every receipt. */
  readonly keyreleaseKeySet?: KeySet;
  /** The push services' senders; none unless given, so `post_notify` sends nothing. */
  readonly push?: PushSenders;
  /** How many reports a user may send a day: the spec's unless given, for a test that sends many. */
  readonly feedbackPerDay?: number;
  /** How long a deletion waits: 7 days unless given. */
  readonly deletionWaitMs?: number;
  /** How the edge is asked to wipe a purged account's objects; none unless given, which leaves the wipes waiting. */
  readonly wipe?: EdgeWipe;
  /** How the edge is asked to close a group (rule 242); none unless given, which leaves the closes waiting. */
  readonly close?: EdgeClose;
  /** The pairing routes' limits: the spec's unless given, for a test that sends many. */
  readonly pairingLimits?: PairingLimits;
  /** Whether the backend holds the review page's key (rule 180): it does unless this is false, which leaves the deployment no review page. */
  readonly reviewKeys?: boolean;
  /** Whether the backend holds the Slack gateway's key (rule 216): it does unless this is false, which leaves the deployment no Slack gateway. */
  readonly slackKeys?: boolean;
  /** The review page's queue, which a person report's notice links to (rule 116): none unless given. */
  readonly reviewPage?: string;
  /** The multiplayer terms version the deployment names (the people spec, rule 15): none unless given. */
  readonly multiplayerTerms?: string;
  /** The deployment's test pairs (rule 207): none unless given. A real config refuses any in production. */
  readonly peopleTestPairs?: readonly (readonly [Uint8Array, Uint8Array])[];
  /** How many `get_person` requests an account makes in an hour: the spec's 600 unless given. */
  readonly personReadsPerHour?: number;
  /** How many reads of its own record a web device makes in an hour: the spec's 1200 unless given. */
  readonly personWebReadsPerHour?: number;
  /** How many `put_line` requests an account makes in an hour: the spec's 60 unless given. */
  readonly lineAttemptsPerHour?: number;
  /** Sign-in codes at the edition's own limits, or `raised` to 1,000 a window or more: for a test that signs many in and tests none of those limits. */
  readonly codeSends?: "raised";
  /** The review sign-in: an address whose code is a fixed one (staging only, as the config has it). */
  readonly reviewLogin?: ReviewLogin | undefined;
  /**
   * `CLIENT_ADDRESS_HEADER` as the environment holds it (`variable` left out for unset), read as a start reads it. Not given, the backend reads the
   * requester's address from `x-real-ip`, as behind a front door that writes it: the header these tests send a source in.
   */
  readonly clientAddress?: { readonly variable?: string };
  /** The edition's parts a backend is made with: unless given, the edition `API_TEST_EDITION` names, at the limits above, which then go unused. */
  readonly edition?: TestEdition;
  /** The transport the edition's own calls go out on: the global `fetch` unless a test gives a fake that keeps them. */
  readonly editionFetch?: typeof fetch;
}

function testPairsOf(options: BackendOptions): readonly (readonly [Uint8Array, Uint8Array])[] {
  return options.peopleTestPairs ?? [];
}

function personLimitsOf(options: BackendOptions): {
  readonly personReadsPerHour?: number;
  readonly personWebReadsPerHour?: number;
  readonly lineAttemptsPerHour?: number;
} {
  return {
    ...(options.personReadsPerHour === undefined ? {} : { personReadsPerHour: options.personReadsPerHour }),
    ...(options.personWebReadsPerHour === undefined ? {} : { personWebReadsPerHour: options.personWebReadsPerHour }),
    ...(options.lineAttemptsPerHour === undefined ? {} : { lineAttemptsPerHour: options.lineAttemptsPerHour }),
  };
}

/** An edition's parts as a test backend takes them: it holds no settings of an edition's, so an edition that reads any has them bound in. */
export type TestEdition = Pick<Edition, "codeSends" | "pairing" | "noteActive" | "routes" | "endCustomer" | "endRenewal">;

// Each send limit at 1,000 a window, far past what a test sends.
const RAISED_OPEN_SENDS: OpenSendLimits = Object.freeze({
  sourceHour: 1_000,
  sourceDay: 1_000,
  addressHour: 1_000,
  addressDay: 1_000,
  overallHour: 1_000,
  overallDay: 1_000,
});

// The commercial folder's test module, loaded through a variable: tsc and Vite resolve only a literal in an import, so neither pulls it in,
// and a run without the folder fails only where API_TEST_EDITION names that edition, never quietly making another instead.
export const COMMERCIAL_TEST = "../commercial/test/backend.ts";

/** What this file takes from the commercial folder's test module. */
interface CommercialTestModule {
  readonly testEdition: EditionMaker;
}

/**
 * The edition a test backend is made with when the test gives none, from `API_TEST_EDITION`: the one it names, so the suite can run once with each,
 * and the open one where it is unset. Any other value, an empty one among them, refuses every backend rather than quietly picking an edition.
 */
export function testEditionNamed(value: string | undefined): EditionName {
  if (value === undefined) {
    return "open";
  }
  const edition = EDITION_NAMES.find((name) => name === value);
  if (edition === undefined) {
    throw new Error(`API_TEST_EDITION must be one of ${EDITION_NAMES.join(", ")}, or unset for open: it is "${value}"`);
  }
  return edition;
}

/** How the named edition is made from a backend's options. */
export type EditionMaker = (options: BackendOptions) => TestEdition;

/** How the edition named is made, the commercial folder's test module loaded by `load`: the import itself unless a test gives another. */
export async function testEditionMaker(
  name: EditionName,
  load: (specifier: string) => Promise<unknown> = (specifier) => import(specifier),
): Promise<EditionMaker> {
  if (name === "open") {
    return (options) => openEdition({ codeSends: options.codeSends === "raised" ? RAISED_OPEN_SENDS : undefined, pairing: options.pairingLimits });
  }
  let module: Partial<CommercialTestModule> | undefined;
  try {
    module = (await load(COMMERCIAL_TEST)) as Partial<CommercialTestModule> | undefined;
  } catch (error) {
    throw new Error(`the commercial edition, which API_TEST_EDITION names, did not load from ${COMMERCIAL_TEST}`, { cause: error });
  }
  const testEdition = module?.testEdition;
  if (typeof testEdition !== "function") {
    throw new Error(`${COMMERCIAL_TEST} has no testEdition to make the test backends' edition with`);
  }
  return testEdition;
}

// Made once per worker: a module, not a backend's state, which each backend's edition makes anew (its gates' counts among it).
let editionMaker: Promise<EditionMaker> | undefined;

/** The edition a test gives, or the one `API_TEST_EDITION` names at the limits the test gives. */
async function editionOf(options: BackendOptions): Promise<TestEdition> {
  if (options.edition !== undefined) {
    return options.edition;
  }
  // biome-ignore lint/style/noProcessEnv: the test run's own switch, read once per worker.
  editionMaker ??= Promise.resolve(process.env.API_TEST_EDITION).then((value) => testEditionMaker(testEditionNamed(value)));
  return (await editionMaker)(options);
}

export async function startBackend(options: BackendOptions = {}): Promise<TestBackend> {
  const deployment = options.deployment ?? "local";
  const sessionKey = newKeyPair();
  const serviceKey = newKeyPair();
  // The key a standalone server's image keeps on its volume for its unlisted addresses' challenges, which a restart keeps too.
  const keys: PlacementKeys = { session: sessionKey, service: serviceKey, unlisted: randomBytes(32).toString("hex") };
  const { environment, standalone } = placementOf(deployment, options, keys);
  // Before the database is made, so a backend whose edition fails to load leaves none behind.
  const edition = await editionOf(options);
  const db: TestDatabase = await createTestDatabase();
  const client = await db.connect();
  try {
    await migrate(client, { schema: "api", migrations: await readMigrations(MIGRATIONS_DIR), log: { event: () => undefined } });
  } finally {
    await client.end();
  }
  const pool = new pg.Pool({ ...clientConfig(db.config), max: 8 });
  // Dropping the database at close ends any connection still closing; without a listener that error would fail the run.
  pool.on("error", () => undefined);
  // The backend's own connections hold its role alone, as a deployment that migrates as another login serves: what it does must need no more.
  const served = new pg.Pool({ ...clientConfig(db.config), max: 8, options: "-c role=api_app" });
  served.on("error", () => undefined);
  const keyreleaseKey = newKeyPair();
  const reviewKey = newKeyPair();
  const slackKey = newKeyPair();
  const devKeys = new Map((options.devNames ?? ["dev-test"]).map((name) => [name, newKeyPair()]));
  const config: Parameters<typeof createBackend>[0]["config"] = {
    deployment,
    environment,
    standalone,
    origin: TEST_ORIGIN,
    appOrigins: options.appOrigins ?? [],
    apnsApps: apnsAppsOf(options),
    sessionTokens: {
      kid: "session-1",
      signingKey: sessionKey.privateKey,
      keys: new Map([["session-1", sessionKey.publicKey], ...(options.extraSessionKeys ?? new Map())]),
    },
    serviceKeys: new Map([["edge-1", serviceKey.publicKey]]),
    keyreleaseServiceKeys: new Map([["keyrelease-1", keyreleaseKey.publicKey]]),
    reviewServiceKeys: reviewKeysOf(options, reviewKey),
    slackServiceKeys: slackKeysOf(options, slackKey),
    multiplayerTerms: options.multiplayerTerms,
    peopleTestPairs: testPairsOf(options),
    keyreleaseKeySet: options.keyreleaseKeySet,
    deletionWaitMs: deletionWait(options),
    edgeOrigin: undefined,
    reviewLogin: options.reviewLogin,
    clientAddressHeader: clientAddressHeaderFor(options, deployment),
    devSignInKeys: devSignInKeysOf(deployment, options, devKeys),
  };
  const emails: EmailMessage[] = [];
  const printed: string[] = [];
  const sending: { outcome: SendResult | "never" } = { outcome: options.emailOutcome ?? "sent" };
  const sender: EmailSender = {
    send: async (message) => {
      if (sending.outcome === "never") {
        return new Promise<never>(() => undefined);
      }
      if (sending.outcome === "sent") {
        emails.push(message);
      }
      return sending.outcome;
    },
  };
  const clock = { now: START };
  const logged: { readonly event: LogEvent; readonly fields: LogFields }[] = [];
  const log = { event: (event: LogEvent, fields: LogFields = {}) => logged.push({ event, fields }) };
  const alerted: Error[] = [];
  const core = options.core ?? new FakeCore(environment);
  const blobs = options.blobs === null ? undefined : (options.blobs ?? memoryStore());
  // One process's backend, made again at a restart with nothing of the last one's memory: the gates' counts and the list's tries.
  const make = (placed: Config["standalone"]) => {
    const placedConfig = { ...config, standalone: placed };
    return createBackend({
      config: placedConfig,
      // An edition that reads settings has them bound into its parts (`TestEdition`).
      settings: {},
      pool: served,
      core,
      email: options.email === false ? undefined : sender,
      codes: codeDelivery(placedConfig, options.email === false ? undefined : sender, (line) => printed.push(line)),
      phone: options.phone,
      blobs,
      ...editionFetchOf(options),
      ...(options.push === undefined ? {} : { push: options.push }),
      feedback: {
        ...(options.email === false ? {} : { notice: emailNotice(sender, [FEEDBACK_TO], log, options.reviewPage) }),
        ...(options.feedbackPerDay === undefined ? {} : { perDay: options.feedbackPerDay }),
      },
      ...deletionDeps(options),
      ...personLimitsOf(options),
      edition,
      health: async () => undefined,
      now: () => clock.now,
      log,
      report: () => undefined,
      alert: (error) => alerted.push(error),
    });
  };
  let backend = make(standalone);
  // As the process's start does (`run.ts`), before it listens.
  await endUnlistedAtStart(served, standalone, clock.now, log);
  let server: Server = await listen(backend.listener, { port: 0, host: "127.0.0.1", log });
  let port = boundPort(server);
  const stop = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return {
    get url() {
      return `http://127.0.0.1:${port}`;
    },
    pool,
    served,
    core,
    deployment,
    environment,
    clock,
    emails,
    printed,
    sending,
    logged,
    alerted,
    sessionKey,
    serviceKey,
    keyreleaseKey,
    reviewKey,
    slackKey,
    devKeys,
    blobs,
    send: (request) => send(port, request),
    check: (request) => backend.check(request),
    purge: () => backend.purge(),
    notices: () => backend.notices(),
    nudges: () => backend.nudges(),
    closes: () => backend.closes(),
    async restart(restarted = {}) {
      await stop();
      const listed = restarted.allowedEmails === undefined ? options : { ...options, allowedEmails: restarted.allowedEmails };
      const placed = placementOf(deployment, listed, keys).standalone;
      backend = make(placed);
      await endUnlistedAtStart(served, placed, clock.now, log);
      server = await listen(backend.listener, { port: 0, host: "127.0.0.1", log });
      port = boundPort(server);
    },
    async close() {
      await stop();
      await Promise.all([pool.end(), served.end()]);
      await db.drop();
    },
  };
}

/** The header the requester's address is read from: the test's `CLIENT_ADDRESS_HEADER` as a start reads it, or `x-real-ip` unless it gives one. */
function clientAddressHeaderFor(options: BackendOptions, deployment: Deployment): string | undefined {
  return options.clientAddress === undefined ? PROXY_ADDRESS_HEADER : clientAddressHeaderOf(deployment, options.clientAddress.variable);
}

/** The addresses a standalone test backend lets sign in unless the test lists others. */
export const STANDALONE_ALLOWED: readonly string[] = Object.freeze(["ana@example.com", "ben@example.com"]);

/** The key id of a standalone test backend's server, unless the test names another: public, as the backend is given it. */
export const STANDALONE_SERVER: Uint8Array = new Uint8Array(32).fill(0x51);

/** The keys a test backend's variables name: its session pair, the edge's service key, and a standalone one's unlisted challenges' key in hex. */
interface PlacementKeys {
  readonly session: KeyPair;
  readonly service: KeyPair;
  readonly unlisted: string;
}

/**
 * The environment the backend checks under, and a standalone one's own settings, which only `loadConfig` can make: read here from variables naming
 * the test's keys, its environment (production unless given) and its list. Any other deployment checks under its own name and has none.
 */
function placementOf(deployment: Deployment, options: BackendOptions, keys: PlacementKeys): Pick<Config, "environment" | "standalone"> {
  if (deployment !== "standalone") {
    return { environment: deployment, standalone: undefined };
  }
  return loadConfig({
    SYLO_ENV: deployment,
    STANDALONE_ENVIRONMENT: options.environment ?? "production",
    ALLOWED_EMAILS: (options.allowedEmails ?? STANDALONE_ALLOWED).join(","),
    SERVER_KEY_ID: encodeBase64url(STANDALONE_SERVER),
    UNLISTED_CHALLENGE_KEY: keys.unlisted,
    DATABASE_URL: "postgres://sylo@127.0.0.1/sylo",
    DATABASE_TLS: "off",
    EDGE_URL: "http://127.0.0.1:8787",
    SESSION_TOKEN_KEY: `session-1:${encodeBase64url(keys.session.seed)}`,
    SESSION_TOKEN_KEYS: JSON.stringify({ "session-1": encodeBase64url(keys.session.publicKey) }),
    SERVICE_KEYS: JSON.stringify({ "edge-1": encodeBase64url(keys.service.publicKey) }),
  });
}

/** Dev users' public keys where the deployment is lenient, or where the test asks for them anyway; none elsewhere, as the config has it. */
function devSignInKeysOf(deployment: Deployment, options: BackendOptions, devKeys: ReadonlyMap<string, KeyPair>): ReadonlyMap<string, Uint8Array> | undefined {
  return !isLenient(deployment) && options.devKeysInProduction !== true ? undefined : new Map([...devKeys].map(([name, pair]) => [name, pair.publicKey]));
}

/** The review page's keys the backend holds: its key named `review` (rule 180), unless the test turned them off. */
function reviewKeysOf(options: BackendOptions, key: KeyPair): ReadonlyMap<string, Uint8Array> {
  return options.reviewKeys === false ? new Map() : new Map([["review", key.publicKey]]);
}

/** A deletion's wait: the test's, or production's 7 days. */
/** The iOS apps a test backend's devices may name: the default app alone unless the test lists more. */
function apnsAppsOf(options: BackendOptions): readonly string[] {
  return options.apnsApps ?? [DEFAULT_APNS_APP];
}

function deletionWait(options: BackendOptions): number {
  return options.deletionWaitMs ?? DEFAULT_WAIT_MS;
}

/** The transport a test gives the edition's own calls, if any. */
function editionFetchOf(options: BackendOptions): { readonly editionFetch?: typeof fetch } {
  return options.editionFetch === undefined ? {} : { editionFetch: options.editionFetch };
}

/** The edge's wipe a test gives the purge, if any. */
function deletionDeps(options: BackendOptions): { readonly wipe?: EdgeWipe; readonly close?: EdgeClose } {
  return { ...(options.wipe === undefined ? {} : { wipe: options.wipe }), ...(options.close === undefined ? {} : { close: options.close }) };
}

function send(port: number, request: RawRequest): Promise<RawAnswer> {
  const body = typeof request.body === "string" ? new TextEncoder().encode(request.body) : request.body;
  // Node adds no Host header to a request whose headers are given raw; every real client sends one.
  const headers: string[] = ["host", `127.0.0.1:${port}`];
  for (const [name, value] of request.headers ?? []) {
    headers.push(name, value);
  }
  if (body !== undefined && request.chunked !== true && !headers.some((name, index) => index % 2 === 0 && name.toLowerCase() === "content-length")) {
    headers.push("content-length", String(body.length));
  }
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({ host: "127.0.0.1", port, method: request.method, path: request.target, headers, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        const bytes = new Uint8Array(Buffer.concat(chunks));
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: bytes, json: jsonOf(bytes) });
      });
      response.on("error", reject);
    });
    outgoing.on("error", reject);
    if (body !== undefined && body.length > 0) {
      outgoing.write(body);
    }
    outgoing.end();
  });
}

function jsonOf(bytes: Uint8Array): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** A session from a sign-in: its secret, its backend token (`token`, what these tests send the backend) and its edge token. */
export interface SignedIn {
  readonly session: string;
  readonly token: string;
  readonly edgeToken: string;
  readonly expires: number;
  readonly user: string;
}

function toSignedIn(answer: unknown): SignedIn {
  const parsed = signedInSchema.parse(answer);
  return { session: parsed.session, token: parsed.backendToken, edgeToken: parsed.edgeToken, expires: parsed.expires, user: parsed.user };
}

/** The identity key a sign-in names: `FAKE_IDENTITY`, which the fake core's geneses name, unless given; null for none. */
export interface SignInOptions {
  readonly identity?: Uint8Array | null;
}

/** Signs a dev user in, as the terminal client does. */
export async function devSignIn(backend: TestBackend, name = "dev-test", options: SignInOptions = {}): Promise<SignedIn> {
  const answer = await backend.send(devSignInRequest(backend, name, crypto.getRandomValues(new Uint8Array(16)), options));
  if (answer.status !== 200) {
    throw new Error(`dev sign-in answered ${answer.status} ${JSON.stringify(answer.json)}`);
  }
  return toSignedIn(answer.json);
}

export interface DevSignInOptions extends SignInOptions {
  readonly at?: number;
  readonly key?: KeyObject;
  /** The origin the device signs for: the backend's own unless given. */
  readonly origin?: string;
}

export function devSignInRequest(backend: TestBackend, name: string, nonce: Uint8Array, options: DevSignInOptions = {}): RawRequest {
  const at = options.at ?? backend.clock.now;
  const key = options.key ?? backend.devKeys.get(name)?.privateKey ?? newKeyPair().privateKey;
  const nonceText = encodeBase64url(nonce);
  const identityBytes = options.identity === undefined ? FAKE_IDENTITY : options.identity;
  const identity = identityBytes === null ? undefined : encodeBase64url(identityBytes);
  const fields = { origin: options.origin ?? TEST_ORIGIN, env: backend.deployment, name, at, nonce: nonceText, identity };
  const sig = encodeBase64url(sign(null, devSignInInput(fields), key));
  return json("POST", "/auth/dev", { name, at, nonce: nonceText, ...(identity === undefined ? {} : { identity }), sig });
}

/** A request with a JSON body. */
export function json(method: string, target: string, body: unknown, headers: readonly (readonly [string, string])[] = []): RawRequest {
  return { method, target, headers: [["content-type", "application/json"], ...headers], body: JSON.stringify(body) };
}

export function bearer(token: string): readonly [string, string] {
  return ["authorization", `Bearer ${token}`];
}

/** The code the last email carries, as the app sends it: a letter code without its hyphen. */
export function emailedCode(backend: Pick<TestBackend, "emails">): string {
  return ((backend.emails.at(-1)?.text ?? "").match(CODE_LINE)?.[1] ?? "").replace("-", "");
}

/** Signs a person in by email, reading the code from the test transport, as a person reads it from the email. */
export async function emailSignIn(backend: TestBackend, email: string, options: SignInOptions = {}): Promise<SignedIn> {
  const started = await backend.send(json("POST", "/auth/email/start", { email }));
  const { challenge } = emailStartedSchema.parse(started.json);
  const code = emailedCode(backend);
  const identityBytes = options.identity === undefined ? FAKE_IDENTITY : options.identity;
  const identity = identityBytes === null ? {} : { identity: encodeBase64url(identityBytes) };
  const answer = await backend.send(json("POST", "/auth/email/verify", { challenge, code, ...identity }));
  if (answer.status !== 200) {
    throw new Error(`email sign-in answered ${answer.status} ${JSON.stringify(answer.json)}`);
  }
  return toSignedIn(answer.json);
}

/** The Slack gateway's keys the backend holds: its key named `slack` (rule 216), unless the test turned them off. */
function slackKeysOf(options: BackendOptions, key: KeyPair): ReadonlyMap<string, Uint8Array> {
  return options.slackKeys === false ? new Map() : new Map([["slack", key.publicKey]]);
}
