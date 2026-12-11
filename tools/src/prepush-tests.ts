import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECTS, packageOf, readWorkspace, runVitest, selectTests, vitestArgs, type WorkspacePackage, withDependents } from "./ci/tests.ts";
import { extraTests } from "./prepush-guards.ts";
import { relatedTests } from "./prepush-related.ts";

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

/** Where the picked projects' test files are: their own folders, and the edge's workerd project also runs the extension's link tests and the loop's. */
function testFolders(projects: readonly string[]): string[] {
  return projects.includes("apps/edge") ? [...projects, "apps/extension/test/workerd"] : [...projects];
}

function runTests(root: string, picked: PrepushTests, changed: readonly string[], base: string): number {
  if (picked.projects.length === 0) {
    process.stdout.write(`${picked.why.join("\n")}\n`);
    return 0;
  }
  process.stdout.write(`Projects: ${picked.projects.map((project) => PROJECTS[project]).join(", ")}\n`);
  // As a pull request's run: heavy cases left to main's full run skip here too.
  // PREPUSH_TESTS: prepush builds only the release crypto module, so a test needing the test build (sylo_crypto_vectors.wasm) skips here and runs in the gate.
  const env = { ...process.env, SYLO_TESTS: "pull-request", PREPUSH_TESTS: "1" };
  const cap = Number(process.env.PREPUSH_TEST_CAP ?? FAN_OUT_CAP);
  // The import graph answers in seconds; Vitest's --changed transforms every test file of the projects first (minutes), so it is the fallback for what the graph can't judge.
  const graph = relatedTests(root, changed, testFolders(picked.projects));
  const related =
    graph === undefined
      ? runVitest(root, ["list", "--filesOnly", "--changed", base, ...vitestArgs({ projects: picked.projects }).slice(1)], { env, capture: true })
      : { status: 0, stdout: graph.join("\n") };
  // `vitest list` names a file once per project, as "[project] path"
  const relatedFiles = [
    ...new Set(
      related.stdout
        .split("\n")
        .map((line) => line.replace(/^\[[^\]]+\] /, ""))
        .filter((line) => line.trim() !== ""),
    ),
  ];
  const capHit = related.status === 0 && relatedFiles.length > cap;
  // Guard tests the selection did not already pick, in projects this run has.
  const extras = extraTests(changed, capHit, (path) => existsSync(join(root, path))).filter(
    (path) => !relatedFiles.includes(path) && picked.projects.some((project) => path.startsWith(`${project}/`)),
  );
  const runExtras = (): number => (extras.length === 0 ? 0 : (runVitest(root, vitestArgs({ projects: picked.projects }, extras), { env }).status ?? 1));
  if (capHit) {
    const own = changed.filter((path) => isTestFile(path) && existsSync(join(root, path)));
    process.stdout.write(
      `${relatedFiles.length} test files import what changed, more than prepush's ${cap}: running the ${own.length} test file(s) the branch changed itself and ${extras.length} guard test(s); the nightly runs the rest.\n`,
    );
    const ownStatus = own.length === 0 ? 0 : (runVitest(root, vitestArgs({ projects: picked.projects }, own), { env }).status ?? 1);
    return ownStatus || runExtras();
  }
  if (related.status === 0) {
    // The list above is what --changed selects: one run of those files and the guards, not a second start that works the same graph out again.
    const files = [...new Set([...relatedFiles, ...extras])];
    return files.length === 0 ? 0 : (runVitest(root, vitestArgs({ projects: picked.projects }, files), { env }).status ?? 1);
  }
  const status = runVitest(root, vitestArgs({ projects: picked.projects }, ["--changed", base, "--passWithNoTests"]), { env }).status ?? 1;
  return status || runExtras();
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
