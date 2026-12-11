// The workerd configuration a home runs (workerd's own `workerd.capnp` schema): one Worker, your Sylo's class from the edge at the same commit,
// its objects' SQLite in a folder on the computer's disk, its blobs in another, the keeper at its own address, and every other request it makes
// limited to public addresses. The file holds no path, port or secret: the keeper passes the folders, its address and the listening address
// on workerd's command line (`homeArgs`), so the same signed file serves every computer of its system.
import { PRODUCTION_EDGE_ORIGIN, STAGING_EDGE_ORIGIN } from "@sylo/protocol/deployments";

/** One module of the home's bundle, as the build wrote it beside this configuration. */
export interface HomeModule {
  /** Its name, which is also its file's, relative to the configuration's folder: what the bundle's imports name. */
  readonly name: string;
  readonly type: "esModule" | "wasm";
}

export interface HomeConfigInput {
  /** The bundle's modules, its entry first. */
  readonly modules: readonly HomeModule[];
  /** The edge's compatibility settings, copied from its wrangler.jsonc at build time: the home runs the same Worker the same way. */
  readonly compatibilityDate: string;
  readonly compatibilityFlags: readonly string[];
  /** The environment of the account's backend, the app's channel: `staging` or `production` (`local` for development only). */
  readonly environment: "local" | "staging" | "production";
  /**
   * The origin of the edge the tunnel opens to (the home spec, rule 1: the edge the app's build names), `https://` but for a local build's
   * `http://127.0.0.1:<port>`. Absent, a home opens no tunnel.
   */
  readonly edge?: string;
  /** The desktop app's version the bundle is built with, which the tunnel's hello names (the home spec, rule 4). */
  readonly version?: string;
  /**
   * The environment's settings for connecting accounts, copied from the edge's at build time (connectors spec, rule 109; `connectSettings`):
   * plain vars alone, never a secret, which the gateway holds.
   */
  readonly connect?: Readonly<Record<string, string>>;
  /**
   * Root certificates, PEM, the runtime trusts beside what `trustBrowserCas` gives it. Windows' workerd has no CAs of its own and reads the computer's
   * ROOT store, which Windows fills one root at a time for its own clients, so a root it hasn't fetched yet fails, the edge's included on a new computer.
   */
  readonly roots?: readonly string[];
  /** A home for a system whose workerd can't read a folder, Windows's: its blob folder is a volume that never asks to (`diskVolume`'s `unlisted`). */
  readonly unlistedBlobs?: true;
  /** The picture engine's files beside this configuration (`buildImageSandbox`): its code, and the library's module, which the runtime's loader is handed as bytes. */
  readonly imageSandbox?: { readonly code: string; readonly wasm: string };
}

/**
 * The names of the edge's settings a home's build carries for connecting accounts (connectors spec, rule 109): the callback and the two return
 * addresses, each provider's client id, each connector's backend, each of its levels' Composio auth config and the fingerprint of that config's scopes. All are plain vars at the edge.
 */
const CONNECT_SETTING =
  /^(?:CONNECT_CALLBACK_URL|CONNECT_RETURN_WEB|CONNECT_RETURN_NATIVE|CONNECTOR_[A-Z0-9_]+|COMPOSIO_AUTH_[A-Z0-9_]+|COMPOSIO_SCOPES_[A-Z0-9_]+|[A-Z0-9_]+_CLIENT_ID)$/;
/** What no setting of a home's is ever named like, whatever else it matches: a secret, a key or a token is the edge's alone. */
const NEVER_HOME = /SECRET|KEY|TOKEN|PASSWORD|PRIVATE|DSN|CREDENTIAL/;
/** The longest connect setting a home takes: an address or an id. */
const MAX_SETTING_LENGTH = 512;

/** Whether `name` is a setting a home's build may carry for connecting accounts (connectors spec, rule 109). */
export function isConnectSetting(name: string): boolean {
  return CONNECT_SETTING.test(name) && !NEVER_HOME.test(name);
}

