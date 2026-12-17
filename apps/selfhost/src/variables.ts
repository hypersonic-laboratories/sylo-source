// The one place that maps what a person sets on the image to the variables of the edge, the backend and the front door; what the two run as is
// `deployment.ts`'s. No other variable reaches either: each is set here or made at the first start (`secrets.ts`). A refusal names the variable and
// what is wrong with it, never its value: several hold secrets.
import { BlockList, isIP } from "node:net";
import { deployment as STANDALONE } from "./deployment.ts";
import { PORTS, RUNTIME, VOLUME } from "./layout.ts";

export type Environment = Readonly<Record<string, string | undefined>>;

/** What the edge and the backend run as, and what follows from it (`deployment.ts`). */
export interface Deployment {
  /** Their `SYLO_ENV`. */
  readonly name: string;
  /** The variables it reads beside the person's. */
  readonly variables: readonly string[];
  /** The edge's `BACKEND_URL`, given the server's own origin; the edge reaches the backend's loopback port by the `BACKEND` binding either way. */
  backendUrl(origin: string): string;
  /** The edge's outbound network, as workerd's `allow` takes it. */
  readonly outbound: readonly string[];
  /**
   * Whether the server has an identity key, which the start makes once and keeps (`secrets.ts`, `ensureServerKey`): the edge proves itself with it, and
   * the edge and the backend are both given its id. A deployment without one is given none, and the start makes none.
   */
  readonly identity: boolean;
  /**
   * Whether the backend takes a list of who may sign in (`ALLOWED_EMAILS`), and with it the key its challenges for unlisted addresses are made under,
   * which the start makes when the volume lacks it (`secrets.ts`, `ensureUnlistedKey`). A deployment without a list is given neither.
   */
  readonly allowlist: boolean;
  /** Its own variables, read: what the edge and the backend take beside the mapping's, and the banner's words for it. */
  read(env: Environment, problems: string[]): DeploymentRead;
}

export interface DeploymentRead {
  readonly edgeVariables: Readonly<Record<string, string>>;
  /** What the backend takes beside the mapping's own; a name given no value is left out of its environment. */
  readonly backendVariables: Readonly<Record<string, string | undefined>>;
  /** The banner's deployment line. */
  readonly said: string;
  /** How people sign in when no mail sender is set, for the banner. */
  readonly signIn: string;
}

/** The deployment, read and resolved for this server. */
export interface RunsAs extends DeploymentRead {
  readonly name: string;
  readonly backendUrl: string;
  readonly outbound: readonly string[];
  readonly identity: boolean;
  readonly allowlist: boolean;
}

/** The workerd `external` service binding the edge reaches the backend by, at the loopback port the command line names. */
export const BACKEND_BINDING = "BACKEND";

/** Each account's day of paid work in dollars when `SYLO_DAY_LIMIT_USD` is unset or unreadable, as the edge holds it; for the banner alone. */
export const DEFAULT_DAY_LIMIT_USD = "20";
/** The paid calls a dollar of the day allows, as the edge counts them beside the dollars (`SPEND_DAY_CALLS_PER_USD`); for the banner alone. */
export const DAY_CALLS_PER_USD = 1000;
/** The word that removes the day's ceiling, exactly as the edge reads it. */
const NO_DAY_LIMIT = "off";
/** A number of dollars as the edge reads one (plain decimals, `readSpendDay`); for the banner alone, as the edge is the one that reads the value. */
const DOLLARS = /^[0-9]+(?:\.[0-9]+)?$/;
const COUNT = new Intl.NumberFormat("en-US");

/** The person's setting that holds the key every model call is made with, as the start's refusals and the model's words name it. */
export const MODEL_KEY = "OPENROUTER_API_KEY";

/** The variables a person sets, and the test overrides beside them. Every other `SYLO_` name is refused, as a typo would otherwise do nothing. */
export const PERSON = [
  "SYLO_ADDRESS",
  MODEL_KEY,
  "SYLO_ALLOWED_EMAILS",
  "SYLO_DAY_LIMIT_USD",
  "SYLO_MODEL",
  "SYLO_BACKGROUND_MODEL",
  "DATABASE_URL",
  "DATABASE_TLS",
] as const;

