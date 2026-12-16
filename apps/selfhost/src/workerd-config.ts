// The workerd configuration a server runs the cloud's edge with (workerd's own `workerd.capnp` schema): the edge's Worker as the cloud deploys
// it, every account's object in one SQLite folder on the volume, and outbound requests to public addresses alone, beside the backend. Written at
// each start from the bundle's description (`build.ts`): production's carried settings as text, and a binding from the environment for each
// variable the start sets and no other, as workerd binds an unset `fromEnvironment` variable as null, which the edge reads as set.

/** One module of the edge's bundle, as the build wrote it beside its description. */
export interface EdgeModule {
  /** Its name, which is also its file's, relative to the configuration's folder. */
  readonly name: string;
  readonly type: "esModule" | "wasm" | "text" | "data";
}

/** What the build wrote about the bundle (`bundle.json`), which a start reads to write the configuration. */
export interface BundleDescription {
  /** The bundle's modules, its entry first. */
  readonly modules: readonly EdgeModule[];
  /** The edge's compatibility settings, from its wrangler.jsonc at build time. */
  readonly compatibilityDate: string;
  readonly compatibilityFlags: readonly string[];
  /** Production's settings the server carries (`edge-settings.ts`). */
  readonly settings: Readonly<Record<string, string>>;
  /** The home's picture engine beside the bundle (apps/home's `buildImageSandbox`): its code and the library's module, by file name. */
  readonly imageSandbox: { readonly code: string; readonly wasm: string };
  /** The image's release, as its build was told (`build.ts --release`): the edge's `SYLO_RELEASE`, which its proofs name. */
  readonly release: string;
}

export interface EdgeConfigInput {
  readonly bundle: BundleDescription;
  /** The variables the start sets in workerd's environment, each bound by name; one of a carried setting's name replaces that setting (a model the person named). */
  readonly environment: readonly string[];
  /** The binding the edge reaches the backend by, a workerd `external` service whose address the command line gives. */
  readonly backendBinding: string;
  /** The edge's outbound network, as workerd's `allow` takes it: the deployment's (`deployment.ts`). */
  readonly outbound: readonly string[];
}

/** The names the configuration's services and socket go by, which `edgeArgs` gives the command line. */
export const SERVICES = { worker: "edge", objects: "objects", internet: "internet", cache: "cache", backend: "backend", socket: "http" } as const;

/**
 * The one object class a server serves, with the binding the edge names it by and the key its ids and storage derive from. The key never
 * changes: a new one would leave every account's storage behind under the old one. Production binds no news pool, and neither does a server.
 */
export const SYLO_CLASS = { name: "Sylo", binding: "SYLO", key: "sylo-server-sylo-1" } as const;

/**
 * The Cache API's service: every lookup a miss and every write dropped. workerd has no cache of its own, and without a service `caches.default`
 * throws (the site-icon route answered 500), where the cloud's colo cache answers.
 */
const NO_CACHE = "export default { fetch(request) { return new Response(null, { status: request.method === 'GET' ? 504 : 204 }); } };";

const MODULE_NAME = /^[A-Za-z0-9_.-]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FLAG = /^[a-z0-9_]+$/;
const VARIABLE = /^[A-Z][A-Z0-9_]*$/;
/** A release as the image's build names one: a version or a commit, 1 to 64 characters a server proof's `release` takes as they are. */
export const RELEASE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
/** A network workerd's `allow` names: its public internet, or an address range. */
const NETWORK = /^(?:public|[0-9a-f.:]+\/\d{1,3})$/;

