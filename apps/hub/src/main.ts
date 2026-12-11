// The Hub's command line: node --conditions=@sylo/source src/main.ts <build | check | keygen | sign | seed> (apps/hub/README.md; SIGNING.md for the
// ones that hold or use a key). Run from apps/hub with `pnpm <command>`.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type Built, hashesOf, sha256, utf8 } from "./build.ts";
import { writeBundle } from "./bundle.ts";
import { readContent } from "./content.ts";
import { core } from "./core.ts";
import { buildCurrent, staleSeeds } from "./current.ts";
import { checkHead, DAY_MS } from "./head.ts";
import { type Environment, generateKey, hex, pinnedKeys, readKey } from "./keys.ts";
import { audit, plan, sync, verify } from "./mirror.ts";
import { loadRecord, withItems, writeRecord } from "./mirror-record.ts";
import { pullPublication } from "./pull.ts";
import { checkSeed, KEYS, SEEDS, writeLayout } from "./seed.ts";
import { recordSeq, signedSeq, signNext } from "./sign.ts";

const OUT = fileURLToPath(new URL("../dist/publish", import.meta.url));
const SEED_ROOT = fileURLToPath(SEEDS);
const KEY_ROOT = fileURLToPath(KEYS);
const KEY_HOME = join(homedir(), ".config", "sylo-app", "hub");
const REPOSITORY = fileURLToPath(new URL("../../..", import.meta.url));

const USAGE = `usage: <command> [options]
  build   [--out <dir>]                                   check the content, write the index and the blobs, print the index hash to sign
  check                                                   build in memory, and check every seed (the head, the index, every blob)
  keygen  --env <env> [--generation <n>] [--out <file>]   make a Hub key in a file only you can read (offline; see SIGNING.md)
  sign    --env <env> [--key <file>] [--from <dir>] [--seq <n>] [--days <n>]   sign a head for the index in <dir> (offline; see SIGNING.md)
  seed    --env <env> [--from <dir> | --pull]             check what <dir> holds (or, with --pull, the published live head, index and blobs) and make it the environment's seed (and the app's bundle of it)
  bundle  --env <env>                                     remake the app's bundle of the environment's seed
  mirror  --to <dir> [--check]                            write the public mirror of the catalogue into <dir>, a checkout of sylo-hub-source (or, with --check, say what it lacks)
  mirror  --record                                        add the catalogue's new versions to apps/hub/mirror-record.json, the record of what is published`;

interface Options {
  readonly out?: string | undefined;
  readonly env?: string | undefined;
  readonly key?: string | undefined;
  readonly from?: string | undefined;
  readonly seq?: string | undefined;
  readonly days?: string | undefined;
  readonly generation?: string | undefined;
  readonly to?: string | undefined;
  readonly check?: boolean | undefined;
  readonly record?: boolean | undefined;
  readonly pull?: boolean | undefined;
}

type Crypto = Awaited<ReturnType<typeof core>>;

function environment(value: string | undefined): Environment {
  if (value !== "staging" && value !== "production") {
    throw new Error("--env is staging or production");
  }
  return value;
}

function integer(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (!/^[0-9]+$/.test(value)) {
    throw new Error(`${name} is a whole number`);
  }
  return Number(value);
}

function refuseInCi(what: string): void {
  // biome-ignore lint/style/noProcessEnv: the one thing read from the environment, to refuse a key's use where no key may be.
  const { CI: ci, GITHUB_ACTIONS: actions } = process.env;
  if ([ci, actions].some((each) => each !== undefined && each !== "" && each !== "false")) {
    throw new Error(`${what} never runs in CI: a Hub key is held offline by the code owner (SIGNING.md)`);
  }
}

async function make(env?: Environment): Promise<{ built: Built; crypto: Crypto }> {
  const crypto = await core();
  const outcome = await buildCurrent(crypto, env);
  if (!outcome.ok) {
    process.stderr.write(`${outcome.problems.join("\n")}\n`);
    throw new Error(`${outcome.problems.length} problem${outcome.problems.length === 1 ? "" : "s"}: nothing was built`);
  }
  return { built: outcome, crypto };
}

function summarise(built: Built): void {
  process.stdout.write(`${built.entries.length} entries (${built.entries.join(", ")}), ${built.blobs.size} blobs\n`);
  for (const each of built.held) {
    process.stdout.write(`held back until the catalogue has ${each.waitsFor.join(", ")}: ${each.id}\n`);
  }
  process.stdout.write(`index ${built.indexHash}\n`);
}

function seedsOf(): Environment[] {
  const names = existsSync(SEED_ROOT) ? readdirSync(SEED_ROOT) : [];
  return names.filter((name): name is Environment => name === "staging" || name === "production");
}