/**
 * The models a person may name, each for one of the edge's variables, on the provider and address the image carries: unset, the model the image
 * carries from production's settings stays. No other model or address is theirs to set.
 */
export const MODEL_SETTINGS = { SYLO_MODEL: "MODEL_ID", SYLO_BACKGROUND_MODEL: "BACKGROUND_MODEL_ID" } as const;
type ModelVariable = (typeof MODEL_SETTINGS)[keyof typeof MODEL_SETTINGS];
export const MAIL = ["CLOUDFLARE_EMAIL_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "EMAIL_FROM"] as const;
/** For testing only: another certificate authority, another public port, a faster renewal. Not for a server people use. */
export const TEST = ["SYLO_TEST_TLS", "SYLO_TEST_ACME_DIRECTORY", "SYLO_TEST_ACME_ROOT", "SYLO_TEST_RENEW_INTERVAL", "SYLO_TEST_PUBLIC_PORT"] as const;

export type Address = { readonly kind: "ipv4" | "ipv6" | "name"; readonly host: string };

/** How the front door gets its certificate. */
export type Certificates =
  | { readonly kind: "acme"; readonly directory: string; readonly trustedRoot: string | undefined }
  /** Caddy's own authority, which no client trusts unless given its root: a trial on a machine with no public address. */
  | { readonly kind: "internal" };

export type Database = { readonly kind: "inside" } | { readonly kind: "own"; readonly url: string; readonly tls: "verify" | "off" };

export interface Settings {
  readonly address: Address;
  readonly openrouterKey: string;
  /** The allowed addresses, trimmed, comma-separated as the backend takes them. */
  readonly allowedEmails: string;
  readonly allowedCount: number;
  /** `SYLO_DAY_LIMIT_USD` as the person wrote it, which the edge reads (an unreadable value runs at the default, with a warning); undefined, unset. */
  readonly dayLimit: string | undefined;
  readonly database: Database;
  readonly mail: { readonly token: string; readonly account: string; readonly from: string } | undefined;
  readonly certificates: Certificates;
  readonly renewInterval: string;
  /** The port clients reach the front door's https on, when a trial maps 443 to another; undefined for 443. */
  readonly publicPort: number | undefined;
  readonly runsAs: RunsAs;
  /** The models the person named, by the edge's variable they set; none named, the image's own. */
  readonly models: Readonly<Partial<Record<ModelVariable, string>>>;
}

export type SettingsRead = { readonly ok: true; readonly settings: Settings } | { readonly ok: false; readonly problems: readonly string[] };

const LETS_ENCRYPT = "https://acme-v02.api.letsencrypt.org/directory";
/** The most addresses the backend's allowlist takes. */
const MAX_ALLOWED = 64;
const NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const EMAIL = /^[^\s<>@,"']{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\.[A-Za-z]{2,63}$/;
const API_KEY = /^[\x21-\x7e]{16,512}$/;
/** An OpenRouter model id's shape (`vendor/model`, a `:variant` at most), inside the edge's own check (`MODEL_ID_PATTERN`); never a list of models. */
const MODEL = /^[a-z0-9][a-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}(?::[a-z0-9-]{1,32})?$/;
const INTERVAL = /^[1-9]\d{0,4}[smh]$/;
const PORT = /^[1-9]\d{0,4}$/;

// Addresses a machine can hold that Let's Encrypt never issues for, as nothing on the internet reaches them: private, shared, loopback,
// link-local, benchmarking and multicast ranges, in both families. The documentation ranges are nobody's, so they stand for public ones in tests.
const NOT_PUBLIC = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  NOT_PUBLIC.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 127],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  NOT_PUBLIC.addSubnet(network, prefix, "ipv6");
}

/** Whether an IP address is one the internet reaches, which a publicly trusted certificate needs. */
export function isPublicAddress(address: Address): boolean {
  return address.kind === "name" || !NOT_PUBLIC.check(address.host, address.kind);
}