/** The connect settings among an environment's vars (connectors spec, rule 109): those `isConnectSetting` names, each a non-empty text. */
export function connectSettings(vars: Readonly<Record<string, unknown>>): Record<string, string> {
  const picked = Object.entries(vars).filter(
    (entry): entry is [string, string] => isConnectSetting(entry[0]) && typeof entry[1] === "string" && entry[1] !== "",
  );
  return Object.fromEntries(picked.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Each environment's edge, as the app's own build for it names it; a local build names its own. */
export const EDGE_ORIGINS: Readonly<Partial<Record<HomeConfigInput["environment"], string>>> = Object.freeze({
  staging: STAGING_EDGE_ORIGIN,
  production: PRODUCTION_EDGE_ORIGIN,
});

/**
 * An edge's origin as a home takes it: `https://` and a host with no port, or a local build's `http://127.0.0.1` with one; else undefined.
 * A production home takes production's edge alone, so its tunnel never opens to another deployment.
 */
export function edgeOrigin(origin: string, environment: HomeConfigInput["environment"]): string | undefined {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return undefined;
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || !["", "/"].includes(url.pathname)) {
    return undefined;
  }
  if (environment === "production" && url.origin !== PRODUCTION_EDGE_ORIGIN) {
    return undefined;
  }
  const secure = url.protocol === "https:" && url.port === "" && /^[a-z0-9.-]+$/.test(url.hostname) && environment !== "local";
  const local = url.protocol === "http:" && url.hostname === "127.0.0.1" && environment === "local";
  return secure || local ? url.origin : undefined;
}

/** The names a home's services and socket go by, which `homeArgs` sets on the command line. */
export const HOME_SERVICES = { worker: "home", objects: "do", blobs: "blobs", keeper: "keeper", internet: "internet", edge: "edge", socket: "http" } as const;

/**
 * The key your Sylo's object ids and its storage folder derive from (workerd names the class's folder by it). It never changes: a new one
 * would leave every home's storage behind under the old one.
 */
export const HOME_OBJECTS_KEY = "sylo-home-objects-v1";

/** The picture engine's two bindings: the one raw data a home's configuration holds, by a file's plain name. */
function imageBindings(sandbox: HomeConfigInput["imageSandbox"]): string {
  if (sandbox === undefined) {
    return "";
  }
  if (!(MODULE_NAME.test(sandbox.code) && MODULE_NAME.test(sandbox.wasm))) {
    throw new Error("a picture engine's file that isn't a plain file name");
  }
  return `\n    (name = "HOME_IMAGE_SANDBOX", text = embed ${text(sandbox.code)}),\n    (name = "HOME_IMAGE_WASM", data = embed ${text(sandbox.wasm)}),`;
}

/**
 * The bindings a home's Worker has (`LOADER` is workerd's own Dynamic Worker loader, which an installed Hub app runs under, the apps spec's rule 17: no
 * Cloudflare account, and no id, so no other binding shares its cache), and no other but its connect settings
 * (`isConnectSetting`): nothing of ours (a service key, a model key, a DSN, a client's secret) is ever among them.
 */
export const HOME_BINDINGS = [
  "SYLO",
  "LOADER",
  "HOME_BLOBS",
  "HOME_KEEPER",
  "HOME_EDGE",
  "SYLO_ENV",
  "HOME_ENVIRONMENT",
  "HOME_EDGE_ORIGIN",
  "HOME_VERSION",
] as const;

const MODULE_NAME = /^[A-Za-z0-9_.-]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FLAG = /^[a-z0-9_]+$/;
/** One certificate in PEM, as `tls.rootCertificates` gives it: nothing that could end a string in the file. */
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+\n-----END CERTIFICATE-----\n?$/;
/** A version as the hello's `runtime` takes it (the home spec's frame table). */
const VERSION = /^[0-9a-z.-]{1,32}$/;

/** Text as a Cap'n Proto string literal, refusing what the inputs here never hold, so nothing written into the file can end a string. */
function text(value: string): string {
  if (/["\\\n\r]/.test(value)) {
    throw new Error("a configuration value with a quote, a backslash or a line break");
  }
  return `"${value}"`;
}

/** A PEM certificate as a Cap'n Proto string literal, its line breaks written as escapes. */
function pem(value: string): string {
  if (!CERTIFICATE.test(value)) {
    throw new Error("a root that isn't one PEM certificate");
  }
  return `"${value.replaceAll("\n", "\\n")}"`;
}

/** What the network services trust: the computer's own list, and `roots` if any, written once in a constant as both services name them. */
function trust(roots: readonly string[]): { readonly tlsOptions: string; readonly rootsConstant: string } {
  if (roots.length === 0) {
    return { tlsOptions: "trustBrowserCas = true", rootsConstant: "" };
  }
  return {
    tlsOptions: "trustBrowserCas = true, trustedCertificates = .roots",
    rootsConstant: `\nconst roots :List(Text) = [\n  ${roots.map(pem).join(",\n  ")},\n];\n`,
  };
}

/** The home's `config.capnp`, in workerd's text format. */
export function homeConfig(input: HomeConfigInput): string {
  const [entry] = input.modules;
  if (entry?.type !== "esModule") {
    throw new Error("the bundle's entry is an ES module, first");
  }
  if (input.modules.some((module) => !MODULE_NAME.test(module.name))) {
    throw new Error("a module name that isn't a plain file name");
  }
  if (!DATE.test(input.compatibilityDate) || input.compatibilityFlags.some((flag) => !FLAG.test(flag))) {
    throw new Error("compatibility settings that aren't a date and flag names");
  }
  const modules = input.modules.map((module) => `(name = ${text(module.name)}, ${module.type} = embed ${text(module.name)})`).join(",\n    ");
  const flags = input.compatibilityFlags.map(text).join(", ");
  const version = input.version ?? "0";
  if (!VERSION.test(version)) {
    throw new Error("a version the hello doesn't take");
  }
  const edge = input.edge === undefined ? undefined : edgeOrigin(input.edge, input.environment);
  if (input.edge !== undefined && edge === undefined) {
    throw new Error("an edge's origin a home doesn't take");
  }
  const connect = Object.entries(input.connect ?? {});
  if (connect.some(([name, value]) => !isConnectSetting(name) || value.length === 0 || value.length > MAX_SETTING_LENGTH)) {
    throw new Error("a setting a home doesn't carry: only the plain connect settings, never a secret, a key or a token");
  }
  const settings = connect.map(([name, value]) => `\n    (name = ${text(name)}, text = ${text(value)}),`).join("");
  const unlisted = input.unlistedBlobs === true ? '\n    (name = "HOME_BLOBS_UNLISTED", text = "1"),' : "";
  const images = imageBindings(input.imageSandbox);
  // A local build's edge is on this computer: its service alone may reach the loopback address, and nothing else of the runtime's may.
  const edgeAllow = input.environment === "local" ? '["public", "local"]' : '["public"]';
  const { tlsOptions, rootsConstant } = trust(input.roots ?? []);
  const s = HOME_SERVICES;
  return `# The home's runtime: your Sylo's Worker on this computer (apps/home). Generated at build time; the keeper passes paths and the address.
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = ${text(s.worker)}, worker = .home),
    # The objects' SQLite and the blobs: folders the keeper names with --directory-path, reached by this Worker alone.
    (name = ${text(s.objects)}, disk = (writable = true)),
    (name = ${text(s.blobs)}, disk = (writable = true)),
    # The keeper's unix socket or loopback port, which it names with --external-addr.
    (name = ${text(s.keeper)}, external = (http = ())),
    # Every other request goes to public addresses only, checked on the address a name resolves to: never this computer, its network or its router.
    (name = ${text(s.internet)}, network = (allow = ["public"], tlsOptions = (${tlsOptions}))),
    # The edge the tunnel opens to (the home spec, rule 1), on its own service so nothing but the tunnel is sent to it this way.
    (name = ${text(s.edge)}, network = (allow = ${edgeAllow}, tlsOptions = (${tlsOptions}))),
  ],
  # One socket, on the loopback address the keeper names with --socket-addr.
  sockets = [(name = ${text(s.socket)}, http = (), service = ${text(s.worker)})],
);
${rootsConstant}
const home :Workerd.Worker = (
  modules = [
    ${modules}
  ],
  compatibilityDate = ${text(input.compatibilityDate)},
  compatibilityFlags = [${flags}],
  durableObjectNamespaces = [(className = "Sylo", uniqueKey = ${text(HOME_OBJECTS_KEY)}, enableSql = true)],
  durableObjectStorage = (localDisk = ${text(s.objects)}),
  globalOutbound = ${text(s.internet)},
  bindings = [
    (name = "SYLO", durableObjectNamespace = "Sylo"),
    (name = "LOADER", workerLoader = ()),
    (name = "HOME_BLOBS", service = ${text(s.blobs)}),
    (name = "HOME_KEEPER", service = ${text(s.keeper)}),
    (name = "HOME_EDGE", service = ${text(s.edge)}),
    (name = "SYLO_ENV", text = "home"),
    (name = "HOME_ENVIRONMENT", text = ${text(input.environment)}),
    (name = "HOME_EDGE_ORIGIN", text = ${text(edge ?? "")}),
    (name = "HOME_VERSION", text = ${text(version)}),${unlisted}${images}${settings}
  ],
);
`;
}

/**
 * How workerd reaches the keeper: its unix socket's path, or a port on 127.0.0.1 for Windows, whose workerd refuses a unix socket or a named pipe
 * the first time it parses one.
 */
export type KeeperAddress = string | { readonly port: number };

/** Where one home's runtime keeps what it keeps and listens, which the keeper decides for the computer it runs on. */
export interface HomePlaces {
  /** The configuration file, beside the bundle's modules. */
  readonly config: string;
  /** The objects' folder (workerd's `localDisk`), which must exist. */
  readonly objects: string;
  /** The blobs' folder, which must exist. */
  readonly blobs: string;
  readonly keeper: KeeperAddress;
  /** The loopback port to listen on; 0 for one the system picks, which workerd reports on `controlFd`. */
  readonly port: number;
  /** A descriptor workerd writes its listening port to, as one JSON line. */
  readonly controlFd?: number;
}

/**
 * An absolute path as either system writes one: `/a`, or Windows's `C:\a` or `C:/a`. Windows's `C:a` and `\a` hang on its current folder and drive,
 * workerd refuses `\\?\C:\a`, and `\\host\a` is a network share, where SQLite's locks don't hold.
 */
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/])/;
const LINE_BREAK = /[\n\r\0]/;

