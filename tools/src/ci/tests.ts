import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { type Git, runGit } from "../deploy/changes.ts";
import { lockfileClosure } from "./inputs.ts";

/** Vitest's projects (the root vitest.config.ts) by folder, each with the name its own config gives it, which `--project` takes. */
export const PROJECTS: Readonly<Record<string, string>> = {
  "apps/api": "api (node)",
  "apps/app": "app (node)",
  "apps/bench": "bench-page (workerd)",
  "apps/browser": "browser (node)",
  "apps/dash-gate": "dash-gate (node)",
  "apps/edge": "edge (workerd)",
  "apps/evalgate": "evalgate (workerd)",
  "apps/extension": "extension (node)",
  "apps/home": "home (node)",
  "apps/hub": "hub (node)",
  "apps/keyrelease": "keyrelease (workerd)",
  "apps/keys": "keys (node)",
  "apps/link": "link (workerd)",
  "apps/review": "review (workerd)",
  "apps/selfhost": "selfhost (node)",
  "apps/signin-lab": "signin-lab (workerd)",
  "crypto/mobile": "crypto-mobile (node)",
  "packages/bench": "bench (node)",
  "packages/bundle": "bundle (node)",
  "packages/call": "call (node)",
  "packages/cli": "cli (node)",
  "packages/connectors": "connectors (node)",
  "packages/diagnostics": "diagnostics (node)",
  "packages/domain": "domain (node)",
  "packages/loop": "loop (node)",
  "packages/mepedia": "mepedia (node)",
  "packages/protocol": "protocol (node)",
  "packages/slack": "slack (node)",
  "packages/vectors": "vectors (node)",
  tools: "tools (node)",
  "tools/chat": "chat (node)",
};

/** The workspace packages with no Vitest project, and why. A change to one still selects the projects that depend on it. */
export const WITHOUT_PROJECT: Readonly<Record<string, string>> = {
  ".railway": "the Railway project as code, which the Railway CLI plans",
  "apps/desktop": "the Tauri CLI alone; the app is the Rust workspace in src-tauri/, whose tests gate.yml's rust job runs",
  "crypto/mobile-check": "a phone app that runs the binding on mobile.yml's emulator and simulator",
  "crypto/wasm": "the WebAssembly module, whose tests gate.yml's rust job runs",
  "packages/growth": "a helper the tests of other packages import, with no tests of its own",
};

/**
 * Runs on every pull request: the repository's checks, whose tests read workflows, configs, docs and other packages' files rather than import
 * them, so no package graph says what they depend on. They take under a minute, beside parts that take several.
 */
export const ALWAYS: readonly string[] = ["tools"];

/**
 * A change under one of these runs every project: what every project loads (the crypto core's WebAssembly module, the patched packages, the
 * specs' vectors and data). Rare, and a needless run costs less than a missed one.
 */
export const EVERYTHING: readonly string[] = ["crypto/", "docs/specs/", "patches/"];

/**
 * The root files that are inputs of every project: the workspace and its lockfile, the TypeScript base configs, the Vitest workspace, the
 * formatter's config and the Node pin. Any other root file (.gitignore, .editorconfig, the gitleaks files, AGENTS.md) is read by the repository's
 * checks alone, so a change to one runs those.
 */
export const GLOBAL_ROOT_FILES: readonly string[] = [
  ".nvmrc",
  "biome.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "tsconfig.json",
  "vitest.config.ts",
];

/**
 * Paths outside every workspace package that only ALWAYS's tests read (besides READS): a change there alone runs only those. The workflows and
 * CI's scripts are here: the repository's checks read them as text, and this selection's own tests live in tools/src/ci. The full suite runs on
 * main's nightly run and on a hand-started one, never on a pull request for these.
 */
export const ONLY_ALWAYS: readonly string[] = [".github/", ".workspace/", "apps/desktop/", "apps/site/", "assets/", "docs/", "scripts/", "tools/ci/"];

/**
 * The specs' prose, which EVERYTHING's `docs/specs/` leaves to READS: the vector files, the OpenAPI document and the tool catalogue beside it are
 * data every project loads, but of the text only the repository's checks and the few tests READS lists read a line (a repo check finds each by the
 * spec path it names), so a change to a spec's wording or to a note of a change runs those alone.
 */
export const SPEC_PROSE = /^docs\/specs\/.+\.md$/;