/** The server's address as a person writes it: an IP address of either family, or a name, alone. */
export function readAddress(value: string): Address | string {
  const text = value.trim().toLowerCase();
  if (text.includes("://")) {
    return "is the address alone, with no https:// in front";
  }
  if (text.includes("/")) {
    return "is the address alone, with no path after it";
  }
  const bare = text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
  const family = isIP(bare);
  if (family === 4) {
    return { kind: "ipv4", host: bare };
  }
  if (family === 6) {
    return { kind: "ipv6", host: bare };
  }
  if (text.includes(":")) {
    return "is the address alone, with no port: the server answers on ports 80 and 443";
  }
  const name = text.endsWith(".") ? text.slice(0, -1) : text;
  // No top-level domain is all digits: such a "name" is an IP address written wrong.
  return NAME.test(name) && !/\.\d+$/.test(name) ? { kind: "name", host: name } : "is not an IP address or a name";
}

/** What a set variable holds, empty counting as unset, as the backend reads its own. */
function given(env: Environment, name: string): string | undefined {
  const value = env[name];
  return value === undefined || value === "" ? undefined : value;
}

function readEmails(value: string): { readonly list: string; readonly count: number } | string {
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  if (entries.length === 0) {
    return "names no address: give at least one, comma-separated";
  }
  if (entries.length > MAX_ALLOWED) {
    return `names ${entries.length} addresses, and a server takes at most ${MAX_ALLOWED}`;
  }
  const bad = entries.findIndex((entry) => !EMAIL.test(entry));
  return bad >= 0 ? `entry ${bad + 1} is not an email address` : { list: entries.join(","), count: entries.length };
}

