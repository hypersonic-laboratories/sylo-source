import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as table from "@sylo/protocol/deployments";
import * as devTable from "@sylo/protocol/deployments-dev";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { TABLE_CONSTANT as CONSTANT } from "./oss/own-hosts.ts";
import { classifyPath } from "./oss/paths.ts";

// The deployment table (packages/protocol/src/deployments.ts) is the one place our own addresses are written, and deployments-dev.ts beside it the
// dev environment's. What keeps that true is held here: each module is nothing but literals, every copy that cannot import one says the same, and
// no other source file names one of their hosts.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MODULE = "packages/protocol/src/deployments.ts";
const DEV_MODULE = "packages/protocol/src/deployments-dev.ts";
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8").replaceAll("\r\n", "\n");

/** What holds one table's module: nothing in it but literals, exactly those exported, and each loadable under plain Node by name and by path. */
function heldAsLiterals(path: string, name: string, exported: Readonly<Record<string, string>>): void {
  const lines = read(path)
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("// "));

  // No import, function, object or `let`: nothing in it can pick a deployment, or take an address from anything but its own text.
  it("is nothing but literal constants", () => {
    expect(lines.filter((line) => !CONSTANT.test(line))).toEqual([]);
  });

  it("exports exactly what is written, each name once", () => {
    const written = [...lines.join("\n").matchAll(new RegExp(CONSTANT, "gm"))].map((match) => [match[1], match[2]] as const);
    expect(new Set(written.map(([constant]) => constant)).size).toBe(written.length);
    expect(Object.fromEntries(written)).toEqual({ ...exported });
  });

  // Build scripts run under plain Node with nothing compiled, so the package's default export of this one module is its source: a script
  // that imports it by name gets it with no build and no condition.
  it.each([
    ["the package's name", name],
    ["its path", pathToFileURL(join(ROOT, path)).href],
  ])("loads under plain Node by %s", (_, specifier) => {
    const script = `console.log(JSON.stringify({ ...(await import(${JSON.stringify(specifier)})) }));`;
    const run = spawnSync(process.execPath, ["--input-type=module", "--eval", script], { cwd: join(ROOT, "tools"), encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual({ ...exported });
  });
}

describe("the deployment table's module", () => {
  heldAsLiterals(MODULE, "@sylo/protocol/deployments", table);

  it("names only our own staging and production hosts", () => {
    const ours = /^(?:(?:https|wss):\/\/)?(?:edge|keys|app|app-api|link|hub|review|admin)(?:\.staging)?\.sylo\.im(?:\/[a-z]+)?$/;
    for (const [name, value] of Object.entries(table)) {
      expect(value, name).toMatch(ours);
      expect(name, name).toMatch(/^(?:STAGING|PRODUCTION)_/);
      expect(value.includes(".staging."), name).toBe(name.startsWith("STAGING_"));
    }
  });

  it("agrees with itself", () => {
    expect(table.STAGING_EDGE_ORIGIN).toBe(`https://${table.STAGING_EDGE_HOST}`);
    expect(table.STAGING_EDGE_CONNECT).toBe(`wss://${table.STAGING_EDGE_HOST}/connect`);
    expect(table.STAGING_KEY_PAGE).toBe(`https://${table.STAGING_PASSKEY_DOMAIN}`);
    expect(table.STAGING_APP_ORIGIN).toBe(`https://${table.STAGING_APP_HOST}`);
    expect(table.STAGING_DOWNLOAD_PAGE).toBe(`https://${table.STAGING_LINK_HOST}/download`);
    expect(table.STAGING_VOICE_SAMPLES).toBe(`https://${table.STAGING_LINK_HOST}/voices`);
    expect(table.PRODUCTION_EDGE_ORIGIN).toBe(`https://${table.PRODUCTION_EDGE_HOST}`);
    expect(table.PRODUCTION_EDGE_CONNECT).toBe(`wss://${table.PRODUCTION_EDGE_HOST}/connect`);
    expect(table.PRODUCTION_KEY_PAGE).toBe(`https://${table.PRODUCTION_PASSKEY_DOMAIN}`);
    expect(table.PRODUCTION_APP_ORIGIN).toBe(`https://${table.PRODUCTION_APP_HOST}`);
    expect(table.PRODUCTION_VOICE_SAMPLES).toBe(`https://${table.PRODUCTION_LINK_HOST}/voices`);
  });
});

describe("the dev environment's table", () => {
  heldAsLiterals(DEV_MODULE, "@sylo/protocol/deployments-dev", devTable);

  it("names only the dev environment's own hosts", () => {
    const ours = /^(?:(?:https|wss):\/\/)?(?:edge|keys|app)\.dev\.sylo\.im(?:\/[a-z]+)?$/;
    for (const [name, value] of Object.entries(d)) {
      expect(value, name).toMatch(ours);
      expect(name, name).toMatch(/^DEV_/);
    }
  });

  it("agrees with itself", () => {
    expect(d.DEV_EDGE_ORIGIN).toBe(`https://${d.DEV_EDGE_HOST}`);
    expect(d.DEV_EDGE_CONNECT).toBe(`wss://${d.DEV_EDGE_HOST}/connect`);
    expect(d.DEV_KEY_PAGE).toBe(`https://${d.DEV_PASSKEY_DOMAIN}`);
    expect(d.DEV_APP_ORIGIN).toBe(`https://${d.DEV_APP_HOST}`);
  });

  // The apps' and packages' own code imports the deployment table alone, so no dev address reaches a bundle through an import. The extension's
  // origins are the one exception: its build script reads them and writes them into the manifest of a build that answers the dev web app.
  it("is imported in apps and packages by the extension's origins alone", () => {
    const search = spawnSync(
      "git",
      ["grep", "--untracked", "-l", "-F", "@sylo/protocol/deployments-dev", "--", "apps", "packages", ...NOT_SEARCHED.map((path) => `:(exclude)${path}`)],
      { cwd: ROOT, encoding: "utf8" },
    );
    expect(search.status, search.stderr).toBe(0);
    expect(search.stdout.split("\n").filter((file) => file !== "")).toEqual(["apps/extension/src/app-origins.ts"]);
  });
});

/** One place that writes an address without importing the table: the file, the pattern that finds it there, and what its groups must say. */
type Copy = { readonly file: string; readonly pattern: RegExp; readonly says: readonly string[] };

const t = table;
const d = devTable;
const PASSKEY_PRODUCTION = [t.PRODUCTION_KEY_PAGE, t.PRODUCTION_PASSKEY_DOMAIN, t.PRODUCTION_APP_ORIGIN];
const PASSKEY_STAGING = [t.STAGING_KEY_PAGE, t.STAGING_PASSKEY_DOMAIN, t.STAGING_APP_ORIGIN];

const COPIES: readonly Copy[] = [
  // The app: the key page's origin stays written there, where a dev build's swap finds it, and the phone builds' config loads no package.
  { file: "apps/app/src/features/web-device/origins.ts", pattern: /^export const KEY_PAGE_PRODUCTION = "([^"]+)";$/gm, says: [t.PRODUCTION_KEY_PAGE] },
  { file: "apps/app/src/features/web-device/origins.ts", pattern: /^export const KEY_PAGE_STAGING = "([^"]+)";$/gm, says: [t.STAGING_KEY_PAGE] },
  {
    file: "apps/app/app.config.ts",
    pattern: /^export const LINK_HOSTS = \{ staging: "([^"]+)", production: "([^"]+)" \} as const;$/gm,
    says: [t.STAGING_LINK_HOST, t.PRODUCTION_LINK_HOST],
  },
  { file: "apps/app/src/api/config.ts", pattern: /^const DEFAULT_BASE = "([^"]+)";$/gm, says: [t.PRODUCTION_BACKEND] },
  // The link Worker, which imports no workspace package.
  { file: "apps/link/src/config.ts", pattern: /^export const STAGING_LINK_HOST = "([^"]+)";$/gm, says: [t.STAGING_LINK_HOST] },
  // The crypto core, its vector generators, the desktop app.
  {
    file: "crypto/core/src/passkey.rs",
    pattern: /^ {4}pub const PRODUCTION: Self = Self \{ key_origin: "([^"]+)", rp_id: "([^"]+)", app_origin: "([^"]+)" \};$/gm,
    says: PASSKEY_PRODUCTION,
  },
  {
    file: "crypto/core/src/passkey.rs",
    pattern: /^ {4}pub const STAGING: Self = Self \{ key_origin: "([^"]+)", rp_id: "([^"]+)", app_origin: "([^"]+)" \};$/gm,
    says: PASSKEY_STAGING,
  },
  { file: "crypto/vectorgen/crypto_objects.py", pattern: /^ {4}"production": \("([^"]+)", "([^"]+)", "([^"]+)"\),$/gm, says: PASSKEY_PRODUCTION },
  { file: "crypto/vectorgen/crypto_objects.py", pattern: /^ {4}"staging": \("([^"]+)", "([^"]+)", "([^"]+)"\),$/gm, says: PASSKEY_STAGING },
  { file: "crypto/vectorgen/people.py", pattern: /^PRODUCTION_HOST = "([^"]+)"$/gm, says: [t.PRODUCTION_LINK_HOST] },
  { file: "crypto/vectorgen/people.py", pattern: /^STAGING_HOST = "([^"]+)"$/gm, says: [t.STAGING_LINK_HOST] },
  { file: "apps/desktop/src-tauri/src/hands/edge.rs", pattern: /^const STAGING_HOST: &str = "([^"]+)";$/gm, says: [t.STAGING_EDGE_HOST] },
  { file: "apps/desktop/src-tauri/src/hands/edge.rs", pattern: /^const PRODUCTION_HOST: &str = "([^"]+)";$/gm, says: [t.PRODUCTION_EDGE_HOST] },
  { file: "apps/desktop/src-tauri/src/hands/edge.rs", pattern: /^const DEV_HOST: &str = "([^"]+)";$/gm, says: [d.DEV_EDGE_HOST] },
  { file: "apps/desktop/src-tauri/src/rig/root.rs", pattern: /^pub const DEV_EDGE: &str = "([^"]+)";$/gm, says: [d.DEV_EDGE_CONNECT] },
  // The tools and the scripts.
  { file: "tools/ci/desktop-release.sh", pattern: /^ {4}staging\) printf '(https:[^']+)' ;;$/gm, says: [`https://${t.STAGING_LINK_HOST}`] },
  {
    file: "tools/ci/key-origins.sh",
    pattern: /^ {4}want="\$\(printf '%s\\n' (https:\S+) (https:\S+) \| sort\)"$/gm,
    says: [t.STAGING_KEY_PAGE, t.PRODUCTION_KEY_PAGE],
  },
  { file: "tools/ci/key-origins.sh", pattern: /^ {4}\[\[ \$\{origin\} != (\S+) \]\] \|\| fail /gm, says: [t.STAGING_KEY_PAGE] },
  { file: "tools/ci/key-origins.sh", pattern: /^ {4}want="\$\(printf '%s\\n' "\$\{origin\}" (\S+) \| sort\)"$/gm, says: [t.PRODUCTION_KEY_PAGE] },
  // The command line: the Hub page address it shows, which the edge reads as the same entry on any of our hosts.
  {
    file: "packages/cli/src/namespaces/skill.ts",
    pattern: /^ {2}const page = `(https:\/\/[a-z.]+)\/hub\/page\?id=\$\{item\.id\}`;$/gm,
    says: [t.PRODUCTION_APP_ORIGIN],
  },
  // The Hub's build, which writes an unlisted pod app's blob address into the entry it signs.
  {
    file: "apps/hub/src/build.ts",
    pattern: /^const blobAddress = \(hash: string\): string => `(https:\/\/[a-z.]+)\/v1\/blob\/\$\{hash\}`;$/gm,
    says: [t.PRODUCTION_HUB_ORIGIN],
  },
];