/**
 * What a project's tests read or run outside its own package and the packages it depends on, as files or folders (ending in /). A repo check
 * finds such paths in each project's files and fails on one that selects no project here.
 */
export const READS: Readonly<Record<string, readonly string[]>> = {
  "apps/browser": ["apps/edge/src/", "tools/src/test-tmp/"],
  "apps/api": [
    "apps/dash-gate/src/releases.ts",
    "apps/review/src/",
    "tools/ci/key-origins.sh",
    "tools/ci/rust.sh",
    "tools/ci/rust_checks.py",
    "tools/ci/toolchain.sh",
    "tools/ci/toolchain/lock.json",
    "tools/deps.allowlist.json",
    "tools/package.json",
    "tools/src/dev-env/main.ts",
    "tools/src/deps-check.ts",
    "tools/src/test-tmp/",
  ],
  "apps/app": [
    "apps/bench/src/views/",
    "apps/dash-gate/src/gate.ts",
    "apps/desktop/src-tauri/",
    "apps/edge/src/",
    "apps/extension/src/",
    "apps/hub/content/skills/",
    "apps/hub/keys/",
    "apps/keys/src/config.ts",
    "apps/keys/src/page/protocol.ts",
    "docs/specs/device-host/v1.md",
    "packages/cli/src/namespaces/",
    "tools/ci/rust.sh",
    "tools/dev-qa/groups-phone.ts",
    "tools/dev-qa/groups-run.ts",
    "tools/src/dev-env/key-set.ts",
    "tools/src/ingest-eval/muse-bench/",
    "tools/src/test-tmp/",
  ],
  "apps/bench": ["apps/edge/vitest.worker.ts", "tools/src/bench/fixtures/fixtures.json", "tools/src/bench/smoke.json", "tools/src/bench/daily/memory.json"],
  "apps/edge": [
    "apps/browser/src/broker/",
    "apps/extension/src/",
    "apps/extension/test/real-edge/stack/",
    "apps/extension/test/workerd/",
    "apps/keyrelease/",
    "tools/chat/src/",
    "tools/chat/test/workerd/",
  ],
  "apps/extension": [
    "apps/api/src/cors.ts",
    "apps/browser/test-fixtures/",
    "apps/app/package.json",
    "apps/app/src/core/auth/",
    "apps/app/src/core/companion/",
    "apps/app/src/core/config/",
    "apps/app/src/core/browser/",
    "apps/app/src/core/chat/",
    "apps/app/src/core/device/",
    "apps/app/src/core/pairing/",
    "apps/app/src/core/platform/",
    "apps/app/src/features/chat/browser/live/",
    "apps/app/src/i18n/",
    "apps/app/test-support/",
    "apps/browser/src/broker/",
    "apps/edge/src/box-host.ts",
    "apps/edge/src/box/chrome-grant.ts",
    "apps/edge/src/box/chrome-session.ts",
    "apps/edge/src/box/chrome-start.ts",
    "apps/edge/src/box/life.ts",
    "apps/edge/src/box/mac-route.ts",
    "apps/edge/src/box/payments.ts",
    "apps/edge/src/box/platform.ts",
    "apps/edge/src/box/windows.ts",
    "apps/edge/src/connect.ts",
    "apps/edge/src/sylo.ts",
    "apps/edge/src/test-backend.ts",
    "tools/chat/src/sign-in.ts",
    "tools/src/test-tmp/",
  ],
  "apps/home": ["apps/desktop/src-tauri/Cargo.toml", "apps/hub/content/apps/", "apps/hub/src/", "docs/architecture/home.md", "tools/src/test-tmp/"],
  "apps/hub": [
    "apps/app/src/features/hub/seed/",
    "apps/app/src/features/hub/source.ts",
    "apps/app/assets/clay/",
    "apps/edge/src/hub-apps/",
    "apps/edge/src/pod-bundles/pod-seeds.fixture.json",
    "apps/edge/src/skills/seed-staging.ts",
    "docs/specs/hub/",
    "tools/src/test-tmp/",
  ],
  "apps/keys": ["tools/src/test-tmp/"],
  "apps/selfhost": ["apps/api/Dockerfile", "tools/src/test-tmp/"],
  "apps/evalgate": ["apps/edge/vitest.worker.ts"],
  "apps/keyrelease": ["apps/edge/vitest.worker.ts"],
  "apps/link": ["apps/edge/vitest.worker.ts"],
  "apps/review": ["apps/edge/vitest.worker.ts"],
  "apps/signin-lab": ["apps/edge/vitest.worker.ts"],
  "packages/cli": ["apps/browser/test-fixtures/", "apps/edge/src/", "docs/OWNERSHIP.md", "docs/specs/commands/v1.md", "tools/src/test-tmp/"],
  "packages/loop": [
    "apps/edge/src/look-gate.ts",
    "apps/edge/src/model/",
    "apps/edge/src/standing-ask.ts",
    "apps/edge/src/turn-host.ts",
    "apps/hub/content/skills/",
    "tools/src/test-tmp/",
  ],
  "packages/mepedia": ["apps/edge/src/", "packages/loop/src/"],
  "packages/protocol": [
    "docs/specs/client-protocol/changes/",
    "docs/specs/client-protocol/v1.md",
    "docs/specs/commands/v1.md",
    "tools/src/test-tmp/",
    "apps/desktop/src-tauri/host-core/tests/fixtures/stream/",
  ],
  "tools/chat": [
    "apps/edge/src/approvals.ts",
    "apps/edge/src/connect.ts",
    "apps/edge/src/fixtures/bench-history.json",
    "apps/edge/src/sylo.ts",
    "apps/edge/src/test-backend.ts",
    "apps/edge/src/test-clock.ts",
    "apps/edge/src/test-device.ts",
    "apps/edge/src/test-peers.ts",
    "apps/edge/src/test-two-people.ts",
    "apps/edge/src/turn-host.ts",
    "packages/loop/src/agent-run.ts",
    "packages/loop/src/testing.ts",
    "tools/src/test-tmp/",
  ],
  "packages/vectors": ["docs/specs/client-protocol/v1.md", "docs/specs/commands/v1.md"],
};

