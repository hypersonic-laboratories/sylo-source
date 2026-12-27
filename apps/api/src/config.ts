import { createPrivateKey, createPublicKey, createSecretKey, type KeyObject } from "node:crypto";
import { isAbsolute } from "node:path";
import { CODE_DIGITS, DEV_NAME, isSignInEmail, normalizeEmail } from "@sylo/protocol/api/auth";
import { APNS_APP, DEFAULT_APNS_APP, isTermsVersion } from "@sylo/protocol/api/routes";
import { isAcceptableEd25519Key, parseSessionKeys } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { PRODUCTION_BACKEND } from "@sylo/protocol/deployments";
import type { KeySet } from "@sylo/protocol/keyrelease/binding";
import { readKeySet } from "@sylo/protocol/keyrelease/key-set";
import * as z from "zod";
import { clientAddressHeaderOf } from "./client-address.ts";
import { DESKTOP_ORIGINS, ORIGIN_PATTERN } from "./cors.ts";
import { EDITION_NAMES, type Edition, type EditionName } from "./edition.ts";
import { ApiError } from "./errors.ts";
import type { ApnsConfig } from "./push/apns.ts";
import type { FcmConfig } from "./push/fcm.ts";
import type { BucketConfig } from "./s3.ts";

/**
 * Where the backend runs, which its tokens name and its leniencies and start rules follow (`SYLO_ENV`). `standalone` is a server a person runs by
 * themselves, with nothing of ours behind it (backend API spec, rule 228).
 */
export const DEPLOYMENTS = ["local", "staging", "production", "standalone"] as const;
export type Deployment = (typeof DEPLOYMENTS)[number];

/**
 * The deployments that may keep blobs in a folder (`BLOB_DIR`): those whose disk outlives a deploy, a local run's and a standalone server's, which
 * keeps them on its own volume. Staging and production keep theirs in the bucket, as a folder on Railway is lost at the next deploy.
 */
const BLOB_FOLDER_DEPLOYMENTS: readonly Deployment[] = ["local", "standalone"];