type EdgeVars = {
  readonly CALL_EDGE_ORIGIN?: unknown;
  readonly CONNECT_CALLBACK_URL?: unknown;
  readonly CONNECT_RETURN_WEB?: unknown;
  readonly CONNECT_RETURN_NATIVE?: unknown;
};
type WorkerEnvironment = { readonly routes?: readonly { readonly pattern: string }[]; readonly vars?: EdgeVars };
type WorkerConfig = { readonly env?: Readonly<Record<string, WorkerEnvironment>> };

function worker(path: string, environment: string): WorkerEnvironment {
  const parsed = ts.parseConfigFileTextToJson(path, read(path));
  if (parsed.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"));
  }
  const found = (parsed.config as WorkerConfig).env?.[environment];
  if (found === undefined) {
    throw new Error(`${path} has no environment named ${environment}`);
  }
  return found;
}

/** The custom domains a Worker's environment is served on, leaving out routes on the public site's zone. */
const domains = (path: string, environment: string): readonly string[] =>
  (worker(path, environment).routes ?? []).map((route) => route.pattern).filter((pattern) => !pattern.startsWith("sylo.im/"));

const WORKER_CONFIGS = ["apps/app/wrangler.jsonc", "apps/edge/wrangler.jsonc", "apps/keys/wrangler.jsonc", "apps/link/wrangler.jsonc"];
const HEADERS = "apps/app/public/_headers";