/** A share of the tests that CI runs as one run: whole projects, split into `shards` runs of balanced files (gate.yml's gate uses one). */
export interface Part {
  readonly name: string;
  readonly projects: readonly string[];
  readonly shards: number;
  /** Also runs `pnpm test:exit-code`: the part holding ALWAYS, so the guard runs on every pull request. */
  readonly exitCode?: true;
  /**
   * The shards are split by each file's measured seconds (tools/ci/timings.json, balance.ts), not by Vitest's `--shard`, which hands files out
   * by the hash of their path and leaves one shard half again as long as another.
   */
  readonly balanced?: true;
  /**
   * The part runs as one job unless the selection is larger than this many test files (counted from the timings table), or sharding is forced (a
   * batch into main, the nightly): a shard is then about ten minutes of tests, which is worth its own slot, install and checkout. Below it the one job
   * is cheaper for a pull request into dev, whose gate is advisory.
   */
  readonly shardOverFiles?: number;
}

/**
 * One part holding every project. A pull request into dev runs one job unless the tests its change relates to take more than one job's share of the time limit
 * (AFFECTED_JOB_SECONDS) or it selects every project and more than `shardOverFiles` test files; the batch into main,
 * the nightly and a hand-started run run three jobs of gate.yml's `tests` matrix, each the files that tools/ci/timings.json balances into it. A pull
 * request still runs only the projects its change selects (`selectTests`). `VITEST_MAX_WORKERS` in gate.yml is a job's worker count. The first (or only)
 * job also runs the static checks and proves a failing test fails the run.
 */
export const PARTS: readonly Part[] = [{ name: "tests", projects: Object.keys(PROJECTS), shards: 3, balanced: true, shardOverFiles: 1500, exitCode: true }];

/** What decides whether a part shards: the timings table's files (tools/ci/timings.json), and whether the run is the batch's or the nightly's. */
export interface ShardChoice {
  /** The test files the timings table lists, from the repository's root. */
  readonly timedFiles?: readonly string[];
  /** The batch into main, the nightly and a hand-started run shard whenever the part does. */
  readonly always?: boolean;
  /** A lane's pull request into dev: unless it selects every project, its jobs run only the tests the change relates to (affected.ts). */
  readonly affected?: boolean;
  /** About how many seconds of tests those are, by the timings table (affectedSeconds): with the first job's static steps, the run is one job per AFFECTED_JOB_SECONDS. */
  readonly affectedSeconds?: number;
}

