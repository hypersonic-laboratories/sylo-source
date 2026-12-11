#!/usr/bin/env node
// Runs prepush's heavy steps (typecheck, tests, protocol, aliases, scrubber) on a Hyperfleet CI box instead of this Mac, and hands the result back
// as the same per-step lines prepush prints. scripts/prepush.sh calls `run`; the job itself runs `--worker` on the box (plain JavaScript, node 22).
//
//   node tools/src/prepush-remote.mjs run --base <sha> --tmp <dir> --steps a,b,c [--full] [--print-spec] < changed-paths
//
// The branch's own scripts/prepush.sh runs on the box over a tree equal to the branch's working tree, so the steps, their selection and their
// failures are the local ones. The tree is the merge base's archive (kept on Wasabi by sha, shared by every lane) plus the changed files, in a
// per-slot git repository whose node_modules, tsbuildinfo and crypto module stay between runs.
//
// `run` writes <tmp>/remote.decision ("remote" once it has a slot and is shipping, "local" when it never will) and, for a finished run, one
// <tmp>/<step>.rc|.log|.secs per step plus <tmp>/remote.steps (the names). It exits 0 for a run that passed or failed on its own merits,
// 3 when the remote could not run it (no capacity within 30 s, upload, install or crypto module failed): the caller then runs the steps here.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = "prepush-remote.mjs";
const WASABI = "wasabi-us-west-2:hyperdrive-west/builds/sylo-cloud/prepush";
/**
 * The boxes that take a run, in order: the CI box first, then the Android box's spare cores (its builds and emulators keep at least 6 of its 14: two runs of
 * 4 Vitest workers). `slots` is how many runs at once, `heavy` the box's own build slots per run. PREPUSH_REMOTE_TARGETS (JSON, same shape) replaces them.
 */
const TARGETS = (() => {
  try {
    return JSON.parse(process.env.PREPUSH_REMOTE_TARGETS ?? "");
  } catch {
    return [
      { host: "hetzner1", slots: 3, heavy: 3, workers: 8 },
      { host: "rtx3-wsl", slots: 2, heavy: 2, workers: 4 },
    ];
  }
})();
const WORKER_NODE = "v22.23.3";
const WAIT_SECONDS = 30;
const WORKSPACE = process.env.WORKSPACE_BIN ?? join(homedir(), ".local/bin/workspace");
/** The worker's own node reads zstd: the Android box has no zstd command and no sudo to add one. */
const unzstd = `"${process.execPath}" -e 'process.stdin.pipe(require("zlib").createZstdDecompress()).pipe(process.stdout)'`;
const OVERLAY_LIMIT_BYTES = 150 * 1024 * 1024;

const say = (text) => process.stderr.write(`prepush: ${text}\n`);

function arg(argv, name) {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

// ---- client: runs where prepush.sh runs ----

/** The Hyperfleet job: a cpu job pinned to the CI box, whose source is the folder holding this script, the overlay and the list of deleted paths. */
export function buildSpec({ source, target, slot, base, steps, full, wasabiBase }) {
  return {
    source,
    kind: "cpu",
    host: target.host,
    cpu: 4,
    memoryMb: 8192,
    timeoutSeconds: 1500,
    runtimes: { node: WORKER_NODE },
    argv: [
      "node",
      SELF,
      "--worker",
      "--slot",
      String(slot),
      "--host",
      target.host,
      "--heavy",
      String(target.heavy),
      "--workers",
      String(target.workers),
      "--base",
      base,
      "--base-object",
      wasabiBase,
      "--steps",
      steps,
      ...(full ? ["--full"] : []),
    ],
    outputs: ["summary.json"],
  };
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).trim();
}

function decide(tmp, value) {
  writeFileSync(join(tmp, "remote.decision"), `${value}\n`);
}

