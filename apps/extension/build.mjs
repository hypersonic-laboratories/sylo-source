// Builds the extension into dist/: the service worker bundled from the box's own driver, the extension's own pages (the popup), the manifest, and the crypto core's module.
// `--self-reload` is for an unpacked development or staging build that something keeps current on disk: the build also writes `build.json` (an id of
// everything the build is made of, which the service worker compares with its own), and the worker reloads itself when the id on disk changes. A build
// without it carries none of that: no alarm, no build file, no permission for either.
// `--dev-link <file>` adds a link to a local stack for development; a release build carries none. `--env local|staging|production` (required: a build without it is refused) says whose edge and
// backend the build pairs with (the environment's own addresses unless `--edge` or `--api` say otherwise; staging names no backend, so a staging build needs `--api`), and `--link-host` the host a QR names (the environment's own link host unless it says another; a local build has none and shows its code alone).
// A production build pairs with production's own addresses and takes none of the development options: no other `--edge`, `--api` or `--link-host`, no `--dev-link`, `--details` or `--name`. `--store` is for the Chrome Web Store's zip alone: the build asks for no host permission (the backend answers the store item's origin with CORS), and it is refused for a local build, an address on this machine, or a `--dev-link`. `--details` is for a development build: its popup also says which backend and account the link joined.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { appOrigins, connectableMatches, refusedOrigins } from "./src/app-origins.ts";
import { buildHosts } from "./src/build-hosts.ts";