/** The environments the backend checks under, which every signature, digest and chain the crypto core checks names (`Config.environment`). */
export const ENVIRONMENTS = ["local", "staging", "production"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/** The environments a standalone server may check under (`STANDALONE_ENVIRONMENT`): production's, which store builds sign as, or staging's for tests. */
export const STANDALONE_ENVIRONMENTS = ["production", "staging"] as const;

/**
 * Whether `deployment` takes the leniencies a test deployment needs: dev sign-in, test storage limits, test pairs and the invite relation, a short
 * deletion wait, wildcard app origins, more than one APNs app. Local and staging alone, so production, a standalone server and any deployment
 * added later hold production's strictness.
 */
export function isLenient(deployment: Deployment): boolean {
  return deployment === "local" || deployment === "staging";
}

/** The most addresses `ALLOWED_EMAILS` lists: a person's own server, for them and the people they share it with. */
export const ALLOWED_EMAILS_MAX = 64;

// Never declared at run time: a mark the type system alone knows, so no module but this one can write a `Standalone`.
declare const madeByLoadConfig: unique symbol;

/**
 * What a standalone server alone has: the addresses that may sign in (`ALLOWED_EMAILS`), as sign-in matches them. `loadConfig` makes one only for
 * `SYLO_ENV=standalone`, and nothing else can, so what is built from it (the printer of sign-in codes among them) exists on no other deployment.
 */
export interface Standalone {
  readonly [madeByLoadConfig]: true;
  readonly allowedEmails: ReadonlySet<string>;
  /**
   * The key id of the server's identity key (`SERVER_KEY_ID`, crypto objects spec, rules 367 and 368): public, the edge alone holding the key. The crypto
   * core is made for it, so it takes only accounts whose chain names this server.
   */
  readonly server: Uint8Array;
  /**
   * The key a challenge for an address the list doesn't hold is made under (`UNLISTED_CHALLENGE_KEY`, `auth/allowlist.ts`): AES-256, kept with the
   * server's other first-start secrets, so such a challenge outlives a restart as a row does. A key object, so no print of the config shows it.
   */
  readonly unlistedKey: KeyObject;
}

/** Where Postgres is and how to reach it. TLS comes from `DATABASE_TLS` alone: `sslmode` in a URL changes meaning between pg versions. */
export interface DatabaseConfig {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
  readonly tls: "verify" | "off";
  readonly caCert: string | undefined;
  readonly poolMax: number;
}

/** The key session tokens are signed with, by name, and every public key a token may name (the signing key's among them). */
export interface SessionTokenConfig {
  readonly kid: string;
  /** The Ed25519 private key. It signs session tokens and nothing else, and is never logged. */
  readonly signingKey: KeyObject;
  readonly keys: ReadonlyMap<string, Uint8Array>;
}

/** Cloudflare Email Sending: the token that sends sign-in codes, the account it sends from, and the address they come from. */
export interface EmailConfig {
  readonly token: string;
  readonly accountId: string;
  readonly from: string;
}

export interface Config {
  readonly deployment: Deployment;
  /**
   * The environment the crypto core checks under and the emails' download page follows: the deployment's own name, or a standalone server's
   * `STANDALONE_ENVIRONMENT`, `production` unless it names `staging`.
   */
  readonly environment: Environment;
  /** A standalone server's own settings: present exactly where `deployment` is `standalone`. */
  readonly standalone?: Standalone | undefined;
  /** The edition `SYLO_EDITION` says the deployment runs, which the entry's own must be (`checkEdition`). Unset, it says none. */
  readonly namedEdition?: EditionName | undefined;
  readonly port: number;
  readonly host: string;
  /** The header a front door writes the requester's address into, in lower case; undefined, the connection's own address counts (`client-address.ts`). */
  readonly clientAddressHeader: string | undefined;
  readonly database: DatabaseConfig;
  /** The service's GlitchTip DSN; unset, no error is reported, and never on a standalone server. Checked against our GlitchTip's host where it's used. */
  readonly glitchtipDsn: string | undefined;
  /** Outside production, the one host that DSN may name: this environment's GlitchTip. Empty until its address exists. */
  readonly glitchtipHost: string | undefined;
  readonly sessionTokens: SessionTokenConfig;
  /** The edge's service public keys by name (rule 14): every one of them may make every service request but the key-release Worker's. */
  readonly serviceKeys: ReadonlyMap<string, Uint8Array>;
  /** The key-release Worker's service public keys by name, none to four (rule 104): each makes only its requests, for deposits and chains. */
  readonly keyreleaseServiceKeys: ReadonlyMap<string, Uint8Array>;
  /**
   * The review page's service public keys by name, none to four (rule 180): each makes only the review routes (its rules 180 and
   * 241), and none of them a request for any account. None, and the deployment has no review page: every review route is refused.
   */
  readonly reviewServiceKeys: ReadonlyMap<string, Uint8Array>;
  /**
   * The Slack gateway's service public keys by name, none to four (rule 216): each makes only the Slack routes (the install record's), and none of
   * them a request for any account. None, and the deployment has no Slack gateway: every Slack route is refused.
   */
  readonly slackServiceKeys: ReadonlyMap<string, Uint8Array>;
  /**
   * The review page, whose lists a report's notice links to (rule 116): its origin, given exactly where the deployment holds review keys
   * and refused where it holds none, so a deployment with a review page never sends a notice without the link.
   */
  readonly reviewPage: string | undefined;
  /**
   * The multiplayer terms version the deployment names (the people spec, rule 15): the earliest Terms version carrying the line on abuse between
   * people, a date written `YYYY-MM-DD`. Unset, the deployment names none, and the invite routes refuse every account (`terms_required`).
   */
  readonly multiplayerTerms: string | undefined;
  /**
   * The deployment's test pairs (rule 207; the people spec, rule 38): at most 64 pairs of account ids, each two accounts related for
   * `get_person` and told each other by `get_people_self`. Only where the deployment is lenient (`isLenient`): any other refuses to start with any.
   */
  readonly peopleTestPairs: readonly TestPair[];
  /**
   * The key-release Worker's public keys, which receipts are checked with (key release spec, rule 5): staging's and production's built in,
   * local's from `KEYRELEASE_KEY_SET`. Unset where none exists yet, and on a standalone server, which carries none: every receipt is then refused.
   */
  readonly keyreleaseKeySet: KeySet | undefined;
  /** The backend's own origin, as devices address it: a dev sign-in must name it. Unset, dev sign-in is off. */
  readonly origin: string | undefined;
  /** Dev users' sign-in public keys by dev name; only where the deployment is lenient. Unset, dev sign-in is off. */
  readonly devSignInKeys: ReadonlyMap<string, Uint8Array> | undefined;
  /** The Firebase project whose ID tokens prove a phone verified, for the demo only. Unset, phone verification answers `phone_unavailable`. */
  readonly firebaseProjectId: string | undefined;
  /** Unset, email sign-in answers `email_unavailable`. */
  readonly email: EmailConfig | undefined;
  /** The team's addresses each report's content-free notice goes to (rule 116), through the same sender. Unset, only the log line says one came. */
  readonly feedbackEmailTo: readonly string[] | undefined;
  /** The bucket blobs live in. Unset, and with no `blobDir`, the blob routes answer 503 `unavailable`. */
  readonly blobs: BucketConfig | undefined;
  /** The folder blobs live in instead of a bucket, on a deployment whose disk outlives a deploy; never set beside `blobs`. */
  readonly blobDir: string | undefined;
  /** The APNs key notifications to Apple devices are sent with. Unset, none goes to APNs; devices' APNs tokens are kept all the same. */
  readonly apns: ApnsConfig | undefined;
  /**
   * The iOS apps a device may say its APNs token is for (rule 105), by bundle id: `APNS_TOPIC`, the app of a token that names none, first, then
   * `APNS_TOPICS`. Production and a standalone server take one app alone and refuse to start with another.
   */
  readonly apnsApps: readonly string[];
  /** The service account notifications to Android devices are sent as, through FCM. Unset, none goes to FCM. */
  readonly fcm: FcmConfig | undefined;
  /** The origins a browser or the desktop app's window may call sign-in and the spec routes from, `https://*.domain` patterns among them; empty, none. */
  readonly appOrigins: readonly string[];
  /** How long a deletion waits before the purge (rule 117): 7 days, the only wait a deployment that isn't lenient takes; another may set less. */
  readonly deletionWaitMs: number;
  /**
   * The edge Worker's origin, whose `edge_purge` wipes a purged account's objects (rule 122), and from change `groups` whose `edge_close` closes a
   * group a reviewer closed (rule 242): staging and production refuse to start without it. Unset locally, those wipes and closes wait until it is set.
   */
  readonly edgeOrigin: string | undefined;
  /**
   * Staging and production only: the one address whose sign-in code is a fixed one, for the store reviewers' account (docs/ops/secrets.md, "Review
   * sign-in"). Unset, every address is sent a fresh code and this does nothing.
   */
  readonly reviewLogin?: ReviewLogin | undefined;
}

/** The environment as the backend's one pass read it: the core's variables, typed, and an edition's own beside them. */
export type ParsedEnv = z.output<typeof envSchema> & Readonly<Record<string, unknown>>;

/** The variables an edition reads beside the core's (`edition.ts`). */
export interface EditionVariables<Settings extends object> {
  /** Their schemas by name, checked in the core's own pass, so one refusal names every bad variable at once. */
  readonly fields: z.ZodRawShape;
  /** Schemas checked in the same pass after every core variable's rather than among them; none is an empty shape. */
  readonly trailingFields: z.ZodRawShape;
  /**
   * Another edition's variables, which this one refuses to start beside rather than ignore as unknown: one set (not empty) says the deployment is that
   * edition's. Refused in the same pass, after every other variable; none is an empty list.
   */
  readonly foreign: readonly string[];
  /** What the edition makes of them, and of a variable it shares (the Cloudflare account), once the core's checks passed; a `ConfigError` names any refused. */
  readonly read: (env: ParsedEnv) => Settings;
}

/**
 * Stripe billing, as the commercial edition reads it from the Stripe variables. Its mode is the deployment's: production takes a restricted live key
 * (`rk_live_`) alone and every other deployment a test-mode key (`sk_test_` or `rk_test_`) alone; any other key is refused at start. Neither secret is
 * ever logged.
 */
export interface BillingConfig {
  /** Stripe's mode, from `SYLO_ENV` alone and never a variable: `live` in production, `test` everywhere else. The key's prefix agrees with it. */
  readonly mode: "live" | "test";
  /** The key every Stripe call is made with. */
  readonly secretKey: string;
  /** One or two webhook signing secrets, so a roll keeps working: an event passes if either signed it. */
  readonly webhookSecrets: readonly string[];
  /** Whether Checkout collects tax (`STRIPE_TAX=on`), which production requires. */
  readonly tax: boolean;
  /**
   * The web app's origin, which Stripe's page returns to for `return: "web"`: production's app from the deployments table, which `APP_ORIGINS` must
   * name; elsewhere the first full https origin of `APP_ORIGINS` (the first of any on this machine).
   */
  readonly returnOrigin: string;
  /**
   * The backend's own origin, whose return page Stripe's page sends the phone and desktop apps back through: production's backend from the deployments
   * table, whatever `PUBLIC_ORIGIN` or Railway's generated address say; elsewhere the backend's `origin`. Unset, those returns are unavailable.
   */
  readonly backendOrigin: string | undefined;
  /**
   * The URL schemes the app may be sent back by for `return: "app"`: `sylo` first and always, then `BILLING_RETURN_SCHEMES`, which production refuses.
   * A request's scheme not among them is `sylo`.
   */
  readonly returnSchemes: readonly string[];
}

/** Two account ids the deployment pairs for testing (rule 207), each 32 bytes. */
export type TestPair = readonly [Uint8Array, Uint8Array];

/** The address a reviewer signs in with and the code that is always theirs: from `REVIEW_LOGIN`, `address:code`. Never logged. */
export interface ReviewLogin {
  readonly email: string;
  readonly code: string;
}

/**
 * The one domain production's review address may be on: the one its own backend is served under, read from the deployment table. Only we give out
 * addresses there, so nobody else can hold the mailbox, be sent its mail or have made its account first.
 */
export const PRODUCTION_REVIEW_DOMAIN = new URL(PRODUCTION_BACKEND).hostname.split(".").slice(1).join(".");

/**
 * Whether `deployment` takes a review sign-in for `email`: staging for any address, production for one at `PRODUCTION_REVIEW_DOMAIN` alone (the
 * domain itself, no subdomain of it), and no other deployment for any. Asked at start and again by the sign-in routes on each request.
 */
export function takesReviewLogin(deployment: Deployment, email: string): boolean {
  if (deployment === "production") {
    return email.slice(email.lastIndexOf("@") + 1) === PRODUCTION_REVIEW_DOMAIN;
  }
  return deployment === "staging";
}

/** The wait every deletion has in production, and anywhere that sets none (rule 117): 7 days. */
export const DELETION_WAIT_MINUTES = 10_080;

const SSL_PARAMS = new Set(["ssl", "sslmode", "sslcert", "sslkey", "sslrootcert", "sslpassword", "sslnegotiation"]);

function numberFrom(digits: number, min: number, max: number) {
  return z
    .string()
    .regex(new RegExp(`^[0-9]{1,${digits}}$`))
    .transform(Number)
    .pipe(z.int().min(min).max(max));
}

interface DatabaseUrl {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
}

function parseDatabaseUrl(value: string): DatabaseUrl | string {
  const url = URL.parse(value);
  if (url === null || (url.protocol !== "postgres:" && url.protocol !== "postgresql:") || url.hostname === "" || url.pathname.length < 2) {
    return "must be postgres://user:password@host:port/database";
  }
  if ([...url.searchParams.keys()].some((key) => SSL_PARAMS.has(key))) {
    return "must not carry TLS parameters: set DATABASE_TLS";
  }
  try {
    // A host percent-encoded from `/` is the folder of Postgres's unix socket, as libpq writes one (`%2Frun%2Fpostgresql`); pg takes a host
    // starting with `/` as that folder. URL keeps an IPv6 literal in brackets; the socket wants it bare.
    const host = /^%2F/i.test(url.hostname) ? decodeURIComponent(url.hostname) : url.hostname.replace(/^\[(.*)\]$/, "$1");
    if (host.includes("\0")) {
      return "has a malformed percent-encoding";
    }
    return {
      host,
      port: url.port === "" ? 5432 : Number(url.port),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.slice(1)),
    };
  } catch {
    return "has a malformed percent-encoding";
  }
}

const databaseUrlSchema = z
  .string()
  .max(2048)
  .transform((value, ctx) => {
    const parsed = parseDatabaseUrl(value);
    if (typeof parsed === "string") {
      ctx.addIssue({ code: "custom", message: parsed });
      return z.NEVER;
    }
    return parsed;
  });

