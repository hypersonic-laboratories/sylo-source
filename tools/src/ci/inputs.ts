import { posix } from "node:path";
import { type Git, runGit } from "../deploy/changes.ts";

/**
 * Files most dependency changes touch: a change to them counts for a set of jobs only when it changes what those jobs build from, a package
 * they resolve to, a workspace line about one, or the allowlist beyond its npm packages (the crates the gates read).
 */
export const SHARED_INPUTS: readonly string[] = ["pnpm-lock.yaml", "pnpm-workspace.yaml", "tools/deps.allowlist.json"];

const COMMIT = /^[0-9a-f]{40}$/;
const NO_COMMIT = /^0{40}$/;
const RUNTIME_GROUPS: ReadonlySet<string> = new Set(["dependencies", "optionalDependencies"]);
const DEV_GROUPS: ReadonlySet<string> = new Set([...RUNTIME_GROUPS, "devDependencies"]);
const DEPENDENCY = /^('[^']+'|[^'\s:]+): (\S+)$/;

/** A shared input that can't be read as expected: the jobs run then. */
export class InputFormatError extends Error {
  override readonly name = "InputFormatError";
}

/** Whether the jobs should run, and why, for the log. */
export interface Decision {
  readonly run: boolean;
  readonly why: string;
}

type Dependencies = [name: string, version: string][];

function unquote(text: string): string {
  return text.startsWith("'") && text.endsWith("'") ? text.slice(1, -1) : text;
}

/** The lines of one top-level section of a lockfile, without its heading. */
function section(lines: readonly string[], name: string): string[] {
  const start = lines.indexOf(`${name}:`);
  if (start === -1) {
    throw new InputFormatError(`no ${name} section`);
  }
  const end = lines.findIndex((line, at) => at > start && /^\S/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

/**
 * A section's entries (keys two spaces in), each with its lines. A key too long for one line is written `? key` with its value after `: `; the
 * value's first line is given back as the entry's first, indented as it is under a plain key.
 */
function entries(lines: readonly string[]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let current: string[] = [];
  for (const line of lines) {
    if (/^ {2}\? /.test(line)) {
      current = [];
      found.set(unquote(line.slice(4).trim()), current);
    } else if (/^ {2}: /.test(line)) {
      current.push(`    ${line.slice(4)}`);
    } else if (/^ {2}\S/.test(line)) {
      current = [];
      found.set(unquote(line.trim().replace(/:( \{\})?$/, "")), current);
    } else if (line.trim() !== "") {
      current.push(line);
    }
  }
  return found;
}

/** An entry's lines under the dependency groups named in `groups`. */
function groupLines(lines: readonly string[], groups: ReadonlySet<string>): string[] {
  let inGroup = false;
  return lines.filter((line) => {
    if (/^ {4}\S/.test(line)) {
      inGroup = groups.has(line.trim().replace(/:.*$/, ""));
      return false;
    }
    return inGroup;
  });
}

/** An importer's dependencies in `groups`: each name six spaces in, its resolved `version:` eight. */
function importerDependencies(lines: readonly string[], groups: ReadonlySet<string>): Dependencies {
  const found: Dependencies = [];
  let name: string | undefined;
  for (const line of groupLines(lines, groups)) {
    if (/^ {6}\S/.test(line)) {
      name = unquote(line.trim().replace(/:$/, ""));
    } else if (name !== undefined && /^ {8}version: /.test(line)) {
      found.push([name, line.trim().slice("version: ".length)]);
    }
  }
  return found;
}

/** A snapshot's dependencies that run with it: `name: version`, six spaces in. */
function snapshotDependencies(lines: readonly string[]): Dependencies {
  return groupLines(lines, RUNTIME_GROUPS).map((line) => {
    const [, name, version] = line.trim().match(DEPENDENCY) ?? [];
    if (name === undefined || version === undefined) {
      throw new InputFormatError(`can't read the dependency ${line.trim()}`);
    }
    return [unquote(name), version];
  });
}

/** Each importer's lines and each snapshot's runtime dependencies, from a version 9 pnpm-lock.yaml read as text by indentation. */
function readLockfile(text: string): { readonly importers: Map<string, string[]>; readonly snapshots: Map<string, Dependencies> } {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== "lockfileVersion: '9.0'") {
    throw new InputFormatError(`expected lockfileVersion '9.0', found ${lines[0] ?? "nothing"}`);
  }
  const snapshots = new Map([...entries(section(lines, "snapshots"))].map(([key, body]) => [key, snapshotDependencies(body)]));
  return { importers: entries(section(lines, "importers")), snapshots };
}

/** Which of a root workspace package's dependencies count: those it runs with, or its devDependencies too, for a package whose tests run. */
export type RootGroups = "runtime" | "with-dev";

/**
 * What `roots` build or run from, as the lockfile's sorted `name@version` keys (peers included): the roots' dependencies (with `with-dev`, their
 * devDependencies too), the runtime dependencies of the workspace packages they link to, and everything those depend on at run time.
 */
export function lockfileClosure(lockfile: string, roots: readonly string[], rootGroups: RootGroups): string[] {
  const { importers, snapshots } = readLockfile(lockfile);
  const found = new Set<string>();
  const visited = new Set<string>();
  const pending: string[] = [];
  const visit = (importer: string, groups: ReadonlySet<string>): void => {
    if (visited.has(importer)) {
      return;
    }
    visited.add(importer);
    const lines = importers.get(importer);
    if (lines === undefined) {
      throw new InputFormatError(`no importer ${importer}`);
    }
    for (const [dependency, version] of importerDependencies(lines, groups)) {
      if (version.startsWith("link:")) {
        visit(posix.normalize(posix.join(importer, version.slice("link:".length))), RUNTIME_GROUPS);
      } else {
        pending.push(`${dependency}@${version}`);
      }
    }
  };
  for (const importer of roots) {
    visit(importer, rootGroups === "with-dev" ? DEV_GROUPS : RUNTIME_GROUPS);
  }
  for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
    if (found.has(key)) {
      continue;
    }
    found.add(key);
    const dependencies = snapshots.get(key);
    if (dependencies === undefined) {
      throw new InputFormatError(`no snapshot ${key}`);
    }
    pending.push(...dependencies.map(([dependency, version]) => `${dependency}@${version}`));
  }
  return [...found].sort();
}