/**
 * The most one job of an affected run takes, in the timings table's seconds, the first job's static steps (FIRST_SHARD_SECONDS) counted in. A second of the
 * table takes up to 0.6 s of a job on a busy `sylo-pr` host, so this is at most about 40 of the job's 60 minutes, beside about 5 of setting up.
 */
export const AFFECTED_JOB_SECONDS = 4000;

/**
 * What the first (or only) job of a lane's pull request into dev does besides tests, in the table's seconds: the static steps, and the desktop app's lint when
 * the change asks for it. It holds for a selection of every project too; the batch and the nightly run no such lint there, and split evenly.
 * Measured on 23 December 2026 on two wide changes: 23 minutes (the desktop's rustfmt and Clippy 14 of them, the typecheck 6), which left the tests cut off.
 */
export const FIRST_SHARD_SECONDS = 2400;

/** The files of `timedFiles` these projects hold: a file belongs to the project whose folder is the longest prefix of its path. */
export function testFilesOf(projects: readonly string[], timedFiles: readonly string[]): string[] {
  const folders = Object.keys(PROJECTS);
  const selected = new Set(projects);
  return timedFiles.filter((file) => {
    const owner = folders.filter((dir) => file.startsWith(`${dir}/`)).sort((a, b) => b.length - a.length)[0];
    return owner !== undefined && selected.has(owner);
  });
}

/** How many test files these projects hold, by the timings table. */
export function countTestFiles(projects: readonly string[], timedFiles: readonly string[]): number {
  return testFilesOf(projects, timedFiles).length;
}

/** One run of a part: the changes job of gate.yml prints these as JSON, and the checks job runs the first. */
export interface PartRun {
  /** The part's name, with the shard when it has several (`edge 2/5`). */
  readonly name: string;
  /** The part's projects this run selected, by folder. */
  readonly projects: readonly string[];
  /** Vitest's `--shard`, `<index>/<count>`, when the part has several. */
  readonly shard?: string;
  /** The shard's files come from the timings table (the part's `balanced`), not from Vitest's `--shard`. */
  readonly balanced?: true;
  /** What the first shard's job does besides tests, in the timings table's seconds (FIRST_SHARD_SECONDS): every shard carries it, so all split the files alike. */
  readonly firstHolds?: number;
  readonly exitCode: boolean;
  /** Runs the test files the change relates to, or its shard of them, not the whole projects (affected.ts). */
  readonly affected?: true;
  /** Also runs the static checks (Biome, the typecheck, the vectors, the dependency checks): the part's first or only job. */
  readonly lint: boolean;
}

/** The projects a change runs, by folder, and why, for the log. */
export interface Selection {
  readonly projects: readonly string[];
  readonly why: readonly string[];
}

/** A workspace package: its folder from the repository's root and the folders of the workspace packages it depends on, in any group. */
export interface WorkspacePackage {
  readonly dir: string;
  readonly dependsOn: readonly string[];
}

interface Manifest {
  readonly name?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

/** The `packages` globs of pnpm-workspace.yaml: the `- ` items after `packages:`, until the next top-level key. */
export function workspaceGlobs(yaml: string): string[] {
  const lines = yaml.split(/\r?\n/);
  const start = lines.indexOf("packages:");
  if (start === -1) {
    throw new Error("pnpm-workspace.yaml has no packages list");
  }
  const globs: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const [, item] = line.match(/^\s+- ["']?([^"'\s]+)["']?\s*$/) ?? [];
    if (item !== undefined) {
      globs.push(item);
    } else if (/^\S/.test(line)) {
      break;
    }
  }
  return globs;
}

/** The workspace's packages, from each one's manifest by folder: what each depends on, through `workspace:` versions. */
export function workspaceFrom(manifests: ReadonlyMap<string, Manifest>): WorkspacePackage[] {
  const dirs = new Map([...manifests].map(([dir, manifest]) => [manifest.name, dir]));
  return [...manifests].map(([dir, manifest]) => {
    const groups = [manifest.dependencies, manifest.devDependencies, manifest.optionalDependencies, manifest.peerDependencies];
    const linked = groups.flatMap((group) => Object.entries(group ?? {}).filter(([, version]) => version.startsWith("workspace:")));
    return { dir, dependsOn: [...new Set(linked.map(([name]) => dirs.get(name)).filter((found) => found !== undefined))].sort() };
  });
}