// The DER of an Ed25519 private key in PKCS #8 is these 16 bytes, then the 32-byte seed (RFC 8410), which is how Node's crypto takes a seed.
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const KEY_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** An Ed25519 private key from its 32-byte seed (RFC 8032's private key). */
export function ed25519PrivateKey(seed: Uint8Array): KeyObject {
  if (seed.length !== 32) {
    throw new RangeError("an Ed25519 seed is 32 bytes");
  }
  return createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
}

/** The 32-byte public key of an Ed25519 private key. */
export function ed25519PublicKey(key: KeyObject): Uint8Array {
  const { x } = createPublicKey(key).export({ format: "jwk" });
  const bytes = typeof x === "string" ? decodeBase64url(x) : undefined;
  if (bytes?.length !== 32) {
    throw new RangeError("not an Ed25519 key");
  }
  return bytes;
}

/** The keys a JSON object names, if it is one from names following `pattern` to base64url of 32-byte public keys and nothing else. */
function readNamedKeys(text: string, pattern: RegExp): Map<string, Uint8Array> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const entries = typeof value === "object" && value !== null && !Array.isArray(value) ? Object.entries(value) : [];
  const keys = new Map<string, Uint8Array>();
  for (const [name, key] of entries) {
    const bytes = typeof key === "string" ? decodeBase64url(key) : undefined;
    if (pattern.test(name) && bytes !== undefined && isAcceptableEd25519Key(bytes)) {
      keys.set(name, bytes);
    }
  }
  return keys.size === entries.length ? keys : undefined;
}

/** A JSON object from names to base64url of 32-byte public keys, `min` to `max` of them; names follow `pattern`. */
function namedKeys(min: number, max: number, pattern: RegExp) {
  return z
    .string()
    .max(16_384)
    .transform((text, ctx) => {
      const keys = readNamedKeys(text, pattern);
      if (keys === undefined || keys.size < min || keys.size > max) {
        ctx.addIssue({ code: "custom", message: `must be a JSON object from ${min} to ${max} names to base64url of 32-byte public keys` });
        return z.NEVER;
      }
      return keys as ReadonlyMap<string, Uint8Array>;
    });
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const EMAIL_ADDRESS = /^[^\s<>@,]{1,64}@[a-z0-9.-]{1,253}$/;
/** How many addresses reports' notices may go to: one message names them all, and Cloudflare takes at most 50 recipients a message. */
export const FEEDBACK_ADDRESSES_MAX = 10;

/** An origin devices may address: https, or http on this machine only, with nothing after the host. */
export function isApiOrigin(value: string): boolean {
  const url = URL.parse(value);
  return url !== null && url.origin === value && (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname)));
}

const sessionTokenKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{43}$/, "must be <key name>:<base64url of the 32-byte Ed25519 private key>")
  .transform((text, ctx) => {
    const [kid = "", seedText = ""] = text.split(":");
    const seed = decodeBase64url(seedText);
    if (seed?.length !== 32) {
      ctx.addIssue({ code: "custom", message: "must be <key name>:<base64url of the 32-byte Ed25519 private key>" });
      return z.NEVER;
    }
    return { kid, signingKey: ed25519PrivateKey(seed) };
  });

const sessionTokenKeysSchema = z.string().transform((text, ctx) => {
  const keys = parseSessionKeys(text);
  if (keys === undefined) {
    ctx.addIssue({ code: "custom", message: "must be a JSON object from 1 or 2 key names to base64url of 32-byte Ed25519 public keys" });
    return z.NEVER;
  }
  return keys;
});

// The blob bucket's variables (Cloudflare R2 in the environment's jurisdiction, or any S3-compatible store), which `blob-check` reads alone too.
const blobFields = {
  BLOB_ENDPOINT: z
    .string()
    .max(300)
    .refine((value) => value === "" || isApiOrigin(value), "must be an https origin (http only on this machine), with nothing after the host")
    .optional(),
  BLOB_BUCKET: z
    .string()
    .regex(/^(?:[a-z0-9][a-z0-9.-]{1,61}[a-z0-9])?$/, "must be a bucket name: 3 to 63 lowercase letters, digits, dots and hyphens")
    .optional(),
  BLOB_REGION: z
    .string()
    .regex(/^[a-z0-9-]{0,32}$/, "must be a region name")
    .optional(),
  BLOB_ACCESS_KEY_ID: z
    .string()
    .max(128)
    .regex(/^[\x21-\x7e]*$/, "must be printable ASCII")
    .optional(),
  BLOB_SECRET_ACCESS_KEY: z
    .string()
    .max(256)
    .regex(/^[\x21-\x7e]*$/, "must be printable ASCII")
    .optional(),
  BLOB_URL_STYLE: z.enum(["virtual", "path"]).default("path"),
};
const blobSchema = z.object(blobFields);
// An absolute path, so the store never depends on the folder the process was started in.
const blobDirField = z
  .string()
  .max(4096)
  .refine((value) => value === "" || (isAbsolute(value) && !value.includes("\0")), "must be the absolute path of a folder")
  .optional();
// What `blob-check` reads alone: the bucket's variables, or the folder with the deployment that decides whether one is taken.
const blobPlaceSchema = z.object({ ...blobFields, BLOB_DIR: blobDirField, SYLO_ENV: z.enum(DEPLOYMENTS).optional() });

// Where Postgres is: the core's, and all a standalone server's image reads to ask its database before the backend's other variables exist.
const databaseFields = {
  DATABASE_URL: databaseUrlSchema,
  DATABASE_TLS: z.enum(["verify", "off"]),
  DATABASE_CA_CERT: z.string().min(1).max(32_768).startsWith("-----BEGIN CERTIFICATE-----").optional(),
  DATABASE_POOL_MAX: numberFrom(3, 1, 100).default(10),
};
const databaseSchema = z.object(databaseFields);
// The login migrations run as, read by `migrate` alone: whether a serving process has it is none of its start's business.
const migratorSchema = z.object({ ...databaseFields, DATABASE_MIGRATOR_URL: databaseUrlSchema.optional() });

