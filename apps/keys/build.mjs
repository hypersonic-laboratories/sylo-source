// Builds the key page into dist/, which the Worker serves through its assets binding (wrangler.jsonc, src/main.ts):
//
// - core.<hash>.wasm, the crypto core's key page module (sylo_crypto_key_page.wasm: the release module with the calls a key page makes for a
//   browser's chats), as the package builds it (or `--wasm <file>`; handed the Workers' module with the key page's beside it, the key page's);
// - page.<hash>.js, the page's script (src/page/boot.ts) bundled whole, with the deployment's origins, the module's path and SRI hash and the
//   page's styles (src/page/page.css) written in, so the script fetches the module checked against it and adopts the styles as a constructed
//   stylesheet (the content policy allows no inline style, and the signed release stays four files, each named by its hash);
// - index.html, the page, naming the script with its SRI hash (the Worker serves the same page at /ceremony);
// - sw.js, the service worker that serves the page only from a release a pinned key signed (src/sw/), when the build pins release keys:
//   `--release-keys <file>`, or keys/<env>.json when it exists (SIGNING.md). A build that pins none has no service worker. A production build
//   pins keys/production.json and no other file, and is refused until that file exists, names production and shares no key with another's;
// - release.json, every file's path and SHA-256: what the release tool signs, at a sequence number, as manifest.json (SIGNING.md).
//
// Each name carries the start of the file's SHA-256, so a file never changes under its name. The build is deterministic: the same sources, module
// and choice of deployment make the same bytes.
//
// `--env production` builds for the spec's own origins (src/config.ts); `--env staging` adds `--api <origin>`, the backend's address (a host the
// app's own staging build is given, never typed in the repository); `--env preview|local` takes `--key-page`, `--app`, `--api` and `--edge`
// (and a preview build may add `--core-env staging`, for an environment that runs as staging).
// Nothing is built without `--env`: a build that guessed would answer the wrong app.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readOrigins } from "./src/config.ts";
import { securityHeaders } from "./src/headers.ts";
import { pinnedKeys, productionPins } from "./src/release/sign.ts";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    env: { type: "string" },
    "key-page": { type: "string" },
    app: { type: "string" },
    api: { type: "string" },
    edge: { type: "string" },
    wasm: { type: "string" },
    out: { type: "string" },
    "release-keys": { type: "string" },
    "core-env": { type: "string" },
  },
});

function refuse(message) {
  // biome-ignore lint/suspicious/noConsole: a build tool says why it refused.
  console.error(message);
  process.exit(2);
}

const environment = values.env;
if (!["production", "staging", "preview", "local"].includes(environment)) {
  // biome-ignore lint/security/noSecrets: the build's usage line.
  refuse("Say which deployment this build is for: --env production|staging|preview|local");
}
if (
  (environment === "production" || environment === "staging") &&
  (values["key-page"] !== undefined || values.app !== undefined || values.edge !== undefined)
) {
  refuse(`--env ${environment} takes the spec's own origins: drop --key-page, --app and --edge`);
}
if (environment === "production" && values.api !== undefined) {
  refuse("--env production takes the spec's own backend: drop --api");
}
// A pins file given by hand could be any environment's: production's page would then take releases signed for that one.
if (environment === "production" && values["release-keys"] !== undefined) {
  refuse("--env production pins keys/production.json, the committed pin, and no other file: drop --release-keys");
}
// A preview build for an environment that runs as staging (a personal dev one) says so: the crypto core's pairing codes bind the environment's name, so
// a core that served "preview" next to a phone that serves "staging" would have every join code refused as a wrong code.
if (values["core-env"] !== undefined && (values["core-env"] !== "staging" || environment !== "preview")) {
  refuse("--core-env takes only staging, with --env preview");
}
const origins = readOrigins({
  ENVIRONMENT: environment,
  KEY_PAGE_ORIGIN: values["key-page"],
  APP_ORIGIN: values.app,
  API_ORIGIN: values.api,
  EDGE_ORIGIN: values.edge,
});
if (origins === undefined) {
  refuse(
    environment === "staging"
      ? "--env staging needs --api, the backend's https origin"
      : `--env ${environment} needs --key-page, --app, --api and --edge (https, or http://localhost with a port for local; the key page and the app differ)`,
  );
}

const wasmPath = values.wasm ?? fileURLToPath(import.meta.resolve("@sylo/crypto/sylo_crypto_key_page.wasm"));
let wasm;
try {
  wasm = readFileSync(wasmPath);
} catch {
  refuse(`No crypto core module at ${wasmPath}: build it first (crypto/README.md), or name one with --wasm`);
}
if (wasm.length < 8 || wasm.readUInt32BE(0) !== 0x0061736d) {
  refuse(`${wasmPath} isn't a WebAssembly module`);
}

