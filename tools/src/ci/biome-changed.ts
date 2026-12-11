import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix } from "node:path";

/** The kinds of file Biome reads, as scripts/prepush.sh's Biome step lists them, so a lane's pull request into dev checks what prepush checked. */
export const BIOME_KINDS: readonly string[] = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".json", ".jsonc", ".css", ".html", ".grit"];

/**
 * What changes how Biome judges files other than itself, by name at any depth: its configuration (a nested biome.json is read too); the files
 * `vcs.useIgnoreFile` reads; .gitattributes, whose `eol` sets the bytes a checkout writes for the formatter; .editorconfig, read once biome.json turns
 * `useEditorconfig` on; a package.json, which noUndeclaredDependencies judges every import under it by (the root's also holds the `lint` script); a
 * tsconfig, which Biome's resolver reads.
 */
const EVERY_VERDICT_NAMES = /^(?:biome\.jsonc?|\.gitignore|\.ignore|\.gitattributes|\.editorconfig|package\.json|tsconfig(?:\.[\w-]+)?\.json)$/;

/** The same by path from the root: the plugins biome.json loads, and Biome's version, which the workspace's catalogue pins and the lockfile resolves. */
const EVERY_VERDICT_PATHS: readonly string[] = ["tools/biome/", "pnpm-lock.yaml", "pnpm-workspace.yaml"];

/** package.json's `lint` script after `biome` (a test holds them equal): the whole repository's check, which every run but a lane's into dev makes. */
export const LINT_EVERYTHING: readonly string[] = ["ci", "--error-on-warnings", "."];

/** What prepush.sh adds for a branch's files: a file biome.json leaves out is skipped, not an error, and after `--` no path reads as an option. */
const CHANGED_FILES: readonly string[] = ["ci", "--error-on-warnings", "--no-errors-on-unmatched", "--files-ignore-unknown=true", "--"];

/** What the Biome step of a lane's pull request into dev checks: the whole repository, or the changed files Biome reads (none, for a change of docs alone). */
export type BiomeTargets =
  | { readonly kind: "everything"; readonly why: string }
  | { readonly kind: "files"; readonly files: readonly string[]; readonly why: string };

/** Whether a change to this path (from the repository's root) can change Biome's verdict on another file. */
export function changesOtherVerdicts(path: string): boolean {
  return EVERY_VERDICT_NAMES.test(posix.basename(path)) || EVERY_VERDICT_PATHS.some((rule) => (rule.endsWith("/") ? path.startsWith(rule) : path === rule));
}

/**
 * What Biome checks for the paths a change touched (undefined when there's no commit to compare with): the whole repository when one of them changes how
 * Biome judges other files, deleted or not; else those that exist (`isFile`) and are of a kind Biome reads. A rule whose verdict on an unchanged file turns
 * on a changed one (a type another file's promise rules read) is left to the batch into main, which checks the whole repository.
 */
export function biomeTargets(changed: readonly string[] | undefined, isFile: (path: string) => boolean): BiomeTargets {
  if (changed === undefined) {
    return { kind: "everything", why: "There's no commit to compare with, so Biome checks the whole repository." };
  }
  const wide = changed.find(changesOtherVerdicts);
  if (wide !== undefined) {
    return { kind: "everything", why: `${wide} can change how Biome judges other files, so it checks the whole repository.` };
  }
  const files = changed.filter((path) => BIOME_KINDS.some((kind) => path.endsWith(kind)) && isFile(path));
  if (files.length === 0) {
    return { kind: "files", files, why: "No file Biome reads changed." };
  }
  return { kind: "files", files, why: `Biome checks the ${files.length} changed files it reads:\n${files.map((file) => `  ${file}`).join("\n")}` };
}

/** Biome's arguments for the targets, or undefined when there's nothing to check. */
export function biomeArgs(targets: BiomeTargets): string[] | undefined {
  if (targets.kind === "everything") {
    return [...LINT_EVERYTHING];
  }
  return targets.files.length === 0 ? undefined : [...CHANGED_FILES, ...targets.files];
}

/** How one Biome run ended: its exit status (null when it was killed or never started) and the error that kept it from starting. */
export interface BiomeRun {
  readonly status: number | null;
  readonly error?: NodeJS.ErrnoException;
}

/** Biome's own entry, run with this Node and no shell, so a path passes as it is, on Windows as on Linux. */
export function biomeEntry(root: string): string {
  return join(dirname(createRequire(join(root, "package.json")).resolve("@biomejs/biome/package.json")), "bin", "biome");
}

/** Runs Biome from `root` with the arguments given, its output to this process's. */
export function spawnBiome(root: string): (args: readonly string[]) => BiomeRun {
  const entry = biomeEntry(root);
  return (args) => {
    const run = spawnSync(process.execPath, [entry, ...args], { cwd: root, stdio: "inherit" });
    return { status: run.status, ...(run.error === undefined ? {} : { error: run.error }) };
  };
}

// The command line was longer than the system takes (E2BIG from Linux's execve, ENAMETOOLONG from Windows' CreateProcess).
const TOO_LONG = new Set(["E2BIG", "ENAMETOOLONG"]);

/**
 * Checks the targets and returns the exit status: Biome's, 1 when it didn't run to the end, 0 when there's nothing to check. Files too many for one
 * command line on this system are checked as the whole repository, never split into runs nor left out.
 */
export function checkWithBiome(targets: BiomeTargets, run: (args: readonly string[]) => BiomeRun, log: (line: string) => void): number {
  log(targets.why);
  const args = biomeArgs(targets);
  if (args === undefined) {
    return 0;
  }
  let ran = run(args);
  if (targets.kind === "files" && TOO_LONG.has(ran.error?.code ?? "")) {
    log(`The ${targets.files.length} files don't fit on one command line here, so Biome checks the whole repository.`);
    ran = run([...LINT_EVERYTHING]);
  }
  if (ran.error !== undefined) {
    log(`Biome didn't run: ${ran.error.message}`);
  }
  return ran.status ?? 1;
}

/** Whether a path from the repository's root is a file in the checkout at `root`: what Biome can read of a change (a deleted file is not). */
export const fileIn =
  (root: string) =>
  (path: string): boolean =>
    statSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true;