/** The workspace's packages in the checkout at `root`, as pnpm-workspace.yaml lists them: a folder, or each folder with a manifest under `<dir>/*`. */
export function readWorkspace(root: string): WorkspacePackage[] {
  const manifests = new Map<string, Manifest>();
  for (const glob of workspaceGlobs(readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"))) {
    const dirs = glob.endsWith("/*")
      ? readdirSync(join(root, glob.slice(0, -2)), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => `${glob.slice(0, -1)}${entry.name}`)
      : [glob];
    for (const dir of dirs.filter((found) => existsSync(join(root, found, "package.json")))) {
      manifests.set(dir, JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as Manifest);
    }
  }
  return workspaceFrom(manifests);
}

const under = (path: string, rule: string): boolean => (rule.endsWith("/") ? path.startsWith(rule) : path === rule);

/** The workspace package a path belongs to: the one with the deepest folder holding it. */
export function packageOf(path: string, workspace: readonly WorkspacePackage[]): string | undefined {
  const holding = workspace.filter((pkg) => path.startsWith(`${pkg.dir}/`)).map((pkg) => pkg.dir);
  return holding.sort((a, b) => b.length - a.length)[0];
}

/** A package and every workspace package that depends on it, however indirectly. */
export function withDependents(dir: string, workspace: readonly WorkspacePackage[]): Set<string> {
  const found = new Set([dir]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const pkg of workspace) {
      if (!found.has(pkg.dir) && pkg.dependsOn.some((dependency) => found.has(dependency))) {
        found.add(pkg.dir);
        grew = true;
      }
    }
  }
  return found;
}

const ALL_PROJECTS = Object.keys(PROJECTS).sort();

/**
 * The projects a pull request changing `changed` (paths from the repository's root) runs: ALWAYS; for a path in a workspace package, that
 * package's project and those of the packages depending on it; the projects READS names it for; and every project for a path under EVERYTHING,
 * at the root, or under nothing this maps, since a needless run costs less than a missed one.
 */
export function selectTests(changed: readonly string[], workspace: readonly WorkspacePackage[]): Selection {
  const selected = new Set(ALWAYS);
  const why: string[] = [];
  for (const path of changed) {
    const found = projectsFor(path, workspace);
    if ("all" in found) {
      return everything(found.all);
    }
    for (const project of found.projects) {
      selected.add(project);
    }
    why.push(`${path}: ${found.projects.length === 0 ? "nothing beyond what always runs" : found.projects.join(", ")}`);
  }
  return { projects: [...selected].sort(), why };
}

/** The projects a change to one path runs besides ALWAYS, or why it runs every project. */
function projectsFor(path: string, workspace: readonly WorkspacePackage[]): { readonly projects: readonly string[] } | { readonly all: string } {
  const rootFile = !path.includes("/");
  const runsAll = EVERYTHING.filter((rule) => !(SPEC_PROSE.test(path) && rule === "docs/specs/"));
  if (runsAll.some((rule) => under(path, rule)) || (rootFile && GLOBAL_ROOT_FILES.includes(path))) {
    return { all: `${path} runs every project.` };
  }
  const pkg = packageOf(path, workspace);
  const hits = new Set(pkg === undefined ? [] : withDependents(pkg, workspace));
  for (const [project, reads] of Object.entries(READS)) {
    if (reads.some((rule) => under(path, rule))) {
      hits.add(project);
    }
  }
  if (pkg === undefined && hits.size === 0 && !rootFile && !ONLY_ALWAYS.some((rule) => under(path, rule))) {
    return { all: `${path} is in no package this selection maps, so every project runs.` };
  }
  return { projects: [...hits].filter((dir) => dir in PROJECTS).sort() };
}

/** How many jobs a part's chosen projects take, and whether they run only the tests the change relates to. */
function shardsOf(part: Part, chosen: readonly string[], choice: ShardChoice): { readonly shards: number; readonly affected: boolean } {
  // With no table to count by, or a forced shard, the part shards as it always did.
  if (choice.always === true || part.shardOverFiles === undefined || choice.timedFiles === undefined) {
    return { shards: part.shards, affected: false };
  }
  // An affected run (a lane's pull request into dev) runs only the tests the change relates to, so how many files its projects hold says nothing about its
  // size: three shards of whole projects ran a two-file change for 30 minutes each. It shards by the seconds of those tests; a selection of every project
  // (a global input) shards whole.
  if (choice.affected === true && chosen.length < part.projects.length) {
    return {
      shards: Math.min(part.shards, Math.max(1, Math.ceil(((choice.affectedSeconds ?? 0) + FIRST_SHARD_SECONDS) / AFFECTED_JOB_SECONDS))),
      affected: true,
    };
  }
  return { shards: countTestFiles(chosen, choice.timedFiles) <= part.shardOverFiles ? 1 : part.shards, affected: false };
}