/** Text as a Cap'n Proto string literal, refusing what the inputs here never hold, so nothing written into the file can end a string. */
function text(value: string): string {
  if (/["\\\n\r\0]/.test(value)) {
    throw new Error("a configuration value with a quote, a backslash or a line break");
  }
  return `"${value}"`;
}

/** The server's `config.capnp`, in workerd's text format. */
export function edgeConfig(input: EdgeConfigInput): string {
  const { bundle } = input;
  const [entry] = bundle.modules;
  if (entry?.type !== "esModule") {
    throw new Error("the bundle's entry is an ES module, first");
  }
  const files = [...bundle.modules.map((module) => module.name), bundle.imageSandbox.code, bundle.imageSandbox.wasm];
  if (files.some((file) => !MODULE_NAME.test(file) || file.startsWith("."))) {
    throw new Error("a module name that isn't a plain file name");
  }
  if (!DATE.test(bundle.compatibilityDate) || bundle.compatibilityFlags.some((flag) => !FLAG.test(flag))) {
    throw new Error("compatibility settings that aren't a date and flag names");
  }
  const settingNames = Object.keys(bundle.settings).filter((name) => !input.environment.includes(name));
  const binding = input.backendBinding;
  if (!RELEASE.test(bundle.release)) {
    throw new Error("a release that isn't 1 to 64 letters, digits and . _ + -");
  }
  const names = [...settingNames, ...input.environment, "HOME_IMAGE_SANDBOX", "HOME_IMAGE_WASM", "SYLO_RELEASE", binding];
  if (names.some((name) => !VARIABLE.test(name)) || new Set(names).size !== names.length) {
    throw new Error("a variable's name that isn't one, or a variable bound twice");
  }
  const modules = bundle.modules.map((module) => `(name = ${text(module.name)}, ${module.type} = embed ${text(module.name)})`).join(",\n    ");
  const flags = bundle.compatibilityFlags.map(text).join(", ");
  const settings = settingNames.map((name) => `\n    (name = ${text(name)}, text = ${text(bundle.settings[name] ?? "")}),`).join("");
  const fromEnvironment = input.environment.map((name) => `\n    (name = ${text(name)}, fromEnvironment = ${text(name)}),`).join("");
  if (input.outbound.some((network) => !NETWORK.test(network))) {
    throw new Error("an outbound network that isn't one workerd names");
  }
  const allow = input.outbound.map(text).join(", ");
  const engine = `\n    (name = "HOME_IMAGE_SANDBOX", text = embed ${text(bundle.imageSandbox.code)}),\n    (name = "HOME_IMAGE_WASM", data = embed ${text(bundle.imageSandbox.wasm)}),`;
  const release = `\n    (name = "SYLO_RELEASE", text = ${text(bundle.release)}),`;
  const s = SERVICES;
  return `# A Sylo server's edge: the cloud's edge Worker on workerd (apps/selfhost). Written at each start; nothing in it is secret.
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = ${text(s.worker)}, worker = .edge),
    # Every account's objects, in the folder workerd's command line names with --directory-path, on the server's volume.
    (name = ${text(s.objects)}, disk = (writable = true)),
    (name = ${text(s.cache)}, worker = (modules = [(name = "cache.js", esModule = ${text(NO_CACHE)})], compatibilityDate = ${text(bundle.compatibilityDate)})),
    # Public addresses, checked on the address a name resolves to; the system's roots, which workerd reads on Linux.
    (name = ${text(s.internet)}, network = (allow = [${allow}], tlsOptions = (trustBrowserCas = true))),
    # The backend in the same container, at the loopback port the command line names with --external-addr.
    (name = ${text(s.backend)}, external = (http = ())),
  ],
  sockets = [(name = ${text(s.socket)}, http = (), service = ${text(s.worker)})],
);

const edge :Workerd.Worker = (
  modules = [
    ${modules}
  ],
  compatibilityDate = ${text(bundle.compatibilityDate)},
  compatibilityFlags = [${flags}],
  durableObjectNamespaces = [
    (className = ${text(SYLO_CLASS.name)}, uniqueKey = ${text(SYLO_CLASS.key)}, enableSql = true),
  ],
  durableObjectStorage = (localDisk = ${text(s.objects)}),
  globalOutbound = ${text(s.internet)},
  cacheApiOutbound = ${text(s.cache)},
  bindings = [
    (name = ${text(SYLO_CLASS.binding)}, durableObjectNamespace = ${text(SYLO_CLASS.name)}),
    (name = "LOADER", workerLoader = ()),${engine}${release}
    (name = ${text(binding)}, service = ${text(s.backend)}),${settings}${fromEnvironment}
  ],
);
`;
}

/** Where workerd keeps the objects and listens. */
export interface EdgePlaces {
  readonly config: string;
  readonly objects: string;
  /** The address the socket listens on: a loopback port. */
  readonly listen: string;
  /** The backend's loopback address, where the configuration binds the backend as a service. */
  readonly backend: string;
}

/** The arguments to `workerd serve`. `--experimental` is what `localDisk` and the Worker loader need in workerd today. */
export function edgeArgs(places: EdgePlaces): string[] {
  for (const value of [places.config, places.objects, places.listen, places.backend]) {
    if (/[\n\r\0]/.test(value)) {
      throw new Error("a line break in a path or an address");
    }
  }
  const s = SERVICES;
  return [
    "serve",
    "--experimental",
    `--directory-path=${s.objects}=${places.objects}`,
    `--socket-addr=${s.socket}=${places.listen}`,
    `--external-addr=${s.backend}=${places.backend}`,
    places.config,
  ];
}