// The core's variables, in two parts around an edition's own (`envSchemaWith`).
const envHead = {
  SYLO_ENV: z.enum(DEPLOYMENTS),
  // Exactly one of the two where set: an empty or misspelt one is refused, never read as production.
  STANDALONE_ENVIRONMENT: z.enum(STANDALONE_ENVIRONMENTS).optional(),
  // Exactly an edition's name where set: an empty or misspelt one is refused with the rest, never read as unset.
  SYLO_EDITION: z.enum(EDITION_NAMES).optional(),
  PORT: numberFrom(5, 1, 65_535).default(8080),
  HOST: z.string().min(1).max(253).default("::"),
  // Empty is a value here, not unset: it says the connection's own address counts, where unset follows the deployment.
  CLIENT_ADDRESS_HEADER: z
    .string()
    .regex(/^[A-Za-z0-9-]{0,64}$/, "must be a header's name (letters, digits and hyphens), or empty for the connection's own address")
    .optional(),
  ...databaseFields,
  GLITCHTIP_DSN: z.string().max(512).optional(),
  GLITCHTIP_HOST: z
    .string()
    .max(253)
    .regex(/^(?:[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)?$/)
    .optional(),
  SESSION_TOKEN_KEY: sessionTokenKeySchema,
  SESSION_TOKEN_KEYS: sessionTokenKeysSchema,
  SERVICE_KEYS: namedKeys(1, 4, KEY_NAME),
  KEYRELEASE_SERVICE_KEYS: namedKeys(0, 4, KEY_NAME).optional(),
  REVIEW_SERVICE_KEYS: namedKeys(0, 4, KEY_NAME).optional(),
  SLACK_SERVICE_KEYS: namedKeys(0, 4, KEY_NAME).optional(),
  REVIEW_PAGE_URL: z
    .string()
    .max(300)
    .refine(
      (value) => value === "" || isApiOrigin(value),
      "must be the review page's https origin (http only on this machine, for a local backend), with nothing after the host",
    )
    .optional(),
  // A date, as the apps' terms version is: empty counts as unset.
  MULTIPLAYER_TERMS_VERSION: z
    .string()
    .refine((value) => value === "" || isTermsVersion(value), "must be a day written YYYY-MM-DD")
    .optional(),
  // `a:b,c:d`, each side an account id in base64url: empty counts as unset. The message names the shape, never a value (rule 190).
  PEOPLE_TEST_PAIRS: z
    .string()
    .max(64 * 88)
    .refine(
      (value) => value === "" || testPairsOf(value) !== undefined,
      "must be at most 64 pairs a:b joined by commas, each side an account id in base64url, no account paired with itself and no pair twice",
    )
    .optional(),
  KEYRELEASE_KEY_SET: z.string().max(4096).optional(),
  PUBLIC_ORIGIN: z.string().max(300).refine(isApiOrigin, "must be an https origin (http only on this machine), with nothing after the host").optional(),
  // Railway sets it to the address it generated for the service.
  RAILWAY_PUBLIC_DOMAIN: z
    .string()
    .max(253)
    .regex(/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/)
    .optional(),
  // A Firebase project id: 6 to 30 lowercase letters, digits and hyphens, starting with a letter.
  FIREBASE_PROJECT_ID: z
    .string()
    .regex(/^(?:[a-z][a-z0-9-]{4,28}[a-z0-9])?$/, "must be a Firebase project id")
    .optional(),
  DEV_SIGN_IN_KEYS: namedKeys(1, 64, DEV_NAME).optional(),
  // `address:code`, the address one the sign-in form takes, in lower case, and the code `CODE_DIGITS` digits: the message names the shape, never the value.
  REVIEW_LOGIN: z
    .string()
    .max(400)
    .refine(isReviewLogin, "must be address:code, the address one the sign-in form takes, in lower case, and the code of the sign-in code's length")
    .optional(),
  // A standalone server's key id: base64url of 32 bytes, one spelling, so a value that names no key id is refused rather than read as none (empty is unset).
  SERVER_KEY_ID: z
    .string()
    .transform((text, ctx) => {
      if (text === "") {
        return undefined;
      }
      const bytes = /^[A-Za-z0-9_-]{43}$/.test(text) ? decodeBase64url(text) : undefined;
      if (bytes?.length !== 32) {
        ctx.addIssue({ code: "custom", message: "must be the base64url of the server's 32-byte key id" });
        return z.NEVER;
      }
      return bytes;
    })
    .optional(),
  // Addresses the sign-in form takes, comma-separated, matched as sign-in normalizes them: the message names the shape, never an address.
  ALLOWED_EMAILS: z
    .string()
    .max(ALLOWED_EMAILS_MAX * 256)
    .transform((text, ctx) => {
      const entries = text
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");
      if (entries.length > ALLOWED_EMAILS_MAX || !entries.every(isSignInEmail)) {
        ctx.addIssue({ code: "custom", message: `must be at most ${ALLOWED_EMAILS_MAX} addresses the sign-in form takes, comma-separated` });
        return z.NEVER;
      }
      return entries.length === 0 ? undefined : (Object.freeze(new Set(entries.map(normalizeEmail))) as ReadonlySet<string>);
    })
    .optional(),
  // A standalone server's 32 bytes in lowercase hex, as its image's first start writes them (empty is unset); the message names the shape, never the value.
  UNLISTED_CHALLENGE_KEY: z
    .string()
    .transform((text, ctx) => {
      if (text === "") {
        return undefined;
      }
      if (!/^[0-9a-f]{64}$/.test(text)) {
        ctx.addIssue({ code: "custom", message: "must be 32 bytes in lowercase hex (64 characters)" });
        return z.NEVER;
      }
      return createSecretKey(Buffer.from(text, "hex"));
    })
    .optional(),
  CLOUDFLARE_EMAIL_TOKEN: z
    .string()
    .max(256)
    .regex(/^[\x21-\x7e]*$/, "must be printable ASCII")
    .optional(),
};

const envTail = {
  CLOUDFLARE_ACCOUNT_ID: z
    .string()
    .regex(/^(?:[0-9a-f]{32})?$/, "must be the account's 32-character id")
    .optional(),
  EMAIL_FROM: z
    .string()
    .max(320)
    .regex(/^[^\r\n<>]{1,64} <[^\s<>@]{1,64}@[a-z0-9.-]{1,253}>$/, "must be Name <address@domain>")
    .optional(),
  FEEDBACK_EMAIL_TO: z
    .string()
    .max(4096)
    .transform((text, ctx) => {
      if (text === "") {
        return undefined;
      }
      const addresses = text.split(",").map((entry) => entry.trim());
      if (addresses.length > FEEDBACK_ADDRESSES_MAX || new Set(addresses).size < addresses.length || !addresses.every((entry) => EMAIL_ADDRESS.test(entry))) {
        ctx.addIssue({ code: "custom", message: `must be 1 to ${FEEDBACK_ADDRESSES_MAX} different address@domain, comma-separated` });
        return z.NEVER;
      }
      return addresses;
    })
    .optional(),
  ...blobFields,
  BLOB_DIR: blobDirField,
  APNS_KEY: z.string().max(4096).optional(),
  APNS_KEY_ID: z
    .string()
    .regex(/^(?:[A-Z0-9]{10})?$/, "must be the APNs key's 10-character id")
    .optional(),
  APNS_TEAM_ID: z
    .string()
    .regex(/^(?:[A-Z0-9]{10})?$/, "must be the Apple team's 10-character id")
    .optional(),
  APNS_TOPIC: z
    .string()
    .max(155)
    .regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/, "must be the app's bundle id")
    .default(DEFAULT_APNS_APP),
  APNS_TOPICS: z
    .string()
    .max(1024)
    .transform((text, ctx) => {
      const apps = text
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");
      if (apps.length > APNS_APPS_MAX || new Set(apps).size < apps.length || !apps.every((entry) => APNS_APP.test(entry))) {
        ctx.addIssue({ code: "custom", message: `must be at most ${APNS_APPS_MAX} different bundle ids, comma-separated` });
        return z.NEVER;
      }
      return apps;
    })
    .default([]),
  FCM_SERVICE_ACCOUNT: z.string().max(16_384).optional(),
  APP_ORIGINS: z
    .string()
    .max(4096)
    .transform((text, ctx) => {
      const origins = text
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");
      const isOrigin = (entry: string) => DESKTOP_ORIGINS.includes(entry) || ORIGIN_PATTERN.test(entry) || (isApiOrigin(entry) && !entry.includes("*"));
      if (origins.length > 32 || !origins.every(isOrigin)) {
        ctx.addIssue({
          code: "custom",
          message: "must be up to 32 origins, comma-separated: https (http only on this machine), https://*.domain, or the desktop app's tauri://localhost",
        });
        return z.NEVER;
      }
      return origins;
    })
    .default([]),
  // Minutes, so a test wait reads as one: 1 to 7 days' worth, 7 days unless set.
  DELETION_WAIT_MINUTES: numberFrom(5, 1, DELETION_WAIT_MINUTES).default(DELETION_WAIT_MINUTES),
  EDGE_URL: z
    .string()
    .max(300)
    .refine((value) => value === "" || isApiOrigin(value), "must be the edge's https origin (http only on this machine), with nothing after the host")
    .optional(),
};

// The core's variables alone, typed member by member: what each pass gives the core's checks.
const envSchema = z.object({ ...envHead, ...envTail });

// Set, another edition's variable is a refusal, not an unknown one ignored: a deployment of that edition started on this one's entry would otherwise
// serve without what the variable was set for. Empty counts as unset, as everywhere here; whitespace alone is a value someone set, so it is refused.
const foreignSchema = z
  .string()
  .refine((value) => value === "", "a variable of another edition, which this one refuses to start beside: start that edition's entry, or unset it")
  .optional();

// Environment variables are a host's to set, so unknown ones are ignored rather than refused. An edition's own are checked in the core's pass, so one
// refusal names every bad variable, listed in this order: its fields before the Cloudflare account, which they may need as email does, its trailing
// ones, then another edition's it found set.
function envSchemaWith(edition: EditionVariables<object>) {
  const shape = { ...envHead, ...edition.fields, ...envTail, ...edition.trailingFields };
  // A variable this pass reads can't be another edition's too: refusing it would replace its own schema, and with it the check that reads it.
  const read = edition.foreign.filter((name) => Object.hasOwn(shape, name));
  if (read.length > 0) {
    throw new Error(`${read.join(", ")}: read by this edition, so no other edition's`);
  }
  return z.object({ ...shape, ...Object.fromEntries(edition.foreign.map((name) => [name, foreignSchema])) });
}

const BLOB_VARIABLES = ["BLOB_ENDPOINT", "BLOB_BUCKET", "BLOB_REGION", "BLOB_ACCESS_KEY_ID", "BLOB_SECRET_ACCESS_KEY"] as const;