/** CI's test jobs for the selected projects: each part holding one of them, once per shard, with only the selected projects in it. */
export function partRuns(projects: readonly string[], choice: ShardChoice = {}): PartRun[] {
  const selected = new Set(projects);
  return PARTS.flatMap((part): PartRun[] => {
    const chosen = part.projects.filter((project) => selected.has(project));
    if (chosen.length === 0) {
      return [];
    }
    const exitCode = part.exitCode === true;
    const { shards, affected } = shardsOf(part, chosen, choice);
    if (shards === 1) {
      return [
        { name: part.name, projects: chosen, exitCode, lint: true, ...(choice.affected === true && choice.always !== true ? { affected: true as const } : {}) },
      ];
    }
    const lane = choice.affected === true && choice.always !== true;
    // The guard and the static checks run once, in the part's first job.
    return Array.from({ length: shards }, (_, at) => {
      const shard = `${at + 1}/${shards}`;
      return {
        name: `${part.name} ${shard}`,
        projects: chosen,
        shard,
        ...(part.balanced === true ? { balanced: true as const, ...(lane ? { firstHolds: FIRST_SHARD_SECONDS } : {}) } : {}),
        exitCode: exitCode && at === 0,
        ...(affected ? { affected: true as const } : {}),
        lint: at === 0,
      };
    });
  });
}

/** `vitest run` for a part's job: its projects by name, its shard, and `extra` (the quarantined tests it leaves out, quarantine.ts). */
export function vitestArgs(run: Pick<PartRun, "projects" | "shard">, extra: readonly string[] = []): string[] {
  const projects = run.projects.map((project) => {
    const name = PROJECTS[project];
    if (name === undefined) {
      throw new Error(`${project} is no Vitest project`);
    }
    return ["--project", name];
  });
  if (projects.length === 0) {
    throw new Error("a part's run names no project");
  }
  if (run.shard !== undefined && !/^[1-9]\d*\/[1-9]\d*$/.test(run.shard)) {
    throw new Error(`${run.shard} isn't a shard (<index>/<count>)`);
  }
  return ["run", ...projects.flat(), ...(run.shard === undefined ? [] : [`--shard=${run.shard}`]), ...extra];
}

/** Reads one entry of the changes job's `test-parts` output, as the checks job gets it. */
export function parsePartRun(json: string): PartRun {
  const run = JSON.parse(json) as Partial<PartRun>;
  if (typeof run.name !== "string" || !Array.isArray(run.projects) || run.projects.some((project) => typeof project !== "string")) {
    throw new Error("a part's run needs a name and its projects");
  }
  if (run.shard !== undefined && typeof run.shard !== "string") {
    throw new Error("a part's shard is <index>/<count>");
  }
  if (run.balanced !== undefined && (run.balanced !== true || run.shard === undefined)) {
    throw new Error("a part's balanced run needs a shard");
  }
  if (run.firstHolds !== undefined && (run.balanced !== true || !Number.isFinite(run.firstHolds) || run.firstHolds < 0)) {
    throw new Error("what a part's first shard holds is a number of seconds, of a balanced run");
  }
  return {
    name: run.name,
    projects: run.projects,
    ...(run.shard === undefined ? {} : { shard: run.shard }),
    ...(run.balanced === true ? { balanced: true as const } : {}),
    ...(run.firstHolds === undefined ? {} : { firstHolds: run.firstHolds }),
    exitCode: run.exitCode === true,
    ...(run.affected === true ? { affected: true as const } : {}),
    lint: run.lint === true,
  };
}

/** Reads the changes job's whole `test-parts` output: the test jobs' entries. */
export function parsePartRuns(json: string): PartRun[] {
  const runs: unknown = JSON.parse(json);
  if (!Array.isArray(runs)) {
    throw new Error("test-parts is a list of the test jobs' entries");
  }
  return runs.map((run) => parsePartRun(JSON.stringify(run)));
}