/** The merge base's tree on Wasabi, uploaded once per sha for every lane and box slot to share. */
function ensureBase(root, base) {
  const object = `${WASABI}/base-${base}.tar.zst`;
  const have = spawnSync("rclone", ["lsf", object], { encoding: "utf8" });
  if (have.status === 0 && have.stdout.trim() !== "") {
    return object;
  }
  const up = spawnSync("sh", ["-c", 'git -C "$1" archive --format=tar "$2" | zstd -3 -T4 -q | rclone rcat "$3"', "sh", root, base, object], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (up.status !== 0) {
    throw new Error("could not upload the merge base");
  }
  return object;
}

/** The changed files that exist, as a zstd tar in the job's source folder, and the paths a deletion removes. */
function makeOverlay(root, changed, stub) {
  const live = [];
  const gone = [];
  for (const path of changed) {
    (existsSync(join(root, path)) ? live : gone).push(path);
  }
  writeFileSync(join(stub, "deleted.txt"), gone.map((p) => `${p}\n`).join(""));
  const list = join(stub, "overlay.list");
  writeFileSync(list, live.map((p) => `${p}\n`).join(""));
  const tar = spawnSync("sh", ["-c", 'COPYFILE_DISABLE=1 tar -cf - -C "$1" -T "$2" | zstd -3 -q -o "$3"', "sh", root, list, join(stub, "overlay.tar.zst")], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  rmSync(list, { force: true });
  if (tar.status !== 0) {
    throw new Error("could not pack the changed files");
  }
  if (statSync(join(stub, "overlay.tar.zst")).size > OVERLAY_LIMIT_BYTES) {
    throw new Error("the changed files are too large to ship");
  }
}

const STEP_LINE = /^prepush: (ok|FAILED) {1,6}(.+?) \((\d+|\?)s\)$/;

/** Splits the remote prepush's report into its steps: the status line of each, and the failure tail printed under `---- name ----`. */
export function parseReport(text) {
  const steps = new Map();
  const lines = text.split("\n");
  for (const line of lines) {
    const found = line.match(STEP_LINE);
    if (found !== null) {
      steps.set(found[2], { rc: found[1] === "ok" ? 0 : 1, secs: Number(found[3]) || 0, log: "" });
    }
  }
  let current;
  for (const line of lines) {
    const head = line.match(/^---- (.+) ----$/);
    if (head !== null) {
      current = steps.get(head[1]);
    } else if (line.startsWith("prepush: ")) {
      current = undefined;
    } else if (current !== undefined) {
      current.log += `${line}\n`;
    }
  }
  return steps;
}

/** One `hyperfleet run`: its receipt and the box's summary and logs, or why there are none (the caller then runs the steps here). */
function submit(spec, stub) {
  const specPath = join(stub, "..", `job-${process.pid}.json`);
  writeFileSync(specPath, JSON.stringify(spec));
  const ran = spawnSync(WORKSPACE, ["hyperfleet", "run", "--spec", specPath], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, HYPERFLEET_WAIT_S: String(WAIT_SECONDS) },
  });
  rmSync(specPath, { force: true });
  let receipt;
  try {
    receipt = JSON.parse(ran.stdout);
  } catch {
    return { problem: `no receipt (${(ran.stderr || ran.stdout || "").trim().split("\n").pop()})` };
  }
  const resultDir = receipt.resultDir ?? receipt.result?.dir ?? receipt.outputs?.dir;
  try {
    const summary = JSON.parse(readFileSync(join(resultDir, "outputs", "summary.json"), "utf8"));
    const out = `${readFileSync(join(resultDir, "stdout.log"), "utf8")}\n${readFileSync(join(resultDir, "stderr.log"), "utf8")}`;
    return { receipt, resultDir, summary, out };
  } catch {
    return { problem: `${receipt.state ?? "ended"} on ${receipt.host} without a result (exit ${receipt.exitCode})` };
  }
}

/** Files the box's steps as this run's: <tmp>/<step>.rc, .secs and .log, and remote.steps naming them. Returns why it can't, when it can't. */
function fileSteps(tmp, out, wanted, rc) {
  const parsed = parseReport(out);
  const missing = wanted.filter((name) => !parsed.has(name));
  if (missing.length > 0) {
    return `its report lacks ${missing.join(", ")}`;
  }
  if (rc !== 0 && ![...parsed.values()].some((step) => step.rc !== 0)) {
    return `it exited ${rc} with no failed step`;
  }
  if (parsed.get("crypto module")?.rc) {
    return "the crypto module did not build there";
  }
  for (const [name, step] of parsed) {
    writeFileSync(join(tmp, `${name}.rc`), `${step.rc}\n`);
    writeFileSync(join(tmp, `${name}.secs`), `${step.secs}\n`);
    writeFileSync(join(tmp, `${name}.log`), step.log);
  }
  writeFileSync(join(tmp, "remote.steps"), `${[...parsed.keys()].join("\n")}\n`);
  writeFileSync(join(tmp, "remote.log"), out);
  return undefined;
}