describe("every copy of an address that cannot import the table", () => {
  // A pattern that finds nothing fails: a copy that was renamed or reshaped would otherwise drift unseen.
  it.each(COPIES.map((copy) => [`${copy.file} ${copy.pattern.source.slice(0, 60)}`, copy] as const))("%s", (_, copy) => {
    const found = [...read(copy.file).matchAll(copy.pattern)].map((match) => match.slice(1));
    expect(found).toEqual([copy.says]);
  });

  it("the Workers are served on the table's hosts", () => {
    expect(domains("apps/app/wrangler.jsonc", "staging")).toEqual([t.STAGING_APP_HOST]);
    expect(domains("apps/keys/wrangler.jsonc", "staging")).toEqual([t.STAGING_PASSKEY_DOMAIN]);
    for (const environment of ["staging", "staging-keyrelease"]) {
      expect(domains("apps/edge/wrangler.jsonc", environment), environment).toEqual([t.STAGING_EDGE_HOST]);
    }
    for (const environment of ["staging", "staging-downloads"]) {
      expect(domains("apps/link/wrangler.jsonc", environment), environment).toEqual([t.STAGING_LINK_HOST]);
    }
    for (const environment of ["production", "production-downloads"]) {
      expect(domains("apps/link/wrangler.jsonc", environment), environment).toEqual([t.PRODUCTION_LINK_HOST]);
    }
    const host = (origin: string): string => origin.replace("https://", "");
    expect(domains("apps/app/wrangler.jsonc", "production")).toEqual([host(t.PRODUCTION_APP_ORIGIN)]);
    expect(domains("apps/keys/wrangler.jsonc", "production")).toEqual([t.PRODUCTION_PASSKEY_DOMAIN]);
    expect(domains("apps/edge/wrangler.jsonc", "production")).toEqual([host(t.PRODUCTION_EDGE_ORIGIN)]);
  });

  // Production's desktop downloads are on the public site, which is no host of the table: the page is the site's own, what is below it
  // reaches production's link Worker by a route made on the zone, and each link Worker is held to the paths the app asks its host for.
  it("the app's and the emails' production download page is the public site's, and production's link Worker names no route of that site", () => {
    for (const file of ["apps/app/src/core/config/endpoints.ts", "apps/api/src/mail/templates.ts"]) {
      const written = [...read(file).matchAll(/^export const PRODUCTION_DOWNLOAD_PAGE = "https:\/\/([^"]+)";$/gm)].map((match) => match[1]);
      expect(written, file).toEqual(["sylo.im/download"]);
    }
    const routes = (worker("apps/link/wrangler.jsonc", "production-downloads").routes ?? []).map((route) => route.pattern);
    expect(routes).toEqual([t.PRODUCTION_LINK_HOST]);
    expect(read("apps/link/src/download.ts")).toMatch(/^export const DOWNLOAD_PATH = "\/download";$/m);
    expect(read("apps/link/src/voices.ts")).toMatch(/^export const VOICES_PATH = "\/voices";$/m);
  });

  it("the edge's own addresses in its Worker variables are the table's", () => {
    for (const environment of ["staging", "staging-keyrelease"]) {
      const vars = worker("apps/edge/wrangler.jsonc", environment).vars ?? {};
      expect(vars.CALL_EDGE_ORIGIN, environment).toBe(t.STAGING_EDGE_ORIGIN);
      expect(vars.CONNECT_CALLBACK_URL, environment).toBe(`${t.STAGING_EDGE_ORIGIN}/oauth/callback`);
      expect(vars.CONNECT_RETURN_WEB, environment).toBe(`${t.STAGING_APP_ORIGIN}/connected`);
    }
    // Production's calls are off, so it names no origin for them; without the three below no account could be connected there.
    const production = worker("apps/edge/wrangler.jsonc", "production").vars ?? {};
    expect(production.CALL_EDGE_ORIGIN).toBeUndefined();
    expect(production.CONNECT_CALLBACK_URL).toBe(`${t.PRODUCTION_EDGE_ORIGIN}/oauth/callback`);
    expect(production.CONNECT_RETURN_WEB).toBe(`${t.PRODUCTION_APP_ORIGIN}/connected`);
    expect(production.CONNECT_RETURN_NATIVE).toBe(worker("apps/edge/wrangler.jsonc", "staging").vars?.CONNECT_RETURN_NATIVE);
  });

  it("no production Worker names a staging address, nor a staging Worker a production one", () => {
    for (const path of WORKER_CONFIGS) {
      const environments = (ts.parseConfigFileTextToJson(path, read(path)).config as WorkerConfig).env ?? {};
      for (const [name, environment] of Object.entries(environments)) {
        const text = JSON.stringify(environment);
        const others = name.startsWith("production") ? /[a-z-]+\.staging\.sylo\.im/g : /(?<![a-z.-])(?:edge|keys|app|app-api|link)\.sylo\.im/g;
        expect(text.match(others) ?? [], `${path} ${name}`).toEqual([]);
      }
    }
  });

  it("the web app's headers name the table's addresses and no other of ours", () => {
    const named = new Set(read(HEADERS).match(/(?:https|wss):\/\/[a-z0-9.-]*sylo\.im/g));
    const allowed = [
      t.PRODUCTION_BACKEND,
      t.PRODUCTION_KEY_PAGE,
      t.STAGING_KEY_PAGE,
      t.STAGING_EDGE_ORIGIN,
      `wss://${t.STAGING_EDGE_HOST}`,
      t.PRODUCTION_HQ_ORIGIN,
    ];
    expect([...named].sort()).toEqual([...allowed].sort());
  });

  // A production build's export rewrites the file (apps/app/scripts/web-headers.mjs): what it serves names production's addresses alone.
  it("a production web build's headers name production's addresses and none of staging's", async () => {
    const { headersFor, productionErrorOrigin } = (await import(new URL("../../apps/app/scripts/web-headers.mjs", import.meta.url).href)) as {
      readonly headersFor: (text: string, environment: string) => string;
      readonly productionErrorOrigin: () => string;
    };
    const served = headersFor(read(HEADERS), "production")
      .split("\n")
      .filter((line) => !line.startsWith("#"))
      .join("\n");
    const named = new Set(served.match(/(?:https|wss):\/\/[a-z0-9.-]*sylo\.im/g));
    const allowed = [
      t.PRODUCTION_BACKEND,
      t.PRODUCTION_KEY_PAGE,
      t.PRODUCTION_EDGE_ORIGIN,
      t.PRODUCTION_EDGE_CONNECT.replace("/connect", ""),
      productionErrorOrigin(),
      t.PRODUCTION_HQ_ORIGIN,
    ];
    expect([...named].sort()).toEqual([...allowed].sort());
  });
});

