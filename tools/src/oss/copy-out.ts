import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { workspaceGlobs } from "../ci/tests.ts";
import { copyLeavesOut, type Dangling, danglingLinks, formatDangling, MARKDOWN } from "./dangling.ts";
import { readMachines, readOtherProducts, readPeople } from "./internal.ts";
import { licenceFiles, mitImportsOfAgpl } from "./licences.ts";
import { readOwnHosts } from "./own-hosts.ts";
import { classifyPath } from "./paths.ts";
import { PRUNED, type PruneContext, pruneFile, workspaceFolders } from "./prune.ts";
import { publicFiles } from "./public.ts";
import { formatFinding, type ScrubFinding, scrubFile } from "./scrub.ts";

// The public copy: the tracked files the path lists let through (the root files listing the workspace pruned of what stays, prune.ts), plus the
// licence files and the copy's own CI (public.ts), written to a folder with no git history at all. It refuses to write while the scrubber finds
// anything or an MIT package depends on an AGPL one, so a copy is never half clean.

/** A copied file written pruned (prune.ts): its bytes as written, and how many of its lines named a path the copy leaves out. */
export interface PrunedFile {
  readonly bytes: Uint8Array;
  readonly linesRemoved: number;
}

/** What goes and what stays, before the scrubber reads anything: the files that go, those that stay counted by reason, and those written pruned. */
export interface CopySelection {
  readonly copied: readonly string[];
  readonly leftOut: ReadonlyMap<string, number>;
  readonly pruned: ReadonlyMap<string, PrunedFile>;
}

export interface CopyPlan extends CopySelection {
  readonly tracked: number;
  readonly added: ReadonlyMap<string, Uint8Array>;
  readonly findings: readonly ScrubFinding[];
  readonly mitProblems: readonly string[];
  // Relative Markdown links to what the copy leaves out: listed, and kept from growing by the change check, but no blocker of a copy yet.
  readonly links: readonly Dangling[];
}

export function trackedFiles(repoRoot: string): string[] {
  return execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
    .split("\0")
    .filter((path) => path !== "");
}

// A tracked file deleted in the working tree has nothing to read, nor has a symlink; `--to` refuses the first as an uncommitted change.
function readable(repoRoot: string, path: string): Buffer | undefined {
  const stat = lstatSync(join(repoRoot, path), { throwIfNoEntry: false });
  return stat === undefined || stat.isSymbolicLink() ? undefined : readFileSync(join(repoRoot, path));
}

/** What the pruners ask, from the tracked files: paths.ts's verdict on a path, and the workspace's packages by name, from their manifests. */
export function pruneContext(files: readonly string[], read: (path: string) => string | undefined): PruneContext {
  const yaml = files.includes("pnpm-workspace.yaml") ? read("pnpm-workspace.yaml") : undefined;
  const dirs = new Map<string, string>();
  for (const dir of yaml === undefined ? [] : workspaceFolders(workspaceGlobs(yaml), files)) {
    const manifest = read(`${dir}/package.json`);
    const name = manifest === undefined ? undefined : (JSON.parse(manifest) as { readonly name?: unknown }).name;
    if (typeof name === "string") {
      dirs.set(name, dir);
    }
  }
  return { leftOut: (path) => !classifyPath(path).included, packageDir: (name) => dirs.get(name) };
}

export function selectCopy(repoRoot: string, files: readonly string[]): CopySelection {
  const copied: string[] = [];
  const leftOut = new Map<string, number>();
  for (const path of files) {
    const verdict = classifyPath(path);
    if (verdict.included) {
      copied.push(path);
    } else {
      leftOut.set(verdict.reason, (leftOut.get(verdict.reason) ?? 0) + 1);
    }
  }
  const pruned = new Map<string, PrunedFile>();
  const text = (path: string): string | undefined => readable(repoRoot, path)?.toString("utf8");
  const context = pruneContext(files, text);
  for (const path of copied.filter((each) => each in PRUNED)) {
    const before = text(path);
    const after = before === undefined ? before : pruneFile(path, before, context);
    if (before !== undefined && after !== undefined && after !== before) {
      pruned.set(path, { bytes: new TextEncoder().encode(after), linesRemoved: before.split("\n").length - after.split("\n").length });
    }
  }
  return { copied, leftOut, pruned };
}