function isPort(port: number, lowest: number): boolean {
  return Number.isInteger(port) && port >= lowest && port <= 65_535;
}

/** The keeper's address as `--external-addr` takes it. A unix socket's path is a POSIX one: no system that writes `C:\` has a workerd that reads `unix:`. */
function keeperAddress(keeper: KeeperAddress): string {
  if (typeof keeper === "string") {
    if (!keeper.startsWith("/") || LINE_BREAK.test(keeper)) {
      throw new Error("a home's paths are absolute");
    }
    return `unix:${keeper}`;
  }
  // Port 0 is for listening: there is nothing at it to connect to.
  if (!isPort(keeper.port, 1)) {
    throw new Error("not a port");
  }
  return `127.0.0.1:${keeper.port}`;
}

/**
 * The arguments to `workerd serve` for a home. `--experimental` is what `localDisk` needs in workerd today. The socket is on 127.0.0.1
 * whatever the caller asks, and a path with a line break is refused, as workerd reads none.
 */
export function homeArgs(places: HomePlaces): string[] {
  if (!isPort(places.port, 0)) {
    throw new Error("not a port");
  }
  for (const path of [places.config, places.objects, places.blobs]) {
    if (!ABSOLUTE_PATH.test(path) || LINE_BREAK.test(path)) {
      throw new Error("a home's paths are absolute");
    }
  }
  const s = HOME_SERVICES;
  return [
    "serve",
    "--experimental",
    `--directory-path=${s.objects}=${places.objects}`,
    `--directory-path=${s.blobs}=${places.blobs}`,
    `--external-addr=${s.keeper}=${keeperAddress(places.keeper)}`,
    `--socket-addr=${s.socket}=127.0.0.1:${places.port}`,
    ...(places.controlFd === undefined ? [] : [`--control-fd=${places.controlFd}`]),
    places.config,
  ];
}