// The bucket: every one of its variables, or none (an empty one counts as unset, as Railway can't be relied on to keep an empty value).
function blobsOf(data: z.infer<typeof blobSchema>): BucketConfig | undefined {
  const given = BLOB_VARIABLES.filter((name) => (data[name] ?? "") !== "");
  if (given.length === 0) {
    return undefined;
  }
  const missing = BLOB_VARIABLES.filter((name) => !given.includes(name));
  if (missing.length > 0) {
    throw new ConfigError(missing, `${missing.join(", ")}: the bucket needs every one of ${BLOB_VARIABLES.join(", ")}, or none`);
  }
  return Object.freeze({
    endpoint: data.BLOB_ENDPOINT ?? "",
    bucket: data.BLOB_BUCKET ?? "",
    region: data.BLOB_REGION ?? "",
    accessKeyId: data.BLOB_ACCESS_KEY_ID ?? "",
    secretAccessKey: data.BLOB_SECRET_ACCESS_KEY ?? "",
    style: data.BLOB_URL_STYLE,
  });
}

// Blobs in a folder: only where the deployment's disk outlives a deploy, and never beside the bucket, as one store holds every blob a row names (an
// empty value counts as unset). The path is no secret, but a refusal names the variables alone, as every other does.
function blobDirOf(data: z.infer<typeof blobPlaceSchema>): string | undefined {
  const folder = data.BLOB_DIR === "" ? undefined : data.BLOB_DIR;
  if (folder === undefined) {
    return undefined;
  }
  if (data.SYLO_ENV === undefined) {
    throw new ConfigError(["SYLO_ENV"], "SYLO_ENV: needed beside BLOB_DIR, as only some deployments keep blobs in a folder");
  }
  if (!BLOB_FOLDER_DEPLOYMENTS.includes(data.SYLO_ENV)) {
    throw new ConfigError(["BLOB_DIR"], `BLOB_DIR: ${data.SYLO_ENV} keeps blobs in its bucket, as a folder there is lost at the next deploy`);
  }
  const bucket = BLOB_VARIABLES.filter((name) => (data[name] ?? "") !== "");
  if (bucket.length > 0) {
    throw new ConfigError(["BLOB_DIR", ...bucket], `BLOB_DIR: blobs go to a folder or to the bucket, never both, and ${bucket.join(", ")} name the bucket`);
  }
  return folder;
}

// Email sending: the token with its account and sender, or none (an empty token counts as unset).
function emailOf(data: z.infer<typeof envSchema>): EmailConfig | undefined {
  const token = data.CLOUDFLARE_EMAIL_TOKEN === "" ? undefined : data.CLOUDFLARE_EMAIL_TOKEN;
  if (token === undefined) {
    return undefined;
  }
  const accountId = data.CLOUDFLARE_ACCOUNT_ID === "" ? undefined : data.CLOUDFLARE_ACCOUNT_ID;
  if (data.EMAIL_FROM === undefined) {
    throw new ConfigError(["EMAIL_FROM"], "EMAIL_FROM: needed with CLOUDFLARE_EMAIL_TOKEN");
  }
  if (accountId === undefined) {
    throw new ConfigError(["CLOUDFLARE_ACCOUNT_ID"], "CLOUDFLARE_ACCOUNT_ID: needed with CLOUDFLARE_EMAIL_TOKEN");
  }
  return Object.freeze({ token, accountId, from: data.EMAIL_FROM });
}

// Where reports' notices go: the team's addresses, sent through the sign-in codes' sender, so they need that sender (an empty value counts as unset).
function feedbackEmailToOf(data: z.infer<typeof envSchema>): readonly string[] | undefined {
  const to = data.FEEDBACK_EMAIL_TO === undefined ? undefined : Object.freeze(data.FEEDBACK_EMAIL_TO);
  if (to !== undefined && (data.CLOUDFLARE_EMAIL_TOKEN === undefined || data.CLOUDFLARE_EMAIL_TOKEN === "")) {
    throw new ConfigError(["FEEDBACK_EMAIL_TO"], "FEEDBACK_EMAIL_TO: needs CLOUDFLARE_EMAIL_TOKEN to send through");
  }
  return to;
}

const APNS_VARIABLES = ["APNS_KEY", "APNS_KEY_ID", "APNS_TEAM_ID"] as const;
/** The most apps `APNS_TOPICS` names. */
const APNS_APPS_MAX = 8;

// The apps a device may name (rule 105): the default first. A backend that isn't lenient serves one app alone, so a second one there is a failed start.
function apnsAppsOf(data: z.infer<typeof envSchema>): readonly string[] {
  const apps = [...new Set([data.APNS_TOPIC, ...data.APNS_TOPICS])];
  if (!isLenient(data.SYLO_ENV) && apps.length > 1) {
    throw new ConfigError(["APNS_TOPICS"], `APNS_TOPICS: ${data.SYLO_ENV} sends to APNS_TOPIC's app alone`);
  }
  return Object.freeze(apps);
}

// The APNs key: every one of its variables, or none (an empty one counts as unset). A .p8 key is an EC P-256 private key in PEM.
function apnsOf(data: z.infer<typeof envSchema>): ApnsConfig | undefined {
  const given = APNS_VARIABLES.filter((name) => (data[name] ?? "") !== "");
  if (given.length === 0) {
    return undefined;
  }
  const missing = APNS_VARIABLES.filter((name) => !given.includes(name));
  if (missing.length > 0) {
    throw new ConfigError(missing, `${missing.join(", ")}: the APNs key needs every one of ${APNS_VARIABLES.join(", ")}, or none`);
  }
  const key = privateKeyOf(data.APNS_KEY ?? "");
  if (key?.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new ConfigError(["APNS_KEY"], "APNS_KEY: must be the text of the .p8 key Apple gave, an EC P-256 private key in PEM");
  }
  return Object.freeze({ keyId: data.APNS_KEY_ID ?? "", teamId: data.APNS_TEAM_ID ?? "", key, topic: data.APNS_TOPIC, apps: apnsAppsOf(data) });
}

const serviceAccountSchema = z.looseObject({
  type: z.literal("service_account"),
  project_id: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
  client_email: z
    .string()
    .max(320)
    .regex(/^[^\s@]+@[^\s@]+$/),
  private_key: z.string().max(8192),
  private_key_id: z
    .string()
    .regex(/^[0-9a-f]{1,64}$/)
    .optional(),
});