/** Where gate.yml runs the frontend performance cases: their own job, a step of the tests job, or nowhere, as the change doesn't need them. */
export type FrontendPerformanceIn = "job" | "tests" | "none";

/**
 * Where the frontend performance cases run, when the change needs them: in the tests job's affected entry (a lane's pull request into dev that is one job),
 * which runs the static checks too, so they wait for no runner slot of their own; in their own job on every other run, a wide affected one's shards
 * included, whose first job has the static checks and a full share of the tests to fit in its time limit.
 */
export function frontendPerformanceIn(required: boolean, runs: readonly PartRun[]): { readonly where: FrontendPerformanceIn; readonly why: string } {
  if (!required) {
    return { where: "none", why: "The change can't reach what the frontend performance cases measure, so they don't run." };
  }
  const affected = runs.find((run) => run.lint && run.affected === true && run.shard === undefined);
  return affected === undefined
    ? { where: "job", why: "The frontend performance cases run in their own job: no test job is a lane's whole affected run." }
    : { where: "tests", why: `The frontend performance cases run in the test job ${affected.name}, the lane's affected run.` };
}

/** A job's result as `needs` gives it to the job that needs it. */
export interface NeedResult {
  readonly result: string;
  readonly outputs?: Readonly<Record<string, string>>;
}

/** Whether `test-parts` holds the entry the tests job runs the frontend performance cases in: a lane's whole affected run, which runs the static checks too. */
function hasAffectedEntry(testParts: string | undefined): boolean {
  try {
    const runs: unknown = JSON.parse(testParts ?? "[]");
    return Array.isArray(runs) && runs.some((run: Partial<PartRun> | null) => run?.lint === true && run.affected === true && run.shard === undefined);
  } catch {
    return false;
  }
}

/**
 * Where the changes job said the frontend performance cases run, or undefined, with the problem added, when it didn't say whether they're required or said a
 * place that contradicts it: `none` exactly when they're not, and `tests` only with the entry whose step runs them.
 */
function frontendPerformanceWhere(outputs: Readonly<Record<string, string | undefined>>, problems: string[]): FrontendPerformanceIn | undefined {
  const frontend = outputs["frontend-performance"];
  if (frontend !== "true" && frontend !== "false") {
    problems.push("changes did not say whether frontend-performance was required");
    return undefined;
  }
  const where = outputs["frontend-performance-in"] ?? "";
  const allowed: readonly string[] = frontend === "true" ? ["job", "tests"] : ["none"];
  if (!allowed.includes(where)) {
    problems.push(`changes said frontend-performance=${frontend} but frontend-performance-in=${where}`);
    return undefined;
  }
  if (where === "tests" && !hasAffectedEntry(outputs["test-parts"])) {
    problems.push("changes said the frontend performance cases run in the tests job, but no test job is a lane's affected run");
    return undefined;
  }
  return where as FrontendPerformanceIn;
}

/**
 * Why gate.yml's `checks` job fails, from its `needs`: every job it needs must have passed, but the tests, which may be skipped when the changes
 * job passed and selected none, and the frontend-performance job, skipped when the changes job said the cases run nowhere or in the tests job, which
 * then must have passed. Empty when `checks` passes; a cancelled or skipped part fails it, as GitHub counts a skipped check as passed.
 */
export function checksProblems(needs: Readonly<Record<string, NeedResult>>): string[] {
  const problems: string[] = [];
  for (const job of ["changes", "tests", "frontend-performance"]) {
    if (needs[job] === undefined) {
      problems.push(`checks needs the ${job} job`);
    }
  }
  const changes: NeedResult | undefined = needs.changes;
  const where = changes?.result === "success" ? frontendPerformanceWhere(changes.outputs ?? {}, problems) : undefined;
  // The cases' run in the tests job is proof only when that job ran: a selection of none can't skip it then.
  const noTests = changes?.result === "success" && changes.outputs?.["test-parts"] === "[]" && where !== "tests";
  for (const [job, { result }] of Object.entries(needs)) {
    const notNeeded = result === "skipped" && (job === "tests" ? noTests : job === "frontend-performance" && (where === "none" || where === "tests"));
    if (result !== "success" && !notNeeded) {
      problems.push(`${job}: ${result}`);
    }
  }
  return problems;
}

