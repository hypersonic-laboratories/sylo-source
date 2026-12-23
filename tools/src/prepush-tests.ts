import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inThisRun, listTestFiles, vitestListing } from "./ci/balance.ts";
import { type RetryIo, retryIo, runRetrying } from "./ci/flaky.ts";
import { readKnownRed } from "./ci/known-red.ts";
import { PROJECTS, packageOf, readWorkspace, runVitest, selectTests, vitestArgs, type WorkspacePackage, withDependents } from "./ci/tests.ts";
import { extraTests, pinsSource } from "./prepush-guards.ts";
import { relatedTests, testFolders } from "./prepush-related.ts";

export const HELP = `Usage: node tools/src/prepush-tests.ts <plan|run|dependents> < changed-paths

What scripts/prepush.sh tests for a branch: the Vitest projects test:changed selects (tools/src/ci/tests.ts), nothing for a change to docs alone,
and the crypto crates whose own tests the branch's changes can fail. Paths come one per line on stdin. plan prints one fact per line
(project, wasm, crate) and runs nothing; run <base> runs the selected projects as a pull request's run does, and in them only the test files that
changed since <base> or import a file that did (Vitest's --changed): a whole project, the app's, is minutes. dependents reads the folders of the
TypeScript projects a branch changed instead, and prints every workspace package depending on one of them, however indirectly, one per line:
prepush typechecks those too, from the same graph test:changed walks.`;

/** The crypto crates (folder under crypto/ and package name) whose \`--lib\` tests prepush runs when a file of the folder changed. */
export const CRYPTO_CRATES: Readonly<Record<string, string>> = {
  "crypto/core": "sylo-crypto-core",
  "crypto/native": "sylo-crypto-native",
  "crypto/wasm": "sylo-crypto-wasm",
};

/**
 * The repository checks' project (ALWAYS in a pull request's selection) holds tests of CI's Linux tools, workflows and configs, which fail on a
 * developer's Mac whatever the branch changed, and run a minute and a half: here it runs only when the branch changed a file of tools/.
 */
const CHECKS_PROJECT = "tools";

export interface PrepushTests {
  readonly projects: readonly string[];
  readonly wasm: boolean;
  readonly crates: readonly string[];
  readonly why: readonly string[];
}

export function prepushTests(changed: readonly string[], workspace: readonly WorkspacePackage[]): PrepushTests {
  const crates = Object.entries(CRYPTO_CRATES)
    .filter(([dir]) => changed.some((path) => path.startsWith(`${dir}/`)))
    .map(([, name]) => name);
  const selection = selectTests(changed, workspace);
  const projects = selection.projects.filter((project) => project !== CHECKS_PROJECT || changed.some((path) => path.startsWith("tools/")));
  // The crypto module is built from crypto/core; every project of a package that depends on the WebAssembly package loads it.
  const needers = withDependents("crypto/wasm", workspace);
  const wasm = projects.some((project) => needers.has(project) && project !== "crypto/wasm");
  return { projects, wasm, crates, why: selection.why };
}

/**
 * The workspace packages that depend, however indirectly, on the package holding one of `dirs` (TypeScript project folders), less those packages
 * themselves: a change to a package's types can fail the typecheck of a package importing it, which a typecheck of the changed projects alone misses.
 */
export function typecheckDependents(dirs: readonly string[], workspace: readonly WorkspacePackage[]): string[] {
  const found = new Set<string>();
  const own = new Set<string>();
  for (const dir of dirs) {
    const pkg = packageOf(`${dir}/`, workspace);
    if (pkg === undefined) {
      continue;
    }
    own.add(pkg);
    for (const dependent of withDependents(pkg, workspace)) {
      found.add(dependent);
    }
  }
  return [...found].filter((dir) => !own.has(dir)).sort();
}

/** More related test files than this and a branch runs only the test files it changed itself: a widely imported file would run a project for the better part of an hour. */
export const FAN_OUT_CAP = 150;

const isTestFile = (path: string): boolean => /\.test\.[cm]?[jt]sx?$/.test(path);

/** The branch dev-gate checks, as GitHub names it on a push. */
const DEV_REF = "refs/heads/dev";

/** As a pull request's run: heavy cases left to main's full run skip here too. PREPUSH_TESTS: prepush builds only the release crypto module, so a test needing the test build (sylo_crypto_vectors.wasm) skips here and runs in the gate. */
const RUN_ENV = { SYLO_TESTS: "pull-request", PREPUSH_TESTS: "1" };