function readDatabase(env: Environment, problems: string[]): Database {
  const url = given(env, "DATABASE_URL");
  const tls = given(env, "DATABASE_TLS");
  if (url === undefined) {
    if (tls !== undefined) {
      problems.push("DATABASE_TLS is only for a database of your own: set DATABASE_URL with it, or leave both unset for the one inside");
    }
    return { kind: "inside" };
  }
  const parsed = URL.parse(url);
  if (parsed === null || (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") || parsed.hostname === "" || parsed.pathname.length < 2) {
    problems.push("DATABASE_URL must be postgres://user:password@host:port/database");
  }
  if (tls !== undefined && tls !== "verify" && tls !== "off") {
    problems.push("DATABASE_TLS is verify (the default: the server's certificate must check out) or off");
  }
  return { kind: "own", url, tls: tls === "off" ? "off" : "verify" };
}

function readCertificates(env: Environment, problems: string[]): Certificates {
  const tls = given(env, "SYLO_TEST_TLS");
  const directory = given(env, "SYLO_TEST_ACME_DIRECTORY");
  const root = given(env, "SYLO_TEST_ACME_ROOT");
  if (tls !== undefined && tls !== "internal") {
    problems.push("SYLO_TEST_TLS is internal (Caddy's own authority, for a trial) or unset");
  }
  if (tls !== undefined && directory !== undefined) {
    problems.push("SYLO_TEST_TLS and SYLO_TEST_ACME_DIRECTORY are two ways to get a certificate: set one");
  }
  if (directory !== undefined && URL.parse(directory)?.protocol !== "https:") {
    problems.push("SYLO_TEST_ACME_DIRECTORY must be an ACME directory's https address");
  }
  if (root !== undefined && (directory === undefined || !root.startsWith("/") || /[\s"\\{}]/.test(root))) {
    problems.push("SYLO_TEST_ACME_ROOT is the absolute path, inside the container, of the root that signs SYLO_TEST_ACME_DIRECTORY's certificate");
  }
  if (tls === "internal") {
    return { kind: "internal" };
  }
  return { kind: "acme", directory: directory ?? LETS_ENCRYPT, trustedRoot: root };
}

/** A required variable read by `read`, which answers a problem as text; each problem is written into `problems`, naming the variable. */
function required<T>(env: Environment, name: string, missing: string, read: (value: string) => T | string, problems: string[]): T | undefined {
  const value = given(env, name);
  if (value === undefined) {
    problems.push(`${name} is missing: ${missing}`);
    return undefined;
  }
  const result = read(value);
  if (typeof result === "string") {
    problems.push(`${name} ${result}`);
    return undefined;
  }
  return result;
}

function readUnknown(env: Environment, deployment: Deployment, problems: string[]): void {
  const known = new Set<string>([...PERSON, ...MAIL, ...TEST, ...deployment.variables]);
  for (const name of Object.keys(env).sort()) {
    if (name.startsWith("SYLO_") && !known.has(name)) {
      problems.push(`${name} is not a variable this image reads (it reads SYLO_ADDRESS, SYLO_ALLOWED_EMAILS and SYLO_DAY_LIMIT_USD)`);
    }
  }
}

function readMail(env: Environment, problems: string[]): Settings["mail"] {
  const [token, account, from] = MAIL.map((name) => given(env, name));
  if (token !== undefined && account !== undefined && from !== undefined) {
    return { token, account, from };
  }
  const set = MAIL.filter((name) => given(env, name) !== undefined);
  if (set.length > 0) {
    problems.push(`${MAIL.join(", ")} come together or not at all: ${MAIL.filter((name) => !set.includes(name)).join(", ")} missing`);
  }
  return undefined;
}

/** The test overrides beside the certificate's authority: how often to renew, and the port a trial maps 443 to. */
function readTrial(env: Environment, problems: string[]): Pick<Settings, "renewInterval" | "publicPort"> {
  const renewInterval = given(env, "SYLO_TEST_RENEW_INTERVAL") ?? "10m";
  if (!INTERVAL.test(renewInterval)) {
    problems.push("SYLO_TEST_RENEW_INTERVAL is a whole number of seconds, minutes or hours, such as 30s");
  }
  const portText = given(env, "SYLO_TEST_PUBLIC_PORT");
  if (portText !== undefined && (!PORT.test(portText) || Number(portText) > 65_535)) {
    problems.push("SYLO_TEST_PUBLIC_PORT is the port a trial maps the front door's 443 to, 1 to 65535");
  }
  const publicPort = portText === undefined || portText === "443" ? undefined : Number(portText);
  return { renewInterval, publicPort };
}

/** The models the person named, each checked as an OpenRouter id's shape and never against a list. */
function readModels(env: Environment, problems: string[]): Settings["models"] {
  const models: Partial<Record<ModelVariable, string>> = {};
  for (const [setting, variable] of Object.entries(MODEL_SETTINGS) as [keyof typeof MODEL_SETTINGS, ModelVariable][]) {
    const value = given(env, setting)?.trim();
    if (value === undefined || value === "") {
      continue;
    }
    if (MODEL.test(value)) {
      models[variable] = value;
    } else {
      problems.push(`${setting} is an OpenRouter model's id, such as vendor/model-name, with no spaces`);
    }
  }
  return models;
}

/** The person's variables and the test overrides, checked: every problem at once, so one start says all that is wrong. */
export function readSettings(env: Environment, deployment: Deployment = STANDALONE): SettingsRead {
  const problems: string[] = [];
  readUnknown(env, deployment, problems);
  const address = required(env, "SYLO_ADDRESS", "the server's public IP address, or a name pointed at it", readAddress, problems);
  // Read into an object, as `required` takes any text its reader answers for a problem.
  const openrouter = required(
    env,
    MODEL_KEY,
    "your OpenRouter key, which every model call is made with",
    (value) => (API_KEY.test(value) ? { key: value } : "must be the key alone, with no spaces or quotes around it"),
    problems,
  );
  const emails = required(env, "SYLO_ALLOWED_EMAILS", "the email addresses that may sign in, comma-separated", readEmails, problems);
  const dayLimit = given(env, "SYLO_DAY_LIMIT_USD")?.trim();
  const database = readDatabase(env, problems);
  const mail = readMail(env, problems);
  const certificates = readCertificates(env, problems);
  if (address !== undefined && certificates.kind === "acme" && certificates.directory === LETS_ENCRYPT && !isPublicAddress(address)) {
    problems.push("SYLO_ADDRESS is not a public address, and Let's Encrypt gives a certificate only to an address the internet reaches");
  }
  const trial = readTrial(env, problems);
  const models = readModels(env, problems);
  const own = deployment.read(env, problems);
  if (problems.length > 0 || address === undefined || openrouter === undefined || emails === undefined) {
    return { ok: false, problems };
  }
  return {
    ok: true,
    settings: {
      address,
      openrouterKey: openrouter.key,
      allowedEmails: emails.list,
      allowedCount: emails.count,
      dayLimit,
      database,
      mail,
      certificates,
      ...trial,
      models,
      runsAs: {
        name: deployment.name,
        backendUrl: deployment.backendUrl(publicOrigin({ address, publicPort: trial.publicPort })),
        outbound: deployment.outbound,
        identity: deployment.identity,
        allowlist: deployment.allowlist,
        ...own,
      },
    },
  };
}

/** The origin clients reach the server at: the address, in brackets for IPv6, and the port a trial maps 443 to. */
export function publicOrigin(settings: Pick<Settings, "address" | "publicPort">): string {
  const host = settings.address.kind === "ipv6" ? `[${settings.address.host}]` : settings.address.host;
  return `https://${host}${settings.publicPort === undefined ? "" : `:${settings.publicPort}`}`;
}

/**
 * The origin clients reach the server at, as the crypto core's normalisation writes one (crypto objects spec, rule 363), which the server's proofs name:
 * `publicOrigin`'s, its IPv6 address written as the URL standard serializes one.
 */
export function serverOrigin(settings: Pick<Settings, "address" | "publicPort">): string {
  return new URL(publicOrigin(settings)).origin;
}

/**
 * How a sign-in code reaches the person, which the edge's proofs say: `email` where the backend is given a mail sender (`backendEnvironment`), `printed`
 * where it is given none and prints its codes. The one `settings.mail` decides both, so the two never disagree.
 */
export function signInCode(settings: Pick<Settings, "mail">): "email" | "printed" {
  return settings.mail === undefined ? "printed" : "email";
}

/** The edge's own variables, beside the secrets in its keys files (`secrets.ts`) and production's settings the build carries (`edge-settings.ts`). */
export function edgeEnvironment(settings: Settings): Readonly<Record<string, string>> {
  return {
    SYLO_ENV: settings.runsAs.name,
    BACKEND_URL: settings.runsAs.backendUrl,
    OPENROUTER_API_KEY: settings.openrouterKey,
    ...(settings.dayLimit === undefined ? {} : { SPEND_DAY_USD: settings.dayLimit }),
    ...settings.models,
    ...settings.runsAs.edgeVariables,
    // What the server's proofs state beside its key, which its keys files give the edge (`SERVER_KEY`, `SERVER_KEY_ID`).
    ...(settings.runsAs.identity ? { SERVER_ORIGIN: serverOrigin(settings), SIGN_IN_CODE: signInCode(settings) } : {}),
  };
}

/** The desktop app's window origins, which send an `Origin`; the phones send none. */
const APP_ORIGINS = "tauri://localhost,https://tauri.localhost";

/**
 * The backend's own variables, beside the secrets in its keys file. The front door overwrites `X-Real-IP` with the connection's address on every
 * request, and the backend listens on loopback alone, so that header is the requester's address.
 */
export function backendEnvironment(settings: Settings): Readonly<Record<string, string>> {
  const env: Record<string, string> = {
    SYLO_ENV: settings.runsAs.name,
    HOST: "127.0.0.1",
    PORT: String(PORTS.backend),
    PUBLIC_ORIGIN: publicOrigin(settings),
    EDGE_URL: `http://127.0.0.1:${PORTS.edge}`,
    APP_ORIGINS,
    ALLOWED_EMAILS: settings.allowedEmails,
    BLOB_DIR: VOLUME.blobs,
    CLIENT_ADDRESS_HEADER: "x-real-ip",
  };
  if (settings.database.kind === "own") {
    env.DATABASE_URL = settings.database.url;
    env.DATABASE_TLS = settings.database.tls;
  } else {
    env.DATABASE_TLS = "off";
  }
  if (settings.mail !== undefined) {
    env.CLOUDFLARE_EMAIL_TOKEN = settings.mail.token;
    env.CLOUDFLARE_ACCOUNT_ID = settings.mail.account;
    env.EMAIL_FROM = settings.mail.from;
  }
  const all = Object.entries({ ...env, ...settings.runsAs.backendVariables });
  return Object.fromEntries(all.filter((entry): entry is [string, string] => entry[1] !== undefined));
}

/** The inside database's URL, by its unix socket's folder, for the role the first start makes. */
export function insideDatabaseUrl(password: string): string {
  if (!/^[0-9a-f]{32,128}$/.test(password)) {
    throw new Error("the inside database's password is hex");
  }
  return `postgres://sylo:${password}@${encodeURIComponent(RUNTIME.postgresSocket)}/sylo`;
}

/** The day's ceiling as the edge will hold it, dollars and calls, for the start's banner, never repeating a value it can't read. */
function dayLimitSaid(value: string | undefined): string {
  if (value === NO_DAY_LIMIT) {
    return "off: no ceiling";
  }
  const readable = value !== undefined && DOLLARS.test(value) && Number.isFinite(Number(value)) && Number(value) > 0;
  const dollars = readable ? value : DEFAULT_DAY_LIMIT_USD;
  let note = "";
  if (!readable) {
    note = value === undefined ? " (the default)" : " (SYLO_DAY_LIMIT_USD could not be read)";
  }
  // The edge's rounding: float dust never takes a call off, and a ceiling above nothing allows one call at least.
  const calls = Math.max(1, Math.round(Number(dollars) * DAY_CALLS_PER_USD));
  return `${dollars} dollars per account${note}; also ${COUNT.format(DAY_CALLS_PER_USD)} paid calls per dollar (${COUNT.format(calls)}), whichever comes first`;
}

/** How people sign in, for the start's banner: where the first sign-in code will appear. */
function signInWay(settings: Settings): string {
  return settings.mail === undefined ? settings.runsAs.signIn : "by a code emailed from EMAIL_FROM";
}

/** Which model each of the two is, and whose choice: the person's, or the one the image carries (`carried`, production's settings). */
function modelsSaid(settings: Settings, carried: Readonly<Record<string, string>>): string {
  const said = (variable: ModelVariable): string => {
    const own = settings.models[variable];
    return own === undefined ? `${carried[variable] ?? "the edge's default"} (the image's)` : `${own} (yours)`;
  };
  return `turns ${said("MODEL_ID")}, background ${said("BACKGROUND_MODEL_ID")}`;
}

/** What the image tells the banner beside the person's settings. */
export interface BannerImage {
  /** Production's settings the image carries (`edge-settings.ts`), whose models the banner names where the person named none. */
  readonly carried?: Readonly<Record<string, string>>;
  /** The image's release, as its build was told: the one its proofs and its backend name. */
  readonly release?: string;
  /** The server's identity key's fingerprint, which the app shows when the server is set up: public, printed at every start to compare. */
  readonly fingerprint?: string;
}

/** What the start prints once every process is up: what is known about the server now, and nothing secret. */
export function banner(settings: Settings, image: BannerImage = {}): readonly string[] {
  const { carried = {}, release, fingerprint } = image;
  const signIn = signInWay(settings);
  return [
    "Sylo server",
    `  address      ${publicOrigin(settings)}`,
    ...(fingerprint === undefined ? [] : [`  fingerprint  ${fingerprint}  (your app shows the same when you set this server up; it is not a secret)`]),
    ...(release === undefined ? [] : [`  release      ${release}`]),
    `  deployment   ${settings.runsAs.said}`,
    `  sign-in      ${signIn}; ${settings.allowedCount} address${settings.allowedCount === 1 ? "" : "es"} allowed`,
    `  database     ${settings.database.kind === "inside" ? "inside the image" : "your own (DATABASE_URL)"}`,
    `  day limit    ${dayLimitSaid(settings.dayLimit)}`,
    `  models       ${modelsSaid(settings, carried)}`,
    `  certificate  ${settings.certificates.kind === "internal" ? "Caddy's own authority (a trial)" : settings.certificates.directory}`,
  ];
}