/** Vitest's own entry, run with this Node and no shell, so the projects' names (spaces, brackets) pass as they are. */
export function vitestEntry(root: string): string {
  return join(dirname(createRequire(join(root, "package.json")).resolve("vitest/package.json")), "vitest.mjs");
}

/** How a Vitest run ended: its exit status (null when it was killed or never started), and what it wrote when the caller captured it. */
export interface VitestRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** The signal that ended it, and why it could not be started or was stopped (a captured output past CAPTURE_LIMIT is ENOBUFS). */
  readonly signal?: NodeJS.Signals | null;
  readonly error?: Error;
}

/**
 * The most a captured run may write. Node's default is 1 MiB, past which it kills the child and reports no status: a listing of every test file,
 * as absolute paths and once per project, comes near that, and a JSON listing passes it.
 */
export const CAPTURE_LIMIT = 256 * 1024 * 1024;

/**
 * Runs Vitest from `root`. Every part's job and the exit-code guard run it through here, so the guard's proof that a failing test fails the
 * run covers the parts' runs too.
 */
export function runVitest(root: string, args: readonly string[], options: { readonly env?: NodeJS.ProcessEnv; readonly capture?: boolean } = {}): VitestRun {
  const run = spawnSync(process.execPath, [vitestEntry(root), ...args], {
    cwd: root,
    env: options.env ?? process.env,
    encoding: "utf8",
    stdio: options.capture === true ? "pipe" : "inherit",
    maxBuffer: CAPTURE_LIMIT,
  });
  return {
    status: run.status,
    stdout: run.stdout ?? "",
    stderr: run.stderr ?? "",
    signal: run.signal,
    ...(run.error === undefined ? {} : { error: run.error }),
  };
}

const COMMIT = /^[0-9a-f]{40}$/;
const NO_COMMIT = /^0{40}$/;

/**
 * The paths the commits after `before` up to `after` changed, renames as a removal and an addition; undefined when there's no `before` to
 * compare with (an all-zero id, or a commit this clone lacks), and every project runs then.
 */
export function changedPaths(before: string, after: string, git: Git = runGit): string[] | undefined {
  if (!COMMIT.test(before) || NO_COMMIT.test(before) || !COMMIT.test(after)) {
    return undefined;
  }
  try {
    git(["cat-file", "-e", `${before}^{commit}`]);
  } catch {
    return undefined;
  }
  return git(["diff", "--name-only", "--no-renames", before, after])
    .split("\n")
    .filter((line) => line !== "");
}

/** The lockfile outside its catalogs, importers, packages and snapshots: the settings, overrides and patches that change what every package resolves to. */
function lockfileHeader(text: string): string {
  const kept: string[] = [];
  let skipping = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      skipping = /^(?:catalogs|importers|packages|snapshots):/.test(line);
    }
    if (!skipping) {
      kept.push(line);
    }
  }
  return kept.join("\n");
}

/**
 * `changed` with pnpm-lock.yaml replaced by the manifest of each workspace package whose installed dependencies differ between `before` and `after`
 * (its closure in the lockfile, devDependencies included, as its tests run with them), so one added dependency runs that package and its dependents
 * and not every project. The lockfile stays in the list, and so runs every project, when the root's own closure or the lockfile's settings, overrides or patches differ, or either lockfile can't be read.
 */
export function narrowLockfile(changed: readonly string[], before: string, after: string, workspace: readonly WorkspacePackage[], git: Git = runGit): string[] {
  if (!changed.includes("pnpm-lock.yaml")) {
    return [...changed];
  }
  try {
    const was = git(["show", `${before}:pnpm-lock.yaml`]);
    const now = git(["show", `${after}:pnpm-lock.yaml`]);
    if (lockfileHeader(was) !== lockfileHeader(now)) {
      return [...changed];
    }
    const closure = (lockfile: string, dir: string): string => lockfileClosure(lockfile, [dir], "with-dev").join("\n");
    if (closure(was, ".") !== closure(now, ".")) {
      return [...changed];
    }
    const moved = workspace.map((pkg) => pkg.dir).filter((dir) => closure(was, dir) !== closure(now, dir));
    return [...changed.filter((path) => path !== "pnpm-lock.yaml"), ...moved.map((dir) => `${dir}/package.json`)];
  } catch {
    return [...changed];
  }
}

/** Every project, for a push to main or a pull request with nothing to compare with. */
export function everything(why: string): Selection {
  return { projects: ALL_PROJECTS, why: [why] };
}