const keysOf = (env: Environment) => pinnedKeys(join(KEY_ROOT, `${env}.json`));

async function runBuild(options: Options): Promise<void> {
  const { built } = await make(options.env === undefined ? undefined : environment(options.env));
  writeLayout(options.out ?? OUT, built);
  summarise(built);
}

/** The environments a key is pinned for: each of them is meant to have a seed, so a missing one is a build that would ship without it. */
function pinnedEnvironments(): Environment[] {
  const names = existsSync(KEY_ROOT) ? readdirSync(KEY_ROOT) : [];
  return (["staging", "production"] as const).filter((env) => names.includes(`${env}.json`));
}

async function runCheck(): Promise<void> {
  const { built, crypto } = await make();
  summarise(built);
  // The public mirror (mirror.ts): every version must be public source, and a published one the same bytes as the record (a change is a new version).
  const unpublishable = audit((JSON.parse(built.index) as { entries: Record<string, unknown>[] }).entries, readContent().sources, loadRecord());
  for (const refusal of [...unpublishable.problems, ...[...unpublishable.refused].map(([path, why]) => `${path} ${why}`)]) {
    process.exitCode = 1;
    process.stderr.write(`mirror: ${refusal}\n`);
  }
  for (const env of pinnedEnvironments().filter((each) => !seedsOf().includes(each))) {
    process.exitCode = 1;
    process.stderr.write(`seed ${env}: keys/${env}.json pins a key but apps/hub/seed/${env} is missing\n`);
  }
  for (const stale of staleSeeds(crypto)) {
    process.exitCode = 1;
    process.stderr.write(`seed ${stale.env}: ${stale.problem}\n`);
  }
  for (const env of seedsOf()) {
    const result = checkSeed(crypto, { dir: join(SEED_ROOT, env), env, keys: keysOf(env), now: Date.now() });
    if (Array.isArray(result)) {
      process.exitCode = 1;
      process.stderr.write(`${result.map((problem) => `seed ${env}: ${problem}`).join("\n")}\n`);
    } else {
      const days = Math.floor((result.expires - Date.now()) / DAY_MS);
      const life = days >= 0 ? `expires in ${days} days` : `expired ${-days} days ago`;
      process.stdout.write(`seed ${env}: head seq ${result.seq} of generation ${result.generation}, ${result.entries.length} entries, ${life}\n`);
    }
  }
}

/** Whether `dir`, or a folder above it, is a git checkout (a worktree has a `.git` file, a clone a folder): a key there could be committed by `git add .`. */
function insideCheckout(dir: string): boolean {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) {
      return true;
    }
    if (at === parse(at).root) {
      return false;
    }
  }
}

function runKeygen(options: Options): void {
  refuseInCi("keygen");
  const env = environment(options.env);
  const generation = integer(options.generation, "--generation", 1);
  const out = resolve(options.out ?? join(KEY_HOME, `${env}-${generation}.key`));
  if (out.startsWith(`${REPOSITORY}/`) || insideCheckout(dirname(out))) {
    throw new Error("a Hub key is never kept in a repository: --out is a place outside any checkout");
  }
  mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
  const key = generateKey(out, env, generation);
  const pin = `{ "generation": ${generation}, "publicKey": "${hex(key.publicKey)}" }`;
  process.stdout.write(
    `key written to ${out} (mode 600); it is never printed, never copied into a repository.\nPin this in apps/hub/keys/${env}.json:\n  ${pin}\nkey id ${hex(key.kid)}\n`,
  );
}

/** What a seed's head is as the floor of the next one: its generation and `seq` with its bytes; nothing when there is no seed or it can't be read. */
function seedFloor(crypto: Crypto, env: Environment): { generation: number; seq: number; held: Uint8Array } | undefined {
  const path = join(SEED_ROOT, env, "head");
  if (!existsSync(path)) {
    return undefined;
  }
  const held = readFileSync(path);
  const before = checkHead(crypto, { head: held, keys: keysOf(env), env, now: Date.now(), expiryAside: true });
  return typeof before === "string" ? undefined : { generation: before.generation, seq: before.seq, held };
}

/** The commit a head is signed from: the content must be exactly what that commit holds, so what a reviewer read is what gets signed. */
function publishedCommit(): string {
  const git = (...args: string[]) => execFileSync("git", ["-C", REPOSITORY, ...args], { encoding: "utf8" }).trim();
  if (git("status", "--porcelain", "--", "apps/hub", "docs/specs/hub") !== "") {
    throw new Error("apps/hub has changes that are not committed: sign from a commit, so the head names the content a reviewer read");
  }
  return git("rev-parse", "HEAD");
}