// FCM's service account: the JSON key file Google gives, whole (an empty value counts as unset). Its private key is RSA, in PEM.
function fcmOf(data: z.infer<typeof envSchema>): FcmConfig | undefined {
  const text = data.FCM_SERVICE_ACCOUNT ?? "";
  if (text === "") {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  const parsed = serviceAccountSchema.safeParse(value);
  const key = parsed.success ? privateKeyOf(parsed.data.private_key) : undefined;
  if (!parsed.success || key?.asymmetricKeyType !== "rsa") {
    throw new ConfigError(["FCM_SERVICE_ACCOUNT"], "FCM_SERVICE_ACCOUNT: must be the service account's JSON key file as Google gives it, whole");
  }
  return Object.freeze({ projectId: parsed.data.project_id, clientEmail: parsed.data.client_email, key, keyId: parsed.data.private_key_id });
}

const PEM = /^-----BEGIN ([A-Z ]{1,40})-----([A-Za-z0-9+/=\s]+)-----END \1-----$/;

// A private key from its PEM text, or undefined for anything else; Node's own error is dropped, as it may quote the text. A dashboard field
// that took the text on one line keeps its characters, so the body is folded again at 64 before it's read.
export function privateKeyOf(text: string): KeyObject | undefined {
  const [, label, body = ""] = text.trim().match(PEM) ?? [];
  const lines = body.replace(/\s+/g, "").match(/.{1,64}/g);
  if (label === undefined || lines === null) {
    return undefined;
  }
  try {
    return createPrivateKey({ key: `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`, format: "pem" });
  } catch {
    return undefined;
  }
}

/** The names of the variables that failed and why, never their values: `DATABASE_URL` carries a password. */
export class ConfigError extends ApiError<"config.invalid"> {
  readonly variables: readonly string[];
  constructor(variables: readonly string[], details: string) {
    super("config.invalid", details);
    this.variables = variables;
  }
}

/**
 * The backend's own origin, `Config.origin`: PUBLIC_ORIGIN, or the address Railway generated; undefined for neither. An edition, given the parsed
 * variables and not the configuration, reads it here, so the two never differ.
 */
export function ownOriginOf(env: Pick<ParsedEnv, "PUBLIC_ORIGIN" | "RAILWAY_PUBLIC_DOMAIN">): string | undefined {
  return env.PUBLIC_ORIGIN ?? (env.RAILWAY_PUBLIC_DOMAIN === undefined ? undefined : `https://${env.RAILWAY_PUBLIC_DOMAIN}`);
}

// Dev sign-in, which signs the backend's own origin, needs one.
function originOf(data: z.infer<typeof envSchema>): string | undefined {
  const origin = ownOriginOf(data);
  if (data.DEV_SIGN_IN_KEYS !== undefined && origin === undefined) {
    throw new ConfigError(["PUBLIC_ORIGIN"], "PUBLIC_ORIGIN: dev sign-in needs the backend's own origin, or Railway's RAILWAY_PUBLIC_DOMAIN");
  }
  return origin;
}

// The names of the other lists that hold one of `keys`' public keys under any name. A key on two lists could sign as either caller, by naming
// itself as the other list does, so each public key belongs to one list.
function listsSharingKeys(keys: ReadonlyMap<string, Uint8Array>, others: [string, ReadonlyMap<string, Uint8Array> | undefined][]): string[] {
  const held = new Set([...keys.values()].map((key) => encodeBase64url(key)));
  return others.filter(([, list]) => [...(list?.values() ?? [])].some((key) => held.has(encodeBase64url(key)))).map(([variable]) => variable);
}

// The key-release Worker's service keys, which share the one list of names with the edge's (rule 14), so a name says whose a request is, and
// hold no public key the edge's list holds.
function keyreleaseKeysOf(data: z.infer<typeof envSchema>): ReadonlyMap<string, Uint8Array> {
  const keys = data.KEYRELEASE_SERVICE_KEYS ?? new Map<string, Uint8Array>();
  if ([...keys.keys()].some((name) => data.SERVICE_KEYS.has(name))) {
    throw new ConfigError(["KEYRELEASE_SERVICE_KEYS", "SERVICE_KEYS"], "KEYRELEASE_SERVICE_KEYS: a name SERVICE_KEYS uses too; each key has one caller");
  }
  if (listsSharingKeys(keys, [["SERVICE_KEYS", data.SERVICE_KEYS]]).length > 0) {
    throw new ConfigError(["KEYRELEASE_SERVICE_KEYS", "SERVICE_KEYS"], "KEYRELEASE_SERVICE_KEYS: a public key SERVICE_KEYS holds too; each key has one caller");
  }
  return keys;
}

// The review page's service keys (rule 180), on the one list of names with the edge's and the key-release Worker's (rule 14), so a name says whose
// a request is: a name another list uses is refused, and so is a public key another list holds under any name, which would let the edge or the
// key-release Worker call the review routes.
function reviewKeysOf(data: z.infer<typeof envSchema>): ReadonlyMap<string, Uint8Array> {
  const keys = data.REVIEW_SERVICE_KEYS ?? new Map<string, Uint8Array>();
  const taken = new Set([...data.SERVICE_KEYS.keys(), ...(data.KEYRELEASE_SERVICE_KEYS?.keys() ?? [])]);
  if ([...keys.keys()].some((name) => taken.has(name))) {
    throw new ConfigError(
      ["REVIEW_SERVICE_KEYS", "SERVICE_KEYS"],
      "REVIEW_SERVICE_KEYS: a name SERVICE_KEYS or KEYRELEASE_SERVICE_KEYS uses too; each key has one caller",
    );
  }
  const sharing = listsSharingKeys(keys, [
    ["KEYRELEASE_SERVICE_KEYS", data.KEYRELEASE_SERVICE_KEYS],
    ["SERVICE_KEYS", data.SERVICE_KEYS],
  ]);
  if (sharing.length > 0) {
    throw new ConfigError(["REVIEW_SERVICE_KEYS", ...sharing], `REVIEW_SERVICE_KEYS: a public key ${sharing.join(" or ")} holds too; each key has one caller`);
  }
  return keys;
}

// The Slack gateway's service keys (rule 216): one list of names with every other caller's (rule 14), and no public key another list holds under any
// name, so a key of the edge's, the key-release Worker's or the review page's can never make a Slack request, and a Slack key can make no other.
function slackKeysOf(data: z.infer<typeof envSchema>): ReadonlyMap<string, Uint8Array> {
  const keys = data.SLACK_SERVICE_KEYS ?? new Map<string, Uint8Array>();
  const taken = new Set([...data.SERVICE_KEYS.keys(), ...(data.KEYRELEASE_SERVICE_KEYS?.keys() ?? []), ...(data.REVIEW_SERVICE_KEYS?.keys() ?? [])]);
  if ([...keys.keys()].some((name) => taken.has(name))) {
    throw new ConfigError(
      ["SLACK_SERVICE_KEYS", "SERVICE_KEYS"],
      "SLACK_SERVICE_KEYS: a name SERVICE_KEYS, KEYRELEASE_SERVICE_KEYS or REVIEW_SERVICE_KEYS uses too; each key has one caller",
    );
  }
  const sharing = listsSharingKeys(keys, [
    ["KEYRELEASE_SERVICE_KEYS", data.KEYRELEASE_SERVICE_KEYS],
    ["REVIEW_SERVICE_KEYS", data.REVIEW_SERVICE_KEYS],
    ["SERVICE_KEYS", data.SERVICE_KEYS],
  ]);
  if (sharing.length > 0) {
    throw new ConfigError(["SLACK_SERVICE_KEYS", ...sharing], `SLACK_SERVICE_KEYS: a public key ${sharing.join(" or ")} holds too; each key has one caller`);
  }
  return keys;
}

// The review page's queue (rule 116): needed with a review key, so every person report's notice carries the link, and refused without one, where
// the deployment has no review page (an empty value counts as unset).
function reviewPageOf(data: z.infer<typeof envSchema>, keys: ReadonlyMap<string, Uint8Array>): string | undefined {
  const page = data.REVIEW_PAGE_URL === "" ? undefined : data.REVIEW_PAGE_URL;
  if (keys.size > 0 && page === undefined) {
    throw new ConfigError(["REVIEW_PAGE_URL"], "REVIEW_PAGE_URL: REVIEW_SERVICE_KEYS names a review page, whose queue each person report's notice links to");
  }
  if (keys.size === 0 && page !== undefined) {
    throw new ConfigError(["REVIEW_PAGE_URL"], "REVIEW_PAGE_URL: no review page without REVIEW_SERVICE_KEYS");
  }
  // A link staff open from a notice: http, even to this machine, only for a backend on this machine.
  if (page?.startsWith("http:") === true && data.SYLO_ENV !== "local") {
    throw new ConfigError(["REVIEW_PAGE_URL"], `REVIEW_PAGE_URL: ${data.SYLO_ENV} takes only the review page's https origin`);
  }
  return page === undefined ? undefined : `${page}/`;
}

// The build's key set: staging's and production's built in, local's from KEYRELEASE_KEY_SET (an empty value counts as unset), which no other
// deployment takes (key release spec, rule 5). A standalone server carries none: production's would trust our key-release Worker (rule 228).
function keySetOf(data: z.infer<typeof envSchema>): KeySet | undefined {
  const given = data.KEYRELEASE_KEY_SET === "" ? undefined : data.KEYRELEASE_KEY_SET;
  if (data.SYLO_ENV === "standalone") {
    if (given !== undefined) {
      throw new ConfigError(["KEYRELEASE_KEY_SET"], "KEYRELEASE_KEY_SET: a standalone server carries no key set");
    }
    return undefined;
  }
  const read = readKeySet(data.SYLO_ENV, given);
  if (!read.ok) {
    throw new ConfigError(["KEYRELEASE_KEY_SET"], `KEYRELEASE_KEY_SET: ${read.reason}`);
  }
  return read.set;
}

// A standalone server sends us nothing: with no GLITCHTIP_HOST, the one tracker its DSN may name is ours (`error-reports.ts`). An empty DSN counts as
// unset.
function glitchtipDsnOf(data: z.infer<typeof envSchema>): string | undefined {
  const dsn = data.GLITCHTIP_DSN === "" ? undefined : data.GLITCHTIP_DSN;
  if (dsn !== undefined && data.SYLO_ENV === "standalone") {
    throw new ConfigError(["GLITCHTIP_DSN"], "GLITCHTIP_DSN: a standalone server reports to no error tracker");
  }
  return dsn;
}

// A standalone server's settings, which no other deployment has: its allowlist is required there, so registration is closed, its key id, so the
// crypto core knows which server it is, and the key its unlisted addresses' challenges are made under. Each is refused anywhere else: an allowlist and
// a key nothing would read, and a key id that would make the core refuse every account of Sylo's own (an empty one counts as unset).
function standaloneOf(data: z.infer<typeof envSchema>): Standalone | undefined {
  const allowed = data.ALLOWED_EMAILS;
  const server = data.SERVER_KEY_ID;
  const unlistedKey = data.UNLISTED_CHALLENGE_KEY;
  if (data.SYLO_ENV !== "standalone") {
    if (allowed !== undefined) {
      throw new ConfigError(["ALLOWED_EMAILS"], "ALLOWED_EMAILS: only a standalone server takes a list of who may sign in");
    }
    if (server !== undefined) {
      throw new ConfigError(["SERVER_KEY_ID"], "SERVER_KEY_ID: only a standalone server has an identity key");
    }
    if (unlistedKey !== undefined) {
      throw new ConfigError(["UNLISTED_CHALLENGE_KEY"], "UNLISTED_CHALLENGE_KEY: only a standalone server has a list, and so challenges for addresses off it");
    }
    return undefined;
  }
  if (allowed === undefined) {
    throw new ConfigError(["ALLOWED_EMAILS"], "ALLOWED_EMAILS: a standalone server needs the addresses that may sign in");
  }
  if (server === undefined) {
    throw new ConfigError(["SERVER_KEY_ID"], "SERVER_KEY_ID: a standalone server needs its identity key's id, which the edge's key must match");
  }
  if (unlistedKey === undefined) {
    throw new ConfigError(
      ["UNLISTED_CHALLENGE_KEY"],
      "UNLISTED_CHALLENGE_KEY: a standalone server needs the key its challenges for addresses off its list are made under, which its image's start makes",
    );
  }
  return Object.freeze({ allowedEmails: allowed, server, unlistedKey }) as Standalone;
}

// The environment the crypto core checks under: the deployment's own name, or a standalone server's pick, production unless staging is named. Set
// anywhere else, the variable is a mistake that would be read as nothing, so the start is refused.
function environmentOf(data: z.infer<typeof envSchema>): Environment {
  if (data.SYLO_ENV === "standalone") {
    return data.STANDALONE_ENVIRONMENT ?? "production";
  }
  if (data.STANDALONE_ENVIRONMENT !== undefined) {
    throw new ConfigError(["STANDALONE_ENVIRONMENT"], "STANDALONE_ENVIRONMENT: only a standalone server takes it");
  }
  return data.SYLO_ENV;
}

// Without the edge's origin a purge never wipes the person's Sylo and key-release object, and retries in silence: only a local run may lack it
// (an empty one counts as unset).
function edgeOriginOf(data: z.infer<typeof envSchema>): string | undefined {
  const origin = data.EDGE_URL === "" ? undefined : data.EDGE_URL;
  if (origin === undefined && data.SYLO_ENV !== "local") {
    throw new ConfigError(["EDGE_URL"], `EDGE_URL: ${data.SYLO_ENV} needs the edge's origin, whose purge route wipes a deleted account's objects`);
  }
  return origin;
}

/** Whether `value` is `address:code`: an address the sign-in form takes (so the start can ever match it) that is its own lower-cased spelling, and a code of the right length. */
function isReviewLogin(value: string): boolean {
  const at = value.lastIndexOf(":");
  const address = value.slice(0, at);
  return at > 0 && new RegExp(`^[0-9]{${CODE_DIGITS}}$`).test(value.slice(at + 1)) && isSignInEmail(address) && normalizeEmail(address) === address;
}

/** The pairs `PEOPLE_TEST_PAIRS` names, or undefined for a value of another shape, more than 64 pairs, an account paired with itself or a pair named twice. */
export function testPairsOf(value: string): TestPair[] | undefined {
  const pairs: TestPair[] = [];
  const seen = new Set<string>();
  for (const text of value.split(",")) {
    const sides = text.split(":");
    const [a, b] = sides.map((side) => (/^[A-Za-z0-9_-]{43}$/.test(side) ? decodeBase64url(side) : undefined));
    if (
      sides.length !== 2 ||
      a?.length !== 32 ||
      b?.length !== 32 ||
      encodeBase64url(a) !== sides[0] ||
      encodeBase64url(b) !== sides[1] ||
      sides[0] === sides[1]
    ) {
      return undefined;
    }
    const key = [...sides].sort().join(":");
    if (seen.has(key)) {
      return undefined;
    }
    seen.add(key);
    pairs.push([a, b]);
  }
  return pairs.length <= 64 ? pairs : undefined;
}

// The test pairs where the deployment takes any (rule 207): one that isn't lenient refuses to start when the variable is set.
function peopleTestPairsOf(data: z.infer<typeof envSchema>): readonly TestPair[] {
  const value = data.PEOPLE_TEST_PAIRS;
  if (value === undefined || value === "") {
    return Object.freeze([]);
  }
  if (!isLenient(data.SYLO_ENV)) {
    throw new ConfigError(["PEOPLE_TEST_PAIRS"], `PEOPLE_TEST_PAIRS: ${data.SYLO_ENV} takes no test pairs`);
  }
  return Object.freeze(testPairsOf(value) ?? []);
}

// The review sign-in where the deployment takes one for that address, and a refusal to start anywhere else.
function reviewLoginOf(data: z.infer<typeof envSchema>): ReviewLogin | undefined {
  const value = data.REVIEW_LOGIN;
  if (value === undefined) {
    return undefined;
  }
  if (data.SYLO_ENV !== "staging" && data.SYLO_ENV !== "production") {
    throw new ConfigError(["REVIEW_LOGIN"], "REVIEW_LOGIN: only staging and production take a review sign-in");
  }
  const at = value.lastIndexOf(":");
  const email = value.slice(0, at);
  // The domain is named, as it is no secret; the address and the code never are.
  if (!takesReviewLogin(data.SYLO_ENV, email)) {
    throw new ConfigError(["REVIEW_LOGIN"], `REVIEW_LOGIN: production takes a review address only at ${PRODUCTION_REVIEW_DOMAIN}`);
  }
  return Object.freeze({ email, code: value.slice(at + 1) });
}

// The variables that failed and why, never their values.
function refused(error: z.ZodError): ConfigError {
  const variables = [...new Set(error.issues.map((issue) => String(issue.path[0] ?? "")))].sort();
  const details = error.issues.map((issue) => `${String(issue.path[0] ?? "")}: ${issue.message}`).join("; ");
  return new ConfigError(variables, details);
}

/** Where blobs are kept: the bucket, or a folder. */
export type BlobPlace = { readonly bucket: BucketConfig } | { readonly folder: string };

/**
 * Where blobs are kept, alone: the bucket from the five `BLOB_*` variables (and `BLOB_URL_STYLE`), or the folder `BLOB_DIR` names with the
 * `SYLO_ENV` that decides whether one is taken, each refused as a start refuses it; undefined for neither.
 */
export function loadBlobPlace(env: Readonly<Record<string, string | undefined>>): BlobPlace | undefined {
  const parsed = blobPlaceSchema.safeParse(env);
  if (!parsed.success) {
    throw refused(parsed.error);
  }
  const folder = blobDirOf(parsed.data);
  if (folder !== undefined) {
    return { folder };
  }
  const bucket = blobsOf(parsed.data);
  return bucket === undefined ? undefined : { bucket };
}

function databaseOf(data: z.infer<typeof databaseSchema>): DatabaseConfig {
  if (data.DATABASE_URL.host.startsWith("/") && data.DATABASE_TLS !== "off") {
    throw new ConfigError(["DATABASE_TLS", "DATABASE_URL"], "DATABASE_TLS: a unix socket carries no TLS, so it is off for a socket's folder");
  }
  return Object.freeze({ ...data.DATABASE_URL, tls: data.DATABASE_TLS, caCert: data.DATABASE_CA_CERT, poolMax: data.DATABASE_POOL_MAX });
}

/** Where Postgres is and how to reach it, alone, read and refused exactly as a start reads and refuses the `DATABASE_*` variables. */
export function loadDatabaseConfig(env: Readonly<Record<string, string | undefined>>): DatabaseConfig {
  const parsed = databaseSchema.safeParse(env);
  if (!parsed.success) {
    throw refused(parsed.error);
  }
  return databaseOf(parsed.data);
}

/**
 * Where `migrate` connects: `DATABASE_MIGRATOR_URL`, the login that owns the schema, where the backend serves as another that can't change it;
 * otherwise `DATABASE_URL`, as the backend does. The other `DATABASE_*` variables hold for both.
 */
export function loadMigratorDatabaseConfig(env: Readonly<Record<string, string | undefined>>): DatabaseConfig {
  const named = env.DATABASE_MIGRATOR_URL === "" ? undefined : env.DATABASE_MIGRATOR_URL;
  const parsed = migratorSchema.safeParse({ ...env, DATABASE_MIGRATOR_URL: named });
  if (!parsed.success) {
    throw refused(parsed.error);
  }
  const { DATABASE_MIGRATOR_URL: migrator, ...data } = parsed.data;
  return databaseOf(migrator === undefined ? data : { ...data, DATABASE_URL: migrator });
}

/** What the core alone reads: no variable of an edition's, so any it has is unknown here, and ignored. */
const NO_VARIABLES: EditionVariables<object> = Object.freeze({ fields: {}, trailingFields: {}, foreign: [], read: () => ({}) });

/** The core's variables alone. */
export function loadConfig(env: Readonly<Record<string, string | undefined>>): Config;
/** The core's variables and an edition's, in one pass: the edition reads its own once every check of the core's has passed. */
export function loadConfig<Settings extends object>(env: Readonly<Record<string, string | undefined>>, edition: EditionVariables<Settings>): Config & Settings;
export function loadConfig(env: Readonly<Record<string, string | undefined>>, edition: EditionVariables<object> = NO_VARIABLES): Config {
  const parsed = envSchemaWith(edition).safeParse(env);
  if (!parsed.success) {
    throw refused(parsed.error);
  }
  const data: z.output<typeof envSchema> = parsed.data;
  const sessionTokens = { ...data.SESSION_TOKEN_KEY, keys: data.SESSION_TOKEN_KEYS };
  const ownKey = sessionTokens.keys.get(sessionTokens.kid);
  if (ownKey === undefined || encodeBase64url(ownKey) !== encodeBase64url(ed25519PublicKey(sessionTokens.signingKey))) {
    throw new ConfigError(["SESSION_TOKEN_KEY", "SESSION_TOKEN_KEYS"], "SESSION_TOKEN_KEYS must list SESSION_TOKEN_KEY's public key under its name");
  }
  if (!isLenient(data.SYLO_ENV) && data.DEV_SIGN_IN_KEYS !== undefined) {
    throw new ConfigError(["DEV_SIGN_IN_KEYS"], `DEV_SIGN_IN_KEYS: ${data.SYLO_ENV} takes no dev sign-in`);
  }
  const database = databaseOf(data);
  const reviewLogin = reviewLoginOf(data);
  const origin = originOf(data);
  const reviewServiceKeys = reviewKeysOf(data);
  const isNamedInFull = (entry: string) => DESKTOP_ORIGINS.includes(entry) || (entry.startsWith("https://") && !ORIGIN_PATTERN.test(entry));
  if (!isLenient(data.SYLO_ENV) && !data.APP_ORIGINS.every(isNamedInFull)) {
    throw new ConfigError(
      ["APP_ORIGINS"],
      `APP_ORIGINS: ${data.SYLO_ENV} takes only https origins and the desktop app's tauri://localhost, each named in full`,
    );
  }
  if (!isLenient(data.SYLO_ENV) && data.DELETION_WAIT_MINUTES !== DELETION_WAIT_MINUTES) {
    throw new ConfigError(["DELETION_WAIT_MINUTES"], `DELETION_WAIT_MINUTES: ${data.SYLO_ENV} waits ${DELETION_WAIT_MINUTES} minutes (7 days), and no other`);
  }
  const config: Config = {
    deployment: data.SYLO_ENV,
    environment: environmentOf(data),
    standalone: standaloneOf(data),
    namedEdition: data.SYLO_EDITION,
    port: data.PORT,
    host: data.HOST,
    clientAddressHeader: clientAddressHeaderOf(data.SYLO_ENV, data.CLIENT_ADDRESS_HEADER),
    database,
    glitchtipDsn: glitchtipDsnOf(data),
    glitchtipHost: data.GLITCHTIP_HOST === "" ? undefined : data.GLITCHTIP_HOST,
    sessionTokens: Object.freeze(sessionTokens),
    serviceKeys: data.SERVICE_KEYS,
    keyreleaseServiceKeys: keyreleaseKeysOf(data),
    reviewServiceKeys,
    slackServiceKeys: slackKeysOf(data),
    reviewPage: reviewPageOf(data, reviewServiceKeys),
    multiplayerTerms: data.MULTIPLAYER_TERMS_VERSION === "" ? undefined : data.MULTIPLAYER_TERMS_VERSION,
    peopleTestPairs: peopleTestPairsOf(data),
    keyreleaseKeySet: keySetOf(data),
    origin,
    firebaseProjectId: data.FIREBASE_PROJECT_ID === "" ? undefined : data.FIREBASE_PROJECT_ID,
    devSignInKeys: data.DEV_SIGN_IN_KEYS,
    email: emailOf(data),
    // The folder first: with BLOB_DIR set, a bucket variable is refused as the wrong store, not as a bucket missing its others.
    blobDir: blobDirOf(data),
    blobs: blobsOf(data),
    apns: apnsOf(data),
    apnsApps: apnsAppsOf(data),
    fcm: fcmOf(data),
    feedbackEmailTo: feedbackEmailToOf(data),
    appOrigins: Object.freeze(data.APP_ORIGINS),
    deletionWaitMs: data.DELETION_WAIT_MINUTES * 60_000,
    edgeOrigin: edgeOriginOf(data),
    reviewLogin,
  };
  // The edition reads its own once every check of the core's passed: with both wrong, the refusal names the core's variable, as it always has.
  return Object.freeze({ ...config, ...edition.read(parsed.data) });
}

/**
 * The variables holding an Ed25519 public key that `check`, the crypto core's check of a key, refuses: each key is checked again at start by
 * the core itself, beside the check made as the variable was read.
 */
export function refusedKeyVariables(
  config: Pick<Config, "serviceKeys" | "sessionTokens" | "devSignInKeys"> &
    Partial<Pick<Config, "keyreleaseServiceKeys" | "reviewServiceKeys" | "slackServiceKeys" | "keyreleaseKeySet">>,
  check: (key: Uint8Array) => boolean,
): string[] {
  const signing = config.keyreleaseKeySet?.generations.map((generation): [string, Uint8Array] => [String(generation.generation), generation.sign]);
  const lists: [string, ReadonlyMap<string, Uint8Array> | undefined][] = [
    ["SERVICE_KEYS", config.serviceKeys],
    ["KEYRELEASE_SERVICE_KEYS", config.keyreleaseServiceKeys],
    ["REVIEW_SERVICE_KEYS", config.reviewServiceKeys],
    ["SLACK_SERVICE_KEYS", config.slackServiceKeys],
    ["SESSION_TOKEN_KEYS", config.sessionTokens.keys],
    ["DEV_SIGN_IN_KEYS", config.devSignInKeys],
    ["KEYRELEASE_KEY_SET", signing === undefined ? undefined : new Map(signing)],
  ];
  return lists.filter(([, keys]) => [...(keys?.values() ?? [])].some((key) => !check(key))).map(([name]) => name);
}

/**
 * Refuses a start whose `SYLO_EDITION` names another edition than `wired`, the one the entry starts, so a deploy that starts the wrong entry fails
 * rather than serving another edition's routes and limits. Unset, it refuses only an edition whose `naming` is `required`; any other starts as before.
 */
export function checkEdition(config: Pick<Config, "namedEdition">, wired: Pick<Edition, "name" | "naming">): void {
  if (config.namedEdition === undefined && wired.naming === "required") {
    throw new ConfigError(["SYLO_EDITION"], `SYLO_EDITION: unset, and this entry starts the ${wired.name} edition, which a deployment must name`);
  }
  if (config.namedEdition !== undefined && config.namedEdition !== wired.name) {
    throw new ConfigError(["SYLO_EDITION"], `SYLO_EDITION: names the ${config.namedEdition} edition, and this entry starts the ${wired.name} one`);
  }
}

/** The process's own environment, with the edition's variables. Reading it here keeps every other module free of `process.env`. */
export function loadProcessConfig<Settings extends object>(edition: EditionVariables<Settings>): Config & Settings {
  // biome-ignore lint/style/noProcessEnv: this is the one place the backend reads its environment; everything else takes a Config.
  return loadConfig(process.env, edition);
}

/** Where the process keeps its blobs, for `blob-check`, which needs nothing else of the environment. */
export function loadProcessBlobPlace(): BlobPlace | undefined {
  // biome-ignore lint/style/noProcessEnv: the blob check's one read of the environment, beside the backend's.
  return loadBlobPlace(process.env);
}

/** Where Postgres is for `migrate`, whose login may be another than the one that serves. */
export function loadProcessMigratorDatabaseConfig(): DatabaseConfig {
  // biome-ignore lint/style/noProcessEnv: the migration's one read of the environment, beside the backend's.
  return loadMigratorDatabaseConfig(process.env);
}

/** Where Postgres is, for `server-database`, which a standalone server's image runs before the backend's other variables exist. */
export function loadProcessDatabaseConfig(): DatabaseConfig {
  // biome-ignore lint/style/noProcessEnv: the database check's one read of the environment, beside the backend's.
  return loadDatabaseConfig(process.env);
}