/** A lockfile key's package name: what comes before the `@` that starts its version. */
export function packageName(key: string): string {
  return key.slice(0, key.indexOf("@", 1));
}

/** pnpm-workspace.yaml's lines whose key or list item is one of `names`: a catalog pin, an override or a build permission of one. */
export function workspaceLines(yaml: string, names: ReadonlySet<string>): string[] {
  return yaml.split(/\r?\n/).filter((line) => {
    const [, name] = line.match(/^\s*(?:- )?['"]?(@?[^'"\s:@]+)['"]?(?::|\s*$)/) ?? [];
    return name !== undefined && names.has(name);
  });
}

/** The allowlist without its npm packages' entries, which only the npm dependency check reads. */
export function allowlistBeyondNpm(json: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new InputFormatError("tools/deps.allowlist.json isn't JSON", { cause: error });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new InputFormatError("tools/deps.allowlist.json isn't an object");
  }
  return JSON.stringify(Object.entries(parsed).filter(([name]) => name !== "packages"));
}

/** What decides whether a set of jobs runs. */
export interface JobInputs {
  /** Glob paths from the repository's root: any change to one runs the jobs. */
  readonly inputs: readonly string[];
  /** What the jobs build from in one commit's SHARED_INPUTS, read by path; equal for two commits when a change to them doesn't reach the jobs. */
  readonly fingerprint: (read: (path: string) => string) => string;
  /** For the log: what the jobs build from or check ("the binding's jobs build from"), and what happens when they run ("the jobs run"). */
  readonly what: string;
  readonly runs: string;
}

function changed(git: Git, before: string, after: string, paths: readonly string[]): string[] {
  const pathspecs = paths.map((path) => `:(glob)${path}`);
  return git(["diff", "--name-only", "--no-renames", before, after, "--", ...pathspecs])
    .split("\n")
    .filter((line) => line !== "");
}

/**
 * Whether the commits after `before` up to `after` change what a set of jobs builds from: its inputs, or, through SHARED_INPUTS, its
 * fingerprint. The jobs run when there's no `before` to compare with, or a shared input can't be read: a needless run costs less than a missed one.
 */
export function inputsChanged(before: string, after: string, jobs: JobInputs, git: Git = runGit): Decision {
  if (!COMMIT.test(before) || NO_COMMIT.test(before) || !COMMIT.test(after)) {
    return { run: true, why: `There's no commit ${before} to compare with, so ${jobs.runs}.` };
  }
  try {
    git(["cat-file", "-e", `${before}^{commit}`]);
  } catch {
    return { run: true, why: `This clone lacks ${before}, so ${jobs.runs}.` };
  }
  const inputs = changed(git, before, after, jobs.inputs);
  if (inputs.length > 0) {
    return { run: true, why: `What ${jobs.what} changed:\n${inputs.join("\n")}` };
  }
  const shared = changed(git, before, after, SHARED_INPUTS);
  if (shared.length === 0) {
    return { run: false, why: `Nothing ${jobs.what} changed.` };
  }
  const reader = (commit: string) => (path: string) => {
    try {
      return git(["show", `${commit}:${path}`]);
    } catch (error) {
      throw new InputFormatError(`${commit} has no ${path}`, { cause: error });
    }
  };
  try {
    return jobs.fingerprint(reader(before)) === jobs.fingerprint(reader(after))
      ? { run: false, why: `${shared.join(", ")} changed, but nothing ${jobs.what}.` }
      : { run: true, why: `${shared.join(", ")} changed what ${jobs.what}.` };
  } catch (error) {
    if (error instanceof InputFormatError) {
      return { run: true, why: `A shared input couldn't be read (${error.message}), so ${jobs.runs}.` };
    }
    throw error;
  }
}