async function runSign(options: Options): Promise<void> {
  refuseInCi("sign");
  const env = environment(options.env);
  const from = options.from ?? OUT;
  const keys = keysOf(env);
  const indexes = existsSync(join(from, "index")) ? readdirSync(join(from, "index")) : [];
  const { built, crypto } = await make(env);
  if (indexes.length !== 1 || indexes[0] !== built.indexHash || sha256(readFileSync(join(from, "index", built.indexHash))) !== built.indexHash) {
    throw new Error(`${from} does not hold the index this content builds (${built.indexHash}): run build into a folder of its own, from the commit to publish`);
  }
  const keyFile = options.key ?? join(KEY_HOME, `${env}-${keys[keys.length - 1]?.generation ?? 1}.key`);
  const key = readKey(keyFile, env);
  if (!keys.some((each) => hex(each.kid) === hex(key.kid))) {
    throw new Error(`that key's id is not one apps/hub/keys/${env}.json pins`);
  }
  const commit = publishedCommit();
  const record = `${keyFile}.seq`;
  const issued = Date.now();
  const signed = signNext({
    env,
    crypto,
    key,
    keys,
    indexHash: built.indexHash,
    seeded: seedFloor(crypto, env),
    recorded: signedSeq(record),
    seq: options.seq === undefined ? undefined : integer(options.seq, "--seq", 0),
    days: integer(options.days, "--days", 30),
    now: issued,
  });
  recordSeq(record, signed.seq);
  writeFileSync(join(from, "head"), signed.head);
  process.stdout.write(
    `${env} head signed: generation ${signed.checked.generation}, seq ${signed.checked.seq}, expires ${new Date(signed.checked.expires).toISOString()}, index ${built.indexHash}, commit ${commit}\n`,
  );
}

const HASH = /^[0-9a-f]{64}$/;

/** Every file a publication holds, read from `from` and checked before anything is written: the index by its hash and the spec's rule 9, every
 * blob by its name. The names come from the index, so they are checked to be hashes before they are paths. */
export function readPublication(crypto: Crypto, from: string, indexHash: string): { index: string; blobs: Map<string, Uint8Array> } {
  const indexBytes = readFileSync(join(from, "index", indexHash));
  if (sha256(indexBytes) !== indexHash) {
    throw new Error("the index in the publication does not hash to its name");
  }
  const index = utf8(indexBytes);
  const read = crypto.checkHubIndex(index);
  if (!read.ok || read.skipped.length > 0) {
    throw new Error(`the index in the publication is refused: ${read.ok ? read.skipped.map((each) => `${each.id} ${each.code}`).join(", ") : read.code}`);
  }
  const blobs = new Map<string, Uint8Array>();
  for (const entry of (JSON.parse(index) as { entries: Record<string, unknown>[] }).entries) {
    for (const hash of hashesOf(entry)) {
      if (!HASH.test(hash)) {
        throw new Error(`${String(entry.id)} names a file that is not a hash`);
      }
      const bytes = readFileSync(join(from, "blob", hash));
      if (sha256(bytes) !== hash) {
        throw new Error(`blob ${hash} does not hash to its name`);
      }
      blobs.set(hash, bytes);
    }
  }
  return { index, blobs };
}

async function runSeed(options: Options): Promise<void> {
  const env = environment(options.env);
  const from = options.from ?? OUT;
  const keys = keysOf(env);
  const crypto = await core();
  let pulled: string | undefined;
  if (options.pull === true) {
    // A seed is a byte-exact copy of a published head (rule 19): fetched like a reader does, checked, and put in the folder `seed` then checks again.
    pulled = mkdtempSync(join(tmpdir(), `hub-pull-${env}-`));
    await pullPublication({ crypto, env, keys, dir: pulled, fetcher: fetch });
  }
  try {
    await seedFrom(crypto, env, keys, pulled ?? from);
  } finally {
    if (pulled !== undefined) {
      rmSync(pulled, { recursive: true, force: true });
    }
  }
}