// Source that names one of the tables' hosts without being a copy held above, and why it may. Tests, fixtures, vectors, seeds, documents
// and translations are not searched.
const MENTIONS: Readonly<Record<string, string>> = {
  "apps/app/src/app/web-login.tsx": "a sample link the screen draws",
  "apps/app/src/features/pairing/samples.ts": "sample links for the screens' gallery",
  "apps/app/src/features/people/InviteLinkScreen.tsx": "a drawing in a comment",
  "apps/desktop/src-tauri/src/hands/commands.rs": "unit tests at the end of the file",
  "apps/desktop/src-tauri/src/hands/login.rs": "unit tests at the end of the file",
  "apps/desktop/src-tauri/src/home/hosting.rs": "unit tests at the end of the file",
  "apps/desktop/src-tauri/src/main.rs": "unit tests at the end of the file",
  "apps/desktop/src-tauri/src/rig/root.rs": "unit tests at the end of the file",
  "apps/desktop/src-tauri/src/updates/channel.rs": "the staging channel's update feed, which says where the app updates from, not where a Sylo lives",
  "apps/edge/worker-configuration.d.ts": "generated from the Worker's configuration, which is held above",
  "packages/loop/src/app-ask.ts": "an example in a comment",
};

const SEARCHED = ["apps", "packages", "tools", "crypto", "scripts"];
const NOT_SEARCHED = [
  "**/*.test.ts",
  "**/*.test.tsx",
  "**/*.test.mjs",
  "**/*.fixture.ts",
  "**/*_tests.rs",
  "**/tests.rs",
  "**/test/**",
  "**/tests/**",
  "**/e2e/**",
  "**/fixtures/**",
  "**/vectors/**",
  "**/locales/**",
  "**/*.json",
  "**/*.md",
  "**/*.seed",
  "apps/hub/seed/**",
  "apps/edge/src/skills/seed-*.ts",
];

