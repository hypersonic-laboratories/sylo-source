// The signer service: `node --conditions=@sylo/source src/signer/main.ts <serve | once --env <env> | --version>`, run by `hub-signer.service` (apps/hub/host/, SIGNING.md). It reads its
// settings from /etc/hub-signer (root-owned), its keys and tokens from the unit's private credentials directory, and keeps its clones and counters in the unit's state directory.
// No command exports a key, and the socket takes one word.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadCatalogue } from "../catalogue.ts";
import { clayNames, readContent } from "../content.ts";
import { core } from "../core.ts";
import { type Environment, pinnedKeys, readKey, type SigningKey } from "../keys.ts";
import { openPods } from "../pod.ts";
import { getFile, HUB_BASE } from "../pull.ts";
import { KEYS } from "../seed.ts";
import { readCommunity } from "./community.ts";
import { github } from "./forge.ts";
import { historyOf, refresh, remoteMain } from "./git.ts";
import { logger } from "./log.ts";
import { r2Bucket } from "./r2.ts";
import { reconcile } from "./reconcile.ts";

const CODE = fileURLToPath(new URL("../../../..", import.meta.url));
const SETTINGS = "/etc/hub-signer";
const FIVE_MINUTES = 300_000;
const SIX_HOURS = 21_600_000;

interface Settings {
  readonly repository: string;
  readonly environments: Readonly<Record<Environment, { readonly accountId: string; readonly bucket: string }>>;
}

const log = logger((line) => process.stdout.write(`${line}\n`));

/** A file only root can change: a list of maintainers or settings that another user could edit would be no boundary. */
function rootOwned(path: string): void {
  const info = statSync(path);
  if (info.uid !== 0 || (info.mode & 0o022) !== 0) {
    throw new Error(`${path} must be owned by root and writable by no one else`);
  }
}

function readSettings(): Settings {
  rootOwned(join(SETTINGS, "config.json"));
  return JSON.parse(readFileSync(join(SETTINGS, "config.json"), "utf8")) as Settings;
}

function readMaintainers(): ReadonlySet<number> {
  rootOwned(join(SETTINGS, "maintainers.json"));
  const parsed = JSON.parse(readFileSync(join(SETTINGS, "maintainers.json"), "utf8")) as { github?: unknown };
  if (!Array.isArray(parsed.github) || !parsed.github.every((each) => Number.isSafeInteger(each))) {
    throw new Error("maintainers.json is { github: [numeric ids] }");
  }
  return new Set(parsed.github as number[]);
}

function directory(name: "STATE_DIRECTORY" | "CREDENTIALS_DIRECTORY"): string {
  // biome-ignore lint/style/noProcessEnv: systemd passes the unit's private directories this way.
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set: run under hub-signer.service`);
  }
  return value;
}

async function pass(env: Environment): Promise<void> {
  const settings = readSettings();
  const state = directory("STATE_DIRECTORY");
  const credentials = directory("CREDENTIALS_DIRECTORY");
  const monorepo = refresh(join(state, "monorepo"));
  const community = refresh(join(state, "community"));
  const crypto = await core();
  const content = readContent(new URL(`file://${join(state, "monorepo", "apps", "hub", "content")}/`));
  const place = settings.environments[env];
  const r2 = JSON.parse(readFileSync(join(credentials, `r2-${env}`), "utf8")) as { accessKeyId: string; secretAccessKey: string };
  const tokenFile = join(credentials, "github-token");
  const keys = pinnedKeys(join(fileURLToPath(KEYS), `${env}.json`));
  await reconcile({
    env,
    crypto,
    keys,
    now: Date.now(),
    keyOf: (generation): SigningKey | undefined => {
      const file = join(credentials, `hub-${env}-${generation}`);
      return existsSync(file) ? readKey(file, env, generation) : undefined;
    },
    live: () => getFile(fetch, `${HUB_BASE[env]}head`, 2048),
    firstParty: {
      sources: content.sources,
      withdrawn: content.withdrawn,
      catalogue: loadCatalogue(),
      crypto,
      clay: clayNames(),
      pods: await openPods(content.sources),
    },
    community: readCommunity(join(state, "community")),
    maintainers: readMaintainers(),
    forge: github({ repository: settings.repository, ...(existsSync(tokenFile) ? { token: readFileSync(tokenFile, "utf8").trim() } : {}) }),
    history: historyOf(join(state, "community")),
    // biome-ignore lint/style/noProcessEnv: the unit's one switch for community entries in production (SIGNING.md).
    communityOn: env === "staging" || process.env.HUB_COMMUNITY_PRODUCTION === "on",
    commits: { monorepo, community },
    stateFile: join(state, `${env}.json`),
    lockFile: join(state, `${env}.lock`),
    bucket: r2Bucket({ accountId: place.accountId, bucket: place.bucket, accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey }),
    log,
  });
}

async function all(): Promise<void> {
  for (const env of ["staging", "production"] as const) {
    try {
      await pass(env);
    } catch (error) {
      log({ event: "halt", env, code: error instanceof Error && /^[A-Z_]+ is not set/u.test(error.message) ? "unit" : "error" });
    }
  }
}

async function serve(): Promise<void> {
  const state = directory("STATE_DIRECTORY");
  let running = false;
  let again = false;
  let last = { monorepo: "", community: "", at: 0 };
  const run = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        last = { monorepo: remoteMain(join(state, "monorepo")), community: remoteMain(join(state, "community")), at: Date.now() };
        await all();
      } while (again);
    } finally {
      running = false;
    }
  };
  // The run's own failures are halt lines already; a rejection that escapes it must not reach the journal as a stack.
  const start = (): void => void run().catch(() => log({ event: "halt", code: "run" }));
  // The one thing the socket takes is the bot saying `community-moved`; anything else is dropped, and no word of it exports, signs or reads anything.
  // biome-ignore lint/style/noProcessEnv: systemd's runtime directory for the socket.
  const socket = join(process.env.RUNTIME_DIRECTORY ?? state, "hub-signer.sock");
  createServer((connection) => {
    connection.setTimeout(2000, () => connection.destroy());
    connection.once("data", (data) => {
      if (data.length <= 32 && data.toString("utf8").trim() === "community-moved") {
        start();
      }
      connection.end();
    });
  }).listen(socket);
  await run();
  setInterval(() => {
    try {
      const changed = remoteMain(join(state, "monorepo")) !== last.monorepo || remoteMain(join(state, "community")) !== last.community;
      if (changed || Date.now() - last.at > SIX_HOURS) {
        start();
      }
    } catch {
      log({ event: "halt", code: "ls-remote" });
    }
  }, FIVE_MINUTES);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ args: process.argv.slice(3), options: { env: { type: "string" } }, strict: true });
  const command = process.argv[2];
  if (command === "--version") {
    process.stdout.write(`hub-signer ${execFileSync("git", ["-C", CODE, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()}\n`);
  } else if (command === "once" && (values.env === "staging" || values.env === "production")) {
    await pass(values.env);
  } else if (command === "serve") {
    await serve();
  } else {
    process.stderr.write("usage: serve | once --env <staging|production> | --version\n");
    process.exitCode = 2;
  }
}

if (import.meta.main) {
  main().catch(() => {
    process.stderr.write("the signer stopped\n");
    process.exitCode = 1;
  });
}