async function seedFrom(crypto: Crypto, env: Environment, keys: ReturnType<typeof keysOf>, from: string): Promise<void> {
  const head = readFileSync(join(from, "head"));
  const checked = checkHead(crypto, { head, keys, env, now: Date.now() });
  if (typeof checked === "string") {
    throw new Error(`the head in ${from} is refused: ${checked}`);
  }
  const indexHash = hex(checked.index);
  const { index, blobs } = readPublication(crypto, from, indexHash);
  // Made beside the seed and put in its place only once it checks, so a seed that fails is never the one left behind.
  const target = join(SEED_ROOT, env);
  const staging = join(SEED_ROOT, `.${env}.new`);
  rmSync(staging, { recursive: true, force: true });
  writeLayout(staging, { head, indexHash, index, blobs });
  const result = checkSeed(crypto, { dir: staging, env, keys, now: Date.now() });
  if (Array.isArray(result)) {
    rmSync(staging, { recursive: true, force: true });
    throw new Error(`the seed made is refused:\n${result.join("\n")}`);
  }
  // The seed in place moves aside first and goes only after the new one is in, so a stop between leaves one of them whole.
  const old = join(SEED_ROOT, `.${env}.old`);
  rmSync(old, { recursive: true, force: true });
  if (existsSync(target)) {
    renameSync(target, old);
  }
  renameSync(staging, target);
  rmSync(old, { recursive: true, force: true });
  process.stdout.write(`${env} seed: seq ${result.seq}, ${result.entries.length} entries\n`);
  process.stdout.write(`${env} bundle: ${writeBundle(env)}\n`);
}

/**
 * The public mirror of the catalogue (mirror.ts). `mirror --record` adds the versions the catalogue holds to the record of published versions (never changing one in
 * it); the Hub's tests fail until it has. `mirror --to <dir>` writes into a checkout of the mirror each version the audit lets through (scanned, and the same bytes as the
 * record), and reports the ones it holds back, each alone, with exit status 3 once the rest are written. `--check` writes nothing and compares.
 */
async function runMirror(options: Options): Promise<void> {
  const { built } = await make();
  const content = readContent();
  const entries = (JSON.parse(built.index) as { entries: Record<string, unknown>[] }).entries;
  const record = loadRecord();
  const audited = audit(entries, content.sources, record);
  if (options.record === true) {
    // Every version the plan holds goes into a candidate record, and the audit is made again against it: what it still refuses is a version that was published and
    // has changed, or one the scan refuses, and then nothing is written.
    const next = withItems(record, plan(entries, content.sources, record).items);
    const again = audit(entries, content.sources, next);
    const refusals = [...again.problems, ...[...again.refused].map(([path, why]) => `${path} ${why}`)];
    if (refusals.length > 0) {
      throw new Error(`nothing is recorded:\n${refusals.join("\n")}`);
    }
    writeRecord(next);
    process.stdout.write(`record: ${next.versions.length - record.versions.length} versions added, ${next.versions.length} in all\n`);
    return;
  }
  if (options.to === undefined) {
    throw new Error("--to is a checkout of the mirror (or --record)");
  }
  const root = resolve(options.to);
  const held = [...audited.problems, ...[...audited.refused].map(([path, why]) => `${path} ${why}`)];
  process.stdout.write(`scan and record: ${audited.items.length - audited.refused.size} of ${audited.items.length} versions publishable\n`);
  if (options.check === true) {
    const problems = [
      ...held,
      ...verify(
        root,
        audited.items.filter((item) => !audited.refused.has(item.path)),
      ),
    ];
    if (problems.length > 0) {
      throw new Error(`the mirror at ${root} is not the catalogue:\n${problems.join("\n")}`);
    }
    process.stdout.write(`mirror: ${audited.items.length} versions match index ${built.indexHash}\n`);
    return;
  }
  const withdrawn = new Set((Array.isArray(content.withdrawn) ? content.withdrawn : []).map((each: { hash?: unknown }) => String(each.hash)));
  const result = sync(root, { items: audited.items, refused: audited.refused, record, indexHash: built.indexHash, withdrawn });
  process.stdout.write(
    `mirror: ${result.added.length} versions added, ${result.kept.length} already there, ${result.removed.length} withdrawn, index ${built.indexHash}\n`,
  );
  const unpublished = [...audited.problems, ...result.conflicts];
  if (unpublished.length > 0) {
    process.stderr.write(`not published, each held back alone:\n${unpublished.join("\n")}\n`);
    process.exitCode = 3;
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      out: { type: "string" },
      env: { type: "string" },
      key: { type: "string" },
      from: { type: "string" },
      seq: { type: "string" },
      days: { type: "string" },
      generation: { type: "string" },
      to: { type: "string" },
      check: { type: "boolean" },
      record: { type: "boolean" },
      pull: { type: "boolean" },
    },
    strict: true,
  });
  const run: Record<string, () => Promise<void> | void> = {
    build: () => runBuild(values),
    check: runCheck,
    keygen: () => runKeygen(values),
    sign: () => runSign(values),
    seed: () => runSeed(values),
    bundle: () => void writeBundle(environment(values.env)),
    mirror: () => runMirror(values),
  };
  const action = command === undefined ? undefined : run[command];
  if (action === undefined) {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  await action();
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