const here = dirname(fileURLToPath(import.meta.url));
const ENVIRONMENTS = ["local", "staging", "production"];
const BUILD_FILE = "build.json";
const { values } = parseArgs({
  options: {
    "dev-link": { type: "string" },
    wasm: { type: "string" },
    out: { type: "string" },
    env: { type: "string" },
    edge: { type: "string" },
    api: { type: "string" },
    "link-host": { type: "string" },
    details: { type: "boolean" },
    store: { type: "boolean" },
    name: { type: "string" },
    "self-reload": { type: "boolean" },
  },
});
// Whose backend and edge this build pairs with is always said, never assumed: a build that forgot it would pair with this machine's loopback and
// carry its host permissions. Nothing is built without it.
if (values.env === undefined || !ENVIRONMENTS.includes(values.env)) {
  // biome-ignore lint/suspicious/noConsole: a build tool says why it refused.
  console.error(`Say whose backend this build pairs with: --env ${ENVIRONMENTS.join("|")}`);
  process.exit(2);
}
// A production build is the released one: nothing a development build is given may point it elsewhere or add to what it shows.
const DEVELOPMENT_ONLY = ["dev-link", "link-host", "details", "name"];
const refused = values.env === "production" ? DEVELOPMENT_ONLY.filter((option) => values[option] !== undefined) : [];
if (refused.length > 0) {
  // biome-ignore lint/suspicious/noConsole: a build tool says why it refused.
  console.error(`A production build takes no ${refused.map((option) => `--${option}`).join(", ")}`);
  process.exit(2);
}
// A store build reaches people: a link file in it would add an edge and a backend a kept link may name beside the build's own.
if (values.store === true && values["dev-link"] !== undefined) {
  // biome-ignore lint/suspicious/noConsole: a build tool says why it refused.
  console.error("A store build takes no --dev-link");
  process.exit(2);
}
const choice = {
  env: values.env,
  ...(values.edge === undefined ? {} : { edgeUrl: values.edge }),
  ...(values.api === undefined ? {} : { apiUrl: values.api }),
  ...(values["link-host"] === undefined ? {} : { linkHost: values["link-host"] }),
  ...(values.details === true ? { details: true } : {}),
};
// The hosts the worker may call (none for a `--store` build, which the Web Store reviews without hosts), which also checks the addresses: a staging build must be told its backend (build-hosts.ts).
let hosts;
try {
  hosts = buildHosts(choice, values.store === true);
} catch (error) {
  // biome-ignore lint/suspicious/noConsole: a build tool says why it refused.
  console.error(`--edge or --api: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
const origins = appOrigins(choice, values.store === true);
// The app and key page origins Sylo's own tabs refuse (the browser-box spec, change `no-sylo-origins`), written into the worker.
const syloOrigins = refusedOrigins(choice, values.store === true);
// The name Chrome shows on the extension's debugging bar ("<name> started debugging this browser"). Chrome closes a bar whose text equals another's
// on the same tab, and reports that to the extension as the person's Cancel (the bar's only button), so no two debugging extensions in one Chrome may
// share a name. The name is the environment's, store build or not: production's "Sylo", staging's "Sylo Staging" (its store item's build and its
// unpacked copy alike, so those two never go in one Chrome profile), a local one "Sylo Dev".
// `--name "Sylo Dev"` is for a build that pairs with the dev environment (a staging-kind build with the dev backend and edge) and loads in the same Chrome as the staging one;
// only the names the desktop app's host list knows (browser_manifest.rs) are taken.
if (values.name !== undefined && (values.store === true || !["Sylo Dev", "Sylo Staging"].includes(values.name))) {
  // biome-ignore lint/suspicious/noConsole: a build tool says why it refused.
  console.error('--name is "Sylo Dev" or "Sylo Staging", and never with --store');
  process.exit(2);
}
// The desktop app's test reads the names from this one line: every name the build can emit stays on it.
const extensionName = values.name ?? { local: "Sylo Dev", staging: "Sylo Staging", production: "Sylo" }[values.env];
// esbuild is the workspace's through wrangler; naming it as this package's own dependency is a change of its own.
// biome-ignore lint/style/noProcessEnv: a build tool run by hand names where its bundler is.
const { build } = await import(process.env.SYLO_ESBUILD ?? "esbuild");

const out = resolve(values.out ?? join(here, "dist"));
const root = resolve(here, "../..");
const entryPoints = {
  background: join(here, "src/background.ts"),
  popup: join(here, "src/popup.ts"),
};
const selfReload = values["self-reload"] === true;
const wasmBytes = values.wasm === undefined ? undefined : readFileSync(values.wasm);
const sha256 = (...parts) => {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
  }
  return hash.digest("hex");
};
// The pairing code the extension shares with the app writes its words with the translation macros, which the app's bundle turns into calls through Babel
// (apps/app/test-support/lingui-macro.ts does the same for its tests): the extension's does the same on each file, with the app's own Babel and plugin, and
// its `@/i18n` is the app's own translation runtime.
const fromApp = createRequire(join(here, "../app/package.json"));
const macros = {
  name: "sylo:lingui-macro",
  setup(esbuild) {
    esbuild.onLoad({ filter: /\.[cm]?tsx?$/ }, (args) => {
      const code = readFileSync(args.path, "utf8");
      if (args.path.includes("/node_modules/") || !/@lingui\/(core|react)\/macro/.test(code)) {
        return undefined;
      }
      const macro = fromApp("@babel/core").transformSync(code, {
        filename: args.path,
        babelrc: false,
        configFile: false,
        parserOpts: { plugins: ["typescript", "jsx"] },
        plugins: [
          [
            fromApp("@lingui/babel-plugin-lingui-macro"),
            {
              linguiConfig: {
                macro: { corePackage: ["@lingui/macro", "@lingui/core/macro"], jsxPackage: ["@lingui/macro", "@lingui/react/macro"] },
                // biome-ignore lint/style/useNamingConvention: the plugin names the runtime component by its name, Trans
                runtimeConfigModule: { i18n: ["@/i18n", "i18n"], useLingui: ["@lingui/react", "useLingui"], Trans: ["@lingui/react", "Trans"] },
              },
            },
          ],
        ],
      });
      return { contents: macro.code, loader: args.path.endsWith("x") ? "tsx" : "ts" };
    });
  },
};
// The bundles are written for the oldest Chrome the manifest takes. A method they call that an older Chrome lacks raises the manifest's minimum (`URL.parse`
// is Chrome 126's, and the bundles call it): build.test.ts holds the two together.
const minimumChrome = JSON.parse(readFileSync(join(here, "manifest.json"), "utf8")).minimum_chrome_version;
// The globals the extension reads its build from: its choice, the self-reload's (`reloadChoice`, the text of its value), its app origins, and the app and key page
// origins its tabs refuse.
const defines = (reloadChoice) =>
  Object.fromEntries([
    ["__SYLO_BUILD__", JSON.stringify(choice)],
    ["__SYLO_SELF_RELOAD__", reloadChoice],
    ["__SYLO_APP_ORIGINS__", JSON.stringify(origins)],
    ["__SYLO_REFUSED_ORIGINS__", JSON.stringify(syloOrigins)],
  ]);
const options = (extra) => ({
  entryPoints,
  absWorkingDir: here,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: `chrome${minimumChrome}`,
  conditions: ["@sylo/source"],
  plugins: [macros],
  alias: {
    "node:timers/promises": join(here, "src/shims/timers.ts"),
    "@sylo/crypto/node": join(here, "src/shims/crypto-node.ts"),
    "@/i18n": join(here, "../app/src/i18n/index.ts"),
  },
  logLevel: "warning",
  ...extra,
});
// The build's id says what the build is made of, not when or from which commit it was made: the build environment, the manifest, every file the bundles
// take in (by path from the repository's root and content) and the crypto module. A commit that changes none of them leaves the id as it was, so
// a copy kept current on disk reloads only when something it runs has changed.
let selfReloadChoice = "undefined";
let buildId;
if (selfReload) {
  const probe = await build(
    options({
      outdir: out,
      write: false,
      metafile: true,
      define: defines("undefined"),
    }),
  );
  const inputs = Object.keys(probe.metafile.inputs)
    .filter((input) => !input.startsWith("<"))
    .sort();
  const parts = [
    JSON.stringify(choice),
    JSON.stringify(origins),
    JSON.stringify(syloOrigins),
    extensionName,
    readFileSync(join(here, "manifest.json")),
    wasmBytes ?? "",
  ];
  for (const input of inputs) {
    const path = resolve(here, input);
    // A package from the store is named by where it sits in node_modules (its version is in the path), wherever the checkout keeps that folder. Anything of
    // the workspace's own must be inside this checkout: a workspace link that leads out of it would build another checkout's code.
    const store = path.indexOf("/node_modules/");
    const name = store >= 0 ? path.slice(store + 1) : relative(root, path);
    if (name.startsWith("..")) {
      throw new Error(`${path} is outside this checkout (${root}): a workspace package resolved to another checkout`);
    }
    parts.push(name, readFileSync(path));
  }
  buildId = sha256(...parts).slice(0, 24);
  selfReloadChoice = JSON.stringify({ id: buildId });
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build(
  options({
    outdir: out,
    define: defines(selfReloadChoice),
  }),
);
for (const file of ["popup.html", "popup.css"]) {
  copyFileSync(join(here, file), join(out, file));
}
// The page a fresh install opens when no Sylo app on this computer takes the pairing: the popup's own, in a tab.
copyFileSync(join(here, "welcome.html"), join(out, "welcome.html"));
// The icons the manifest names, at every size the toolbar, the extensions page and the store ask for. They sit beside everything else: a build is one
// flat folder, because a copy kept current on disk is swapped into place file by file, and a manifest naming a file in a subfolder the swap left behind
// fails Chrome's reload with an app-wide "Failed to load extension" alert that stalls the whole browser until someone clicks it away.
for (const size of [16, 32, 48, 128]) {
  copyFileSync(join(here, "icons", `icon-${size}.png`), join(out, `icon-${size}.png`));
}
const manifest = JSON.parse(readFileSync(join(here, "manifest.json"), "utf8"));
manifest.name = extensionName;
// The web app origins that may ask which computer this is (where.ts).
manifest.externally_connectable = { matches: connectableMatches(origins) };
if (hosts.length > 0) {
  manifest.host_permissions = [...(manifest.host_permissions ?? []), ...hosts];
}
if (selfReload) {
  // The alarm that checks the build file is the one reason a build asks for this permission.
  manifest.permissions = [...(manifest.permissions ?? []), "alarms"];
}
writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
if (values.wasm !== undefined) {
  copyFileSync(values.wasm, join(out, "sylo_crypto.wasm"));
}
if (values["dev-link"] !== undefined) {
  copyFileSync(values["dev-link"], join(out, "dev-link.json"));
}
if (selfReload) {
  // Written last: a worker that reads a new id finds everything the build is made of already in place.
  let commit = "unknown";
  try {
    commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: here, encoding: "utf8" }).trim();
  } catch {
    // Not built from a checkout: the id still says what the build is made of.
  }
  writeFileSync(
    join(out, BUILD_FILE),
    `${JSON.stringify({ id: buildId, commit, wasm: wasmBytes === undefined ? null : sha256(wasmBytes).slice(0, 24) }, null, 2)}\n`,
  );
}