/** A slot on the first target with one free, polled for 30 s; then none. */
async function takeSlot() {
  const { tryAcquire } = await import("./heavy-slots.ts");
  const deadline = Date.now() + WAIT_SECONDS * 1000;
  do {
    for (const target of TARGETS) {
      const { slot } = tryAcquire({ dir: join(homedir(), ".sylo", "prepush-remote", target.host), slots: target.slots, label: "prepush remote" });
      if (slot !== undefined) {
        return { slot, target };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  } while (Date.now() < deadline);
  return undefined;
}

async function run(argv) {
  const base = arg(argv, "--base");
  const tmp = arg(argv, "--tmp");
  const steps = arg(argv, "--steps");
  if (!base || !tmp || !steps) {
    say("usage: prepush-remote.mjs run --base <sha> --tmp <dir> --steps a,b [--full]");
    return 2;
  }
  mkdirSync(tmp, { recursive: true });
  const root = git(["rev-parse", "--show-toplevel"], process.cwd());
  const changed = readFileSync(0, "utf8").split("\n").filter(Boolean);
  const stub = mkdtempSync(join(tmpdir(), "prepush-remote-"));
  const taken = await takeSlot();
  const slot = taken?.slot;
  const fallback = (why) => {
    say(`${why}: running the heavy steps here`);
    if (!existsSync(join(tmp, "remote.decision"))) {
      decide(tmp, "local");
    }
    slot?.release();
    rmSync(stub, { recursive: true, force: true });
    return 3;
  };
  if (slot === undefined) {
    return fallback(`no remote slot within ${WAIT_SECONDS} s`);
  }
  decide(tmp, "remote");
  try {
    const wasabiBase = ensureBase(root, base);
    makeOverlay(root, changed, stub);
    copyFileSync(fileURLToPath(import.meta.url), join(stub, SELF));
    git(["init", "-q"], stub);
    git(["add", "-A"], stub);
    git(["-c", "user.name=prepush", "-c", "user.email=prepush@localhost", "commit", "-q", "-m", "source"], stub);
    const spec = buildSpec({ source: stub, target: taken.target, slot: slot.index, base, steps, full: argv.includes("--full"), wasabiBase });
    if (argv.includes("--print-spec")) {
      process.stdout.write(`${JSON.stringify(spec, null, 2)}\n`);
      slot.release();
      rmSync(stub, { recursive: true, force: true });
      return 0;
    }
    const t0 = Date.now();
    const done = submit(spec, stub);
    if (done.problem) {
      return fallback(`the remote run gave nothing: ${done.problem}`);
    }
    if (done.summary.infra) {
      return fallback(`the remote could not run the steps (${done.summary.infra})`);
    }
    const unfiled = fileSteps(tmp, done.out, steps.split(","), done.summary.rc);
    if (unfiled) {
      return fallback(`the remote run is unusable: ${unfiled}`);
    }
    say(
      `remote ${done.summary.host} slot ${slot.index}: ${done.summary.seconds}s on the box, ${Math.round((Date.now() - t0) / 1000)}s submit to result, log ${join(done.resultDir, "stdout.log")}`,
    );
    slot.release();
    rmSync(stub, { recursive: true, force: true });
    return 0;
  } catch (error) {
    return fallback(`the remote run failed to start (${error instanceof Error ? error.message : error})`);
  }
}

// ---- worker: runs on the CI box, from the job's folder ----

/** The work tree of a slot holds the merge base as a git commit, kept between runs with its ignored folders (node_modules, tsbuildinfo, the crypto module). */
function syncBase(sh, tree, cache, base, baseObject) {
  mkdirSync(cache, { recursive: true });
  mkdirSync(tree, { recursive: true });
  if (!existsSync(join(tree, ".git"))) {
    sh("git init -q && git config user.name prepush && git config user.email prepush@localhost", tree);
  }
  const marker = join(tree, ".git", "prepush-base");
  // The scrubber's change check judges the tree against `git merge-base HEAD origin/dev`: the base commit is that.
  const asOriginDev = "git update-ref refs/remotes/origin/dev HEAD";
  if (existsSync(marker) && readFileSync(marker, "utf8").trim() === base) {
    sh(`git reset -q --hard && git clean -fdq && ${asOriginDev}`, tree);
    return;
  }
  const archive = join(cache, `base-${base}.tar.zst`);
  if (!existsSync(archive)) {
    sh(`rclone copyto "${baseObject}" "${archive}.part" && mv "${archive}.part" "${archive}"`, cache);
  }
  sh("git ls-files -z | xargs -0 rm -f", tree);
  sh(`${unzstd} < "${archive}" | tar -xf - -C "${tree}"`, tree);
  sh(`git add -A . >/dev/null && git commit -q --allow-empty -m "base ${base}" && ${asOriginDev}`, tree);
  writeFileSync(marker, `${base}\n`);
  // keep the few newest base archives here; Wasabi's copies go after three days
  sh(`ls -t "${cache}"/base-*.tar.zst 2>/dev/null | tail -n +6 | xargs -r rm -f; rclone delete "${WASABI}" --min-age 3d >/dev/null 2>&1 || true`, cache);
}

/**
 * pnpm install, every run: it is a few seconds when nothing changed and it refreshes pnpm's record of the install. A hash of the lockfile and patches that skips it
 * is wrong: extracting a base (or a reset) rewrites unchanged files, and pnpm's check before a run then refuses with "Patches were modified" for files newer than that record.
 */
function installDeps(sh, tree, home) {
  sh(`pnpm install --frozen-lockfile --prefer-offline --store-dir "${join(home, "pnpm-store")}" >&2`, tree, true);
}

function worker(argv) {
  const t0 = Date.now();
  const home = join(homedir(), "sylo-prepush");
  const base = arg(argv, "--base");
  const jobDir = process.cwd();
  const tree = join(home, `work-${arg(argv, "--slot")}`);
  const path = [
    `${homedir()}/sylo-build/node-26.10.0/bin`,
    `${homedir()}/sylo-build/pnpm`,
    `${homedir()}/sylo-build/pnpm/bin`,
    `${homedir()}/.cargo/bin`,
    process.env.PATH,
  ].join(":");
  const env = {
    ...process.env,
    PATH: path,
    CI: "",
    PREPUSH_REMOTE: "off",
    SYLO_HEAVY_SLOTS: arg(argv, "--heavy") ?? "3",
    VITEST_MAX_WORKERS: arg(argv, "--workers") ?? "8",
    SYLO_HEAVY_DIR: join(home, "heavy"),
    NODE_OPTIONS: "",
  };
  const sh = (cmd, cwd, inherit = false) => {
    const r = spawnSync("bash", ["-c", `set -euo pipefail; ${cmd}`], {
      cwd,
      env,
      stdio: inherit ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    if (r.status !== 0) {
      throw new Error(`${cmd.slice(0, 80)}: ${(r.stderr || "").trim().split("\n").slice(-3).join(" | ")}`);
    }
    return (r.stdout ?? "").trim();
  };
  const finish = (summary) => {
    writeFileSync(join(jobDir, "summary.json"), JSON.stringify({ host: arg(argv, "--host"), seconds: Math.round((Date.now() - t0) / 1000), ...summary }));
    process.exit(0);
  };
  try {
    syncBase(sh, tree, join(home, "cache"), base, arg(argv, "--base-object"));
    sh(`${unzstd} < "${join(jobDir, "overlay.tar.zst")}" | tar -xf - -C "${tree}"`, tree);
    for (const p of readFileSync(join(jobDir, "deleted.txt"), "utf8").split("\n").filter(Boolean)) {
      rmSync(join(tree, p), { force: true });
    }
    installDeps(sh, tree, home);
  } catch (error) {
    finish({ infra: `${error instanceof Error ? error.message : error}`.slice(0, 400), rc: 1 });
  }
  const result = spawnSync("bash", ["scripts/prepush.sh", ...(argv.includes("--full") ? ["--full"] : [])], {
    cwd: tree,
    env: { ...env, PREPUSH_NO_FETCH: "1", PREPUSH_BASE: sh("git rev-parse HEAD", tree), PREPUSH_ONLY: arg(argv, "--steps") },
    stdio: ["ignore", "inherit", "inherit"],
  });
  finish({ rc: result.status ?? 1 });
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  if (argv[0] === "run") {
    process.exitCode = await run(argv.slice(1));
  } else if (argv.includes("--worker")) {
    worker(argv);
  }
}