describe("the rest of the source", () => {
  const hosts = [...new Set([...Object.values(table), ...Object.values(devTable)].map((value) => value.replace(/^[a-z]+:\/\//, "").replace(/\/.*$/, "")))];
  const search = spawnSync(
    "git",
    ["grep", "--untracked", "-l", "-F", ...hosts.flatMap((host) => ["-e", host]), "--", ...SEARCHED, ...NOT_SEARCHED.map((path) => `:(exclude)${path}`)],
    { cwd: ROOT, encoding: "utf8" },
  );
  // Only files the public copy holds: those it leaves out, and their copies of an address, are held beside this file by a test that stays here.
  const naming = search.stdout.split("\n").filter((file) => file !== "" && file !== MODULE && file !== DEV_MODULE && classifyPath(file).included);
  const known = new Set([...COPIES.map((copy) => copy.file), ...WORKER_CONFIGS, HEADERS, ...Object.keys(MENTIONS)]);

  // A new copy of an address is a new place for it to go wrong: it imports the table, or it is added above with what holds it equal.
  it("names one of the tables' hosts only where this file lists it", () => {
    expect(search.status, search.stderr).toBe(0);
    expect(naming.filter((file) => !known.has(file))).toEqual([]);
  });

  it("lists no file that names none any more", () => {
    expect([...known].filter((file) => !naming.includes(file))).toEqual([]);
  });

  it("lists only files the public copy holds", () => {
    expect([...known].filter((file) => !classifyPath(file).included)).toEqual([]);
  });
});