// The calls a key page makes with a web device's talk handle and its store of chats (the client protocol's rule 1176), by the names the
// module's dispatcher holds: the key page's module has each, and the Workers' release module (sylo_crypto.wasm) none
// (crypto/wasm/test/node/release.test.ts pins both).
const KEY_PAGE_CALLS = [
  "talk.open_key_set",
  "talk.make_key_set",
  "talk.open_invite",
  "talk.open_message",
  "talk.seal_message",
  "talk.open_group_name",
  "talk.open_member_name",
  "talk.make_removal",
  "talk.make_entries",
  "talk.make_alert",
  "talk.make_group_alert",
  "web_device.seal_chats",
  "web_device.open_chats",
];
const hasKeyPageCalls = (bytes) => KEY_PAGE_CALLS.every((name) => bytes.includes(name));
// A build named the Workers' release module where the key page's sits beside it, as the deploy's build of crypto/wasm/dist/wasm does when
// it passes sylo_crypto.wasm: that module has no chats, so the page is built with the key page's instead, which the signer builds too.
const keyPagePath = join(dirname(resolve(wasmPath)), "sylo_crypto_key_page.wasm");
if (!hasKeyPageCalls(wasm) && resolve(wasmPath) !== keyPagePath && existsSync(keyPagePath)) {
  const keyPage = readFileSync(keyPagePath);
  if (!hasKeyPageCalls(keyPage)) {
    refuse(`${keyPagePath} lacks the key page's calls for a browser's chats: build it again (crypto/README.md)`);
  }
  process.stdout.write(`${wasmPath} has none of the key page's calls for a browser's chats; building with ${keyPagePath}\n`);
  wasm = keyPage;
}

// The release keys the service worker pins: none means no service worker, as for a deployment until its key is made (SIGNING.md).
const pinsFile = values["release-keys"] ?? join(here, "keys", `${environment}.json`);
let releaseKeys;
if (environment === "production") {
  // An unsigned page joins nothing and looks deployed, so production is never built as one: its build waits for its own key.
  try {
    releaseKeys = productionPins(join(here, "keys"));
  } catch (error) {
    refuse(`--env production is not built: ${error instanceof Error ? error.message : String(error)}`);
  }
} else if (values["release-keys"] !== undefined || existsSync(pinsFile)) {
  try {
    releaseKeys = pinnedKeys(pinsFile);
  } catch (error) {
    refuse(error instanceof Error ? error.message : String(error));
  }
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const integrity = (bytes) => `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
const named = (stem, extension, bytes) => `${stem}.${sha256(bytes).slice(0, 16)}.${extension}`;

// esbuild is this package's own devDependency, an exact version the lockfile pins: the bytes a signed release names come from that bundler
// and no other, and nothing in the environment can swap it.
const { build } = await import("esbuild");

// `@sylo/protocol` declares itself free of side effects, which is true of everything but its jitless switch: that import exists only to run, so the
// bundle keeps it, or the schemas would compile with `new Function` and the page's policy would report a violation on every load.
const keepJitless = {
  name: "keep-jitless",
  setup(builder) {
    builder.onResolve({ filter: /^@sylo\/protocol\/jitless$/ }, async (args) => {
      if (args.pluginData === "inner") {
        return undefined;
      }
      const resolved = await builder.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, pluginData: "inner" });
      return resolved.errors.length > 0 ? resolved : { ...resolved, sideEffects: true };
    });
  },
};

const bundle = async (entry, define) => {
  const result = await build({
    entryPoints: [join(here, entry)],
    absWorkingDir: here,
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    conditions: ["@sylo/source"],
    minify: true,
    legalComments: "none",
    charset: "utf8",
    logLevel: "warning",
    plugins: [keepJitless],
    define,
  });
  return Buffer.from(result.outputFiles[0].contents);
};

const core = named("core", "wasm", wasm);
const keysBuild = {
  environment,
  ...(values["core-env"] === undefined ? {} : { coreEnvironment: values["core-env"] }),
  ...origins,
  core: { path: `/${core}`, integrity: integrity(wasm) },
  serviceWorker: releaseKeys !== undefined,
};
const style = readFileSync(join(here, "src/page/page.css"), "utf8");
// biome-ignore lint/style/useNamingConvention: the globals the page reads its build and its styles from.
const script = await bundle("src/page/boot.ts", { __SYLO_KEYS__: JSON.stringify(keysBuild), __SYLO_KEYS_CSS__: JSON.stringify(style) });
const page = named("page", "js", script);
const html = Buffer.from(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sylo keys</title>
<script src="/${page}" integrity="${integrity(script)}" defer></script>
</head>
<body></body>
</html>
`);

const files = { "index.html": html, [page]: script, [core]: wasm };
if (releaseKeys !== undefined) {
  const keeper = { deployment: { environment, keyPage: origins.keyPage, app: origins.app }, keys: releaseKeys, headers: securityHeaders(origins) };
  // biome-ignore lint/style/useNamingConvention: the global the service worker reads its build from.
  files["sw.js"] = await bundle("src/sw/worker.ts", { __SYLO_KEYS_SW__: JSON.stringify(keeper) });
}
const release = {
  environment,
  keyPage: origins.keyPage,
  app: origins.app,
  files: Object.entries(files).map(([name, bytes]) => ({ path: name === "index.html" ? "/" : `/${name}`, sha256: sha256(bytes) })),
};

const out = resolve(values.out ?? join(here, "dist"));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const [name, bytes] of Object.entries(files)) {
  writeFileSync(join(out, name), bytes);
}
writeFileSync(join(out, "release.json"), `${JSON.stringify(release, null, 2)}\n`);