export function planCopy(repoRoot: string, files: readonly string[], year: number): CopyPlan {
  const selection = selectCopy(repoRoot, files);
  const findings: ScrubFinding[] = [];
  const products = readOtherProducts(repoRoot);
  const people = readPeople(repoRoot);
  const machines = readMachines(repoRoot);
  const ownHosts = readOwnHosts(repoRoot);
  const licences = licenceFiles(repoRoot, year);
  const ownFiles = publicFiles(repoRoot);
  const twice = [...ownFiles.keys()].filter((path) => licences.has(path));
  if (twice.length > 0) {
    throw new Error(`the copy adds a file twice: ${twice.join(", ")}`);
  }
  const added = new Map([...licences, ...ownFiles]);
  // The scrubber reads what will be written: a pruned file's bytes, not the file here, and each file the copy adds, at its path there.
  for (const path of selection.copied) {
    const bytes = selection.pruned.get(path)?.bytes ?? readable(repoRoot, path);
    if (bytes !== undefined) {
      findings.push(...scrubFile(path, bytes, products, people, ownHosts, machines));
    }
  }
  for (const [path, bytes] of added) {
    findings.push(...scrubFile(path, bytes, products, people, ownHosts, machines));
  }
  const clashes = selection.copied.filter((path) => added.has(path));
  if (clashes.length > 0) {
    throw new Error(`the copy adds files this repository already tracks: ${clashes.join(", ")}`);
  }
  const mitProblems = mitImportsOfAgpl((dir) => readFileSync(join(repoRoot, dir, "package.json"), "utf8"));
  const copied = new Set(selection.copied);
  const leavesOut = copyLeavesOut(
    [...selection.copied, ...added.keys()],
    files.filter((path) => !copied.has(path)),
  );
  const links = [...selection.copied, ...added.keys()]
    .filter((path) => MARKDOWN.test(path))
    .flatMap((path) => {
      const bytes = added.get(path) ?? selection.pruned.get(path)?.bytes ?? readable(repoRoot, path);
      return bytes === undefined ? [] : danglingLinks(path, new TextDecoder().decode(bytes), leavesOut);
    });
  return { ...selection, tracked: files.length, added, findings, mitProblems, links };
}

/** The copy's verdict on a path a link names, from this repository's tracked files and the files the copy adds, for the change check. */
export function leftOutByCopy(repoRoot: string, files: readonly string[], year: number): (path: string) => boolean {
  const copied = files.filter((path) => classifyPath(path).included);
  const added = [...licenceFiles(repoRoot, year).keys(), ...publicFiles(repoRoot).keys()];
  const kept = new Set(copied);
  return copyLeavesOut(
    [...copied, ...added],
    files.filter((path) => !kept.has(path)),
  );
}

export function report(plan: CopyPlan): string[] {
  const lines = [
    `${plan.tracked} tracked files: ${plan.copied.length} go, ${plan.tracked - plan.copied.length} stay, ${plan.added.size} added (${[...plan.added.keys()].join(", ")})`,
  ];
  for (const [reason, count] of [...plan.leftOut].sort((a, b) => b[1] - a[1])) {
    lines.push(`  stay ${String(count).padStart(5)}  ${reason}`);
  }
  for (const [path, file] of plan.pruned) {
    lines.push(`  pruned ${path}: ${file.linesRemoved} lines naming what stays`);
  }
  for (const problem of plan.mitProblems) {
    lines.push(`MIT: ${problem}`);
  }
  lines.push(findingsSummary(plan.findings));
  lines.push(...plan.findings.map(formatFinding));
  lines.push(`${plan.links.length} links in Markdown files to what the copy leaves out (listed, not refused)`);
  lines.push(...plan.links.map(formatDangling));
  return lines;
}

export function findingsSummary(findings: readonly ScrubFinding[]): string {
  const byRule = new Map<string, number>();
  for (const finding of findings) {
    byRule.set(finding.rule, (byRule.get(finding.rule) ?? 0) + 1);
  }
  const files = new Set(findings.map((finding) => finding.path)).size;
  return `${findings.length} findings in ${files} files${byRule.size > 0 ? ` (${[...byRule].map(([rule, n]) => `${rule} ${n}`).join(", ")})` : ""}`;
}

// The target must be new or empty, and outside the repository, so the copy can't pick up this repository's .git or write into it.
export function checkTarget(repoRoot: string, target: string): string | undefined {
  const inside = relative(resolve(repoRoot), resolve(target));
  if (inside === "" || (!inside.startsWith("..") && !isAbsolute(inside))) {
    return "the target is inside this repository";
  }
  if (existsSync(target) && readdirSync(target).length > 0) {
    return "the target folder isn't empty";
  }
  return undefined;
}

// What stops a copy, and the dry run's exit code: anything the scrubber finds, and an MIT package depending on an AGPL one, as the copy's MIT
// licence would then promise what the AGPL beneath it takes back.
export function blockers(plan: CopyPlan): string[] {
  return [
    ...(plan.findings.length > 0 ? [`the scrubber found ${plan.findings.length} things to fix first`] : []),
    ...(plan.mitProblems.length > 0 ? [`the licence check found ${plan.mitProblems.length} AGPL dependencies of MIT packages to fix first`] : []),
  ];
}

export function writeCopy(repoRoot: string, plan: CopyPlan, target: string): void {
  const problem = checkTarget(repoRoot, target);
  if (problem !== undefined) {
    throw new Error(problem);
  }
  const blocking = blockers(plan);
  if (blocking.length > 0) {
    throw new Error(blocking.join("; "));
  }
  for (const path of plan.copied) {
    const from = join(repoRoot, path);
    const to = join(target, path);
    mkdirSync(dirname(to), { recursive: true });
    const stat = lstatSync(from);
    if (stat.isSymbolicLink()) {
      symlinkSync(readlinkSync(from), to);
      continue;
    }
    writeFileSync(to, plan.pruned.get(path)?.bytes ?? readFileSync(from));
    chmodSync(to, stat.mode & 0o777);
  }
  for (const [path, bytes] of plan.added) {
    mkdirSync(dirname(join(target, path)), { recursive: true });
    writeFileSync(join(target, path), bytes);
  }
}