export function runTests(
  root: string,
  picked: PrepushTests,
  changed: readonly string[],
  base: string,
  io: RetryIo = retryIo((args, env) => runVitest(root, args, { env }).status ?? 1),
): number {
  if (picked.projects.length === 0) {
    process.stdout.write(`${picked.why.join("\n")}\n`);
    return 0;
  }
  process.stdout.write(`Projects: ${picked.projects.map((project) => PROJECTS[project]).join(", ")}\n`);
  const env = { ...process.env, ...RUN_ENV };
  // The gate's own run of a part (flaky.ts): one retry, the known reds, and a failure when a given file never ran. A branch is judged by its base's list, so
  // it can't excuse its own failure; dev's own check by the list dev holds, every change to which was a pull request of its own.
  const known = readKnownRed(root, process.env.GITHUB_REF === DEV_REF ? undefined : base);
  const start = (extra: readonly string[], files: readonly string[]): number =>
    runRetrying(
      { name: "prepush", projects: picked.projects },
      root,
      vitestArgs({ projects: picked.projects }, extra),
      { ...io, vitest: (args, more) => io.vitest(args, { ...RUN_ENV, ...more }) },
      known,
      files,
    );
  const runFiles = (files: readonly string[]): number => (files.length === 0 ? 0 : start(files, files));
  const cap = Number(process.env.PREPUSH_TEST_CAP ?? FAN_OUT_CAP);
  // The import graph answers in seconds; Vitest's --changed transforms every test file of the projects first (minutes), so it is the fallback for what the graph can't judge.
  const graph = relatedTests(root, changed, testFolders(picked.projects));
  const listing = graph === undefined ? vitestListing(root, picked.projects, { env, changedSince: base }) : undefined;
  const relatedFiles = graph ?? listing?.files ?? [];
  const answered = listing === undefined || listing.run.status === 0;
  const onDisk = (path: string): boolean => existsSync(join(root, path));
  // The graph and the guard list name files by path; Vitest's list, made with this run's environment, says which of them the projects' configs run here.
  const runnable = listTestFiles(root, picked.projects, env);
  const here = (files: readonly string[]): string[] => {
    const found = inThisRun(files, runnable, onDisk);
    if (found.leftOut.length > 0) {
      process.stdout.write(`Left out of this run by the projects' configs: ${found.leftOut.join(", ")}\n`);
    }
    return found.files;
  };
  const capHit = answered && relatedFiles.length > cap;
  // Guard tests the selection did not already pick, in projects this run has.
  const named = extraTests(changed, capHit, onDisk).filter((path) => picked.projects.some((project) => path.startsWith(`${project}/`)));
  const extras = [...new Set([...named, ...runnable.filter(pinsSource)])].filter((path) => !relatedFiles.includes(path));
  if (capHit) {
    const own = here(changed.filter((path) => isTestFile(path) && onDisk(path)));
    const guards = here(extras);
    process.stdout.write(
      `${relatedFiles.length} test files import what changed, more than prepush's ${cap}: running the ${own.length} test file(s) the branch changed itself and ${guards.length} guard test(s); the nightly runs the rest.\n`,
    );
    return runFiles(own) || runFiles(guards);
  }
  if (answered) {
    // The list above is what --changed selects: one run of those files and the guards, not a second start that works the same graph out again.
    const files = here([...new Set([...relatedFiles, ...extras])]);
    if (files.length === 0) {
      process.stdout.write("Nothing to test: no test file this run holds is related to the change.\n");
    }
    return runFiles(files);
  }
  return start(["--changed", base, "--passWithNoTests"], []) || runFiles(here(extras));
}

function main(argv: readonly string[]): number {
  const mode = argv[0];
  if (mode !== "plan" && mode !== "run" && mode !== "dependents") {
    process.stderr.write(`${HELP}\n`);
    return 2;
  }
  const base = argv[1];
  if (mode === "run" && base === undefined) {
    process.stderr.write(`${HELP}\n`);
    return 2;
  }
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const changed = readFileSync(0, "utf8")
    .split("\n")
    .filter((line) => line !== "");
  if (mode === "dependents") {
    for (const dir of typecheckDependents(changed, readWorkspace(root))) {
      process.stdout.write(`${dir}\n`);
    }
    return 0;
  }
  const picked = prepushTests(changed, readWorkspace(root));
  if (mode === "plan") {
    for (const project of picked.projects) {
      process.stdout.write(`project\t${project}\n`);
    }
    process.stdout.write(`wasm\t${picked.wasm ? 1 : 0}\n`);
    for (const crate of picked.crates) {
      process.stdout.write(`crate\t${crate}\n`);
    }
    return 0;
  }
  return runTests(root, picked, changed, base ?? "");
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
