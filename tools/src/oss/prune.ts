import { posix } from "node:path";
import ts from "typescript";
import { lockfileClosure } from "../ci/inputs.ts";
import { workspaceGlobs } from "../ci/tests.ts";

// The root files listing the workspace's packages, projects, scripts and dependencies go without the entries naming a path the copy leaves out, as
// do CI's timings table and the two checks that list paths by name; and the edge's config without the company's phone line. A pruner removes whole
// lines and rewrites nothing else, and throws with the file and line on a shape it doesn't know, so no file goes half pruned.

/** What a pruner asks of the copy: whether it leaves a repository path out (paths.ts decides), and a workspace package's folder by its name. */
export interface PruneContext {
  readonly leftOut: (path: string) => boolean;
  readonly packageDir: (name: string) => string | undefined;
}

/** A file that isn't shaped as its pruner expects. */
export class PruneShapeError extends Error {
  override readonly name = "PruneShapeError";
}

const shapeError = (file: string, at: number, expected: string, found: string): PruneShapeError =>
  new PruneShapeError(`${file}:${at + 1}: expected ${expected}, found ${JSON.stringify(found)}`);

const DEPENDENCY_GROUPS: readonly string[] = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const LOCKFILE_GROUPS: ReadonlySet<string> = new Set(["dependencies", "devDependencies", "optionalDependencies"]);

/** The files written pruned, by path from the root, each with its pruner. */
export const PRUNED: Readonly<Record<string, (text: string, context: PruneContext) => string>> = {
  "pnpm-workspace.yaml": (text, context) => pruneWorkspace("pnpm-workspace.yaml", text, context),
  "tsconfig.json": (text, context) => pruneReferences("tsconfig.json", text, context),
  "tools/tsconfig.json": (text, context) => pruneReferences("tools/tsconfig.json", text, context),
  "vitest.config.ts": (text, context) => pruneProjects("vitest.config.ts", text, context),
  "package.json": (text, context) => prunePackage("package.json", text, context),
  "tools/package.json": (text, context) => prunePackage("tools/package.json", text, context),
  "apps/api/package.json": (text, context) => prunePackage("apps/api/package.json", text, context),
  "apps/app/package.json": (text, context) => prunePackage("apps/app/package.json", text, context),
  "pnpm-lock.yaml": (text, context) => pruneLockfile("pnpm-lock.yaml", text, context),
  "apps/edge/wrangler.jsonc": (text) => pruneEdgeConfig("apps/edge/wrangler.jsonc", text),
  "tools/ci/timings.json": (text, context) => pruneTimings("tools/ci/timings.json", text, context),
  // Two checks that list paths by name, the owners of a paid call and the Workers whose aliases are walked: here every entry, in the copy those it holds.
  "tools/src/paid-calls.test.ts": (text, context) => pruneListed("tools/src/paid-calls.test.ts", text, context, { list: "OWNERS", path: keyPath }),
  "tools/src/edge-aliases.test.ts": (text, context) => pruneListed("tools/src/edge-aliases.test.ts", text, context, { list: "WORKERS", path: urlPath }),
};

export function pruneFile(path: string, text: string, context: PruneContext): string {
  const pruner = PRUNED[path];
  if (pruner === undefined) {
    throw new Error(`${path} is not a file the copy prunes`);
  }
  if (text.includes("\r")) {
    throw new PruneShapeError(`${path}: expected LF line endings`);
  }
  return pruner(text, context);
}

function withoutLines(lines: readonly string[], drop: ReadonlySet<number>): string {
  return lines.filter((_, at) => !drop.has(at)).join("\n");
}

function lineAt(lines: readonly string[], at: number): string {
  return lines[at] ?? "";
}

// JSON allows no comma after the last item: when the last one goes, the one now last loses its comma, the one byte rewritten.
function dropLastComma(lines: string[], items: readonly number[], drop: ReadonlySet<number>): void {
  const last = items.at(-1);
  const kept = items.filter((at) => !drop.has(at)).at(-1);
  if (last !== undefined && kept !== undefined && drop.has(last)) {
    lines[kept] = lineAt(lines, kept).replace(/,$/, "");
  }
}

function parseJson(file: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new PruneShapeError(`${file} isn't JSON (${error instanceof Error ? error.message : String(error)})`, { cause: error });
  }
}

function unquote(text: string): string {
  return text.length >= 2 && text.startsWith("'") && text.endsWith("'") ? text.slice(1, -1) : text;
}

/**
 * The workspace's package folders among `files`, as pnpm-workspace.yaml's globs list them: a folder, or each folder one level under `<dir>/*`,
 * that holds a package.json. `readWorkspace` in tools/src/ci/tests.ts reads the same globs from a checkout's folders.
 */
export function workspaceFolders(globs: readonly string[], files: Iterable<string>): string[] {
  const manifests = new Set([...files].filter((path) => path.endsWith("/package.json")).map((path) => path.slice(0, -"/package.json".length)));
  return globs.flatMap((glob) => {
    const parent = glob.endsWith("/*") ? glob.slice(0, -2) : undefined;
    if (/[*?!{[]/.test(parent ?? glob)) {
      throw new PruneShapeError(`pnpm-workspace.yaml: the glob ${glob} isn't a folder or <folder>/*`);
    }
    if (parent === undefined) {
      return manifests.has(glob) ? [glob] : [];
    }
    return [...manifests].filter((dir) => dir.startsWith(`${parent}/`) && !dir.slice(parent.length + 1).includes("/")).sort();
  });
}

/** A folder of the workspace: what the copy decides for its manifest decides for the package. */
const manifestOf = (dir: string): string => (dir === "." || dir === "" ? "package.json" : `${dir}/package.json`);

/** The packages list's folders that the copy leaves out; a glob is kept, as it matches only what the copy holds. */
function pruneWorkspace(file: string, text: string, context: PruneContext): string {
  const lines = text.split("\n");
  const start = lines.indexOf("packages:");
  if (start === -1 || lines.indexOf("packages:", start + 1) !== -1) {
    throw new PruneShapeError(`${file}: expected one top-level "packages:" list`);
  }
  const items: string[] = [];
  const drop = new Set<number>();
  for (let at = start + 1; at < lines.length && /^\s/.test(lineAt(lines, at)); at += 1) {
    const [, , item] = lineAt(lines, at).match(/^ {2}- (["']?)([^"'\s]+)\1$/) ?? [];
    if (item === undefined) {
      throw shapeError(file, at, `"  - <folder or glob>" in the packages list`, lineAt(lines, at));
    }
    items.push(item);
    if (!/[*?!{[]/.test(item) && context.leftOut(manifestOf(item))) {
      drop.add(at);
    }
  }
  // The test selection reads the same list: a reading that differs from it is a shape this pruner doesn't know.
  if (JSON.stringify(items) !== JSON.stringify(workspaceGlobs(text))) {
    throw new PruneShapeError(`${file}: the packages list reads as ${JSON.stringify(items)} here and as ${JSON.stringify(workspaceGlobs(text))} to the tests`);
  }
  if (items.length === 0 || drop.size === items.length) {
    throw new PruneShapeError(`${file}: the packages list would be empty`);
  }
  return withoutLines(lines, drop);
}

/** A list of one item a line, between its opening line and its closing one: each item's line. */
function listLines(file: string, lines: readonly string[], open: RegExp, item: RegExp, shape: string): number[] {
  const opens = lines.flatMap((line, at) => (open.test(line) ? [at] : []));
  const [first] = opens;
  if (first === undefined || opens.length > 1) {
    throw new PruneShapeError(`${file}: expected one line matching ${open.source}, found ${opens.length}`);
  }
  const items: number[] = [];
  for (let at = first + 1; at < lines.length; at += 1) {
    if (/^\s*\],?$/.test(lineAt(lines, at))) {
      if (items.length === 0) {
        throw new PruneShapeError(`${file}:${at + 1}: expected a list of ${shape}, found an empty one`);
      }
      return items;
    }
    if (!item.test(lineAt(lines, at))) {
      throw shapeError(file, at, `${shape}, one a line`, lineAt(lines, at));
    }
    items.push(at);
  }
  throw new PruneShapeError(`${file}:${first + 1}: the list opened here never closes`);
}

/** The project references whose tsconfig the copy leaves out: a folder's `tsconfig.json`, or the file a reference names. */
function pruneReferences(file: string, text: string, context: PruneContext): string {
  const dir = posix.dirname(file);
  const lines = text.split("\n");
  const reference = /^\s*\{ "path": "([^"\\]+)" \},?$/;
  const items = listLines(file, lines, /^\s*"references": \[$/, reference, `{ "path": "<path>" }`);
  const drop = new Set(
    items.filter((at) => {
      const target = posix.join(dir, lineAt(lines, at).match(reference)?.[1] ?? "");
      return context.leftOut(target.endsWith(".json") ? target : `${target}/tsconfig.json`);
    }),
  );
  if (drop.size === items.length) {
    throw new PruneShapeError(`${file}: every project reference would be pruned`);
  }
  dropLastComma(lines, items, drop);
  const pruned = withoutLines(lines, drop);
  // Read back as JSON, the file must be what it was less those references, in the same order.
  const before = parseJson(file, text) as { readonly references?: readonly unknown[] };
  const kept = new Set(items.filter((at) => !drop.has(at)).map((at) => items.indexOf(at)));
  const expected = { ...before, references: (before.references ?? []).filter((_, index) => kept.has(index)) };
  if (JSON.stringify(parseJson(file, pruned)) !== JSON.stringify(expected)) {
    throw new PruneShapeError(`${file}: pruned, it reads as more than the file less its references`);
  }
  return pruned;
}

/** The root Vitest config's projects whose config the copy leaves out. */
function pruneProjects(file: string, text: string, context: PruneContext): string {
  const lines = text.split("\n");
  const project = /^\s*"([^"\\]+)",?$/;
  const items = listLines(file, lines, /^\s*projects: \[$/, project, `"<project folder>",`);
  const names = items.map((at) => lineAt(lines, at).match(project)?.[1] ?? "");
  const drop = new Set(items.filter((_, index) => context.leftOut(`${names[index]}/vitest.config.ts`)));
  if (drop.size === items.length) {
    throw new PruneShapeError(`${file}: every project would be pruned`);
  }
  const pruned = withoutLines(lines, drop);
  // The test selection's own check reads the list in one match: it must find the same projects there, and the pruned ones gone.
  const read = (source: string): string[] => [...(source.match(/projects: \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(([, name = ""]) => name);
  const expected = names.filter((_, index) => !drop.has(items[index] ?? -1));
  if (JSON.stringify(read(text)) !== JSON.stringify(names) || JSON.stringify(read(pruned)) !== JSON.stringify(expected)) {
    throw new PruneShapeError(`${file}: the projects list reads as something other than its lines`);
  }
  return pruned;
}

/**
 * The repository files a package script runs or reads, relative to the package: each word of it that is a path to a script or a data file. A
 * script of which any is left out goes with it.
 */
export function scriptTargets(command: string): string[] {
  return command
    .split(/\s+/)
    .map((word) => word.replace(/^\.\//, ""))
    .filter((word) => /^[\w@.][\w@./-]*\.(?:[cm]?[jt]sx?|sh|py|json)$/.test(word));
}

const ENTRY = /^ {4}"([^"\\]+)": "((?:[^"\\]|\\.)*)",?$/;

/** A manifest group's entries, one a line, from the line after its opening to its closing one: each one's line, name and string value. */
function groupEntries(file: string, lines: readonly string[], open: number, group: string): { at: number; key: string; value: string }[] {
  const found: { at: number; key: string; value: string }[] = [];
  // The file is JSON, so the group closes: on its own closing line, or on a line this reading refuses.
  for (let at = open + 1; !/^ {2}\},?$/.test(lineAt(lines, at)); at += 1) {
    const [, key, value] = lineAt(lines, at).match(ENTRY) ?? [];
    if (key === undefined || value === undefined) {
      throw shapeError(file, at, `"<name>": "<string>" in "${group}", one a line`, lineAt(lines, at));
    }
    found.push({ at, key, value: JSON.parse(`"${value}"`) as string });
  }
  return found;
}

/** A package manifest's `workspace:` dependencies on packages the copy leaves out, and its scripts whose files it leaves out. */
function prunePackage(file: string, text: string, context: PruneContext): string {
  const dir = posix.dirname(file);
  const lines = text.split("\n");
  const manifest = parseJson(file, text) as Record<string, unknown>;
  const goes = (group: string, key: string, value: string): boolean => {
    if (group === "scripts") {
      return scriptTargets(value).some((target) => context.leftOut(posix.join(dir, target)));
    }
    if (!value.startsWith("workspace:")) {
      return false;
    }
    const found = context.packageDir(key);
    if (found === undefined) {
      throw new PruneShapeError(`${file}: ${key} is a workspace: dependency on no package of the workspace`);
    }
    return context.leftOut(manifestOf(found));
  };
  const drop = new Set<number>();
  const removed = new Map<string, ReadonlySet<string>>();
  for (const [open, line] of lines.entries()) {
    const [, group = ""] = line.match(/^ {2}"([A-Za-z]+)": \{$/) ?? [];
    if (group !== "scripts" && !DEPENDENCY_GROUPS.includes(group)) {
      continue;
    }
    const entries = groupEntries(file, lines, open, group);
    const gone = entries.filter((entry) => goes(group, entry.key, entry.value));
    if (entries.length > 0 && gone.length === entries.length) {
      throw new PruneShapeError(`${file}:${open + 1}: every entry of "${group}" would be pruned`);
    }
    for (const entry of gone) {
      drop.add(entry.at);
    }
    removed.set(group, new Set(gone.map((entry) => entry.key)));
    dropLastComma(
      lines,
      entries.map((entry) => entry.at),
      drop,
    );
  }
  const pruned = withoutLines(lines, drop);
  const expected = Object.fromEntries(
    Object.entries(manifest).map(([key, value]) => {
      const gone = removed.get(key);
      return [key, gone === undefined ? value : Object.fromEntries(Object.entries(value as object).filter(([name]) => !gone.has(name)))];
    }),
  );
  if (JSON.stringify(parseJson(file, pruned)) !== JSON.stringify(expected)) {
    throw new PruneShapeError(`${file}: pruned, it reads as more than the file less those entries`);
  }
  return pruned;
}

/** One entry of a lockfile section: its key, and its lines from the key's to its last, both included. */
export interface LockfileEntry {
  readonly key: string;
  readonly start: number;
  readonly end: number;
}

/** A top-level section of a lockfile: its heading's line and the line after its last (the next heading's, or the end). */
function sectionAt(file: string, lines: readonly string[], name: string): { readonly start: number; readonly end: number } | undefined {
  const start = lines.indexOf(`${name}:`);
  if (start === -1) {
    return undefined;
  }
  if (lines.indexOf(`${name}:`, start + 1) !== -1) {
    throw new PruneShapeError(`${file}: expected one section ${name}, found more`);
  }
  const end = lines.findIndex((line, at) => at > start && /^\S/.test(line));
  return { start, end: end === -1 ? lines.length : end };
}

/** The key an entry of a blank-separated section opens with, after the blank line before it. */
function entryKey(file: string, lines: readonly string[], at: number, name: string): string {
  const line = lineAt(lines, at);
  if (lineAt(lines, at - 1) !== "") {
    throw shapeError(file, at, `a blank line before the ${name} entry`, lineAt(lines, at - 1));
  }
  const key = /^ {2}\? /.test(line) ? line.slice(4).trim() : (line.match(/^ {2}(\S.*?):(?: \{\})?$/)?.[1] ?? "");
  if (key === "") {
    throw shapeError(file, at, `"  <key>:" opening a ${name} entry`, line);
  }
  return unquote(key);
}

/**
 * A section's entries, two spaces in and a blank line before each, as pnpm writes importers, packages and snapshots. A key too long for one line
 * is written `? key`, its value after `: `, as `tools/src/ci/inputs.ts` reads it.
 */
function blankSeparated(file: string, lines: readonly string[], name: string): LockfileEntry[] {
  const section = sectionAt(file, lines, name);
  if (section === undefined) {
    throw new PruneShapeError(`${file}: no ${name} section`);
  }
  const found: { key: string; start: number; end: number }[] = [];
  for (let at = section.start + 1; at < section.end; at += 1) {
    const line = lineAt(lines, at);
    if (line === "") {
      continue;
    }
    if (/^ {2}[^\s:]/.test(line)) {
      found.push({ key: entryKey(file, lines, at, name), start: at, end: at });
      continue;
    }
    // A line of an entry follows the entry's last with no blank line between.
    const current = found.at(-1);
    if (current === undefined || current.end !== at - 1 || !/^(?: {4}| {2}: )/.test(line)) {
      throw shapeError(file, at, `a line of the ${name} entry above it, four spaces in`, line);
    }
    current.end = at;
  }
  return found;
}

/** An importer's dependency as the lockfile records it: its group, name, specifier and resolved version, and its three lines. */
export interface LockedDependency {
  readonly group: string;
  readonly name: string;
  readonly specifier: string;
  readonly version: string;
  readonly start: number;
}

/** An importer: its folder (`.` for the root), its lines, and its dependencies with the line each group opens on. */
export interface LockedImporter extends LockfileEntry {
  readonly dependencies: readonly LockedDependency[];
  readonly groups: ReadonlyMap<string, number>;
}

/** Each importer of a version 9 lockfile, its dependencies read by indentation: a group four spaces in, a name six, its two fields eight. */
export function lockedImporters(file: string, text: string): LockedImporter[] {
  const lines = text.split("\n");
  if (lines[0] !== "lockfileVersion: '9.0'") {
    throw shapeError(file, 0, "lockfileVersion: '9.0'", lines[0] ?? "");
  }
  return blankSeparated(file, lines, "importers").map((entry) => {
    const dependencies: LockedDependency[] = [];
    const groups = new Map<string, number>();
    let group = "";
    for (let at = entry.start + 1; at <= entry.end; at += 1) {
      const line = lineAt(lines, at);
      const [, opened] = line.match(/^ {4}(\w+):$/) ?? [];
      if (opened !== undefined && LOCKFILE_GROUPS.has(opened)) {
        group = opened;
        groups.set(group, at);
        continue;
      }
      const [, name] = line.match(/^ {6}(\S.*?):$/) ?? [];
      const [, specifier] = lineAt(lines, at + 1).match(/^ {8}specifier: (.+)$/) ?? [];
      const [, version] = lineAt(lines, at + 2).match(/^ {8}version: (.+)$/) ?? [];
      if (group === "" || name === undefined || specifier === undefined || version === undefined || at + 2 > entry.end) {
        throw shapeError(file, at, `a dependency group, or a dependency with its specifier and version, in importer ${entry.key}`, line);
      }
      dependencies.push({ group, name: unquote(name), specifier: unquote(specifier), version: unquote(version), start: at });
      at += 2;
    }
    return { ...entry, dependencies, groups };
  });
}

/** The lockfile's `catalogs`: each catalog's entries (four spaces in) and the lines of each, specifier and version six spaces in. */
function catalogEntries(file: string, lines: readonly string[]): { readonly catalog: string; readonly entry: LockfileEntry }[] {
  const section = sectionAt(file, lines, "catalogs");
  if (section === undefined) {
    return [];
  }
  const found: { catalog: string; entry: LockfileEntry }[] = [];
  let catalog: string | undefined;
  for (let at = section.start + 1; at < section.end; at += 1) {
    const line = lineAt(lines, at);
    if (line === "" && at === section.end - 1) {
      continue;
    }
    const [, opened] = line.match(/^ {2}(\S+):$/) ?? [];
    if (opened !== undefined) {
      catalog = unquote(opened);
      continue;
    }
    const [, name] = line.match(/^ {4}(\S.*?):$/) ?? [];
    const fields = /^ {6}specifier: .+$/.test(lineAt(lines, at + 1)) && /^ {6}version: .+$/.test(lineAt(lines, at + 2)) && at + 2 < section.end;
    if (catalog === undefined || name === undefined || !fields) {
      throw shapeError(file, at, "a catalog, or a catalog entry with its specifier and version", line);
    }
    found.push({ catalog, entry: { key: unquote(name), start: at, end: at + 2 } });
    at += 2;
  }
  return found;
}

/** A snapshot's key is its package's key with the peers it was resolved with, in brackets, after the version. */
const packageKey = (snapshot: string): string => snapshot.replace(/\(.*$/, "");

/** What every importer installs, devDependencies included: the union of each one's closure, as `tools/src/ci/inputs.ts` follows it. */
function reached(text: string, importers: readonly string[]): Set<string> {
  return new Set(importers.flatMap((importer) => lockfileClosure(text, [importer], "with-dev")));
}

/** An entry's lines go, with the blank line before it in a blank-separated section. */
function dropEntry(drop: Set<number>, entry: LockfileEntry, blankBefore: boolean): void {
  for (let at = blankBefore ? entry.start - 1 : entry.start; at <= entry.end; at += 1) {
    drop.add(at);
  }
}

/** In an importer that stays, its `link:` dependencies on a folder the copy leaves out, and the groups they leave empty. */
function dropLinks(file: string, importer: LockedImporter, context: PruneContext, drop: Set<number>): void {
  const links = importer.dependencies.filter(
    (dependency) => dependency.version.startsWith("link:") && context.leftOut(manifestOf(posix.join(importer.key, dependency.version.slice("link:".length)))),
  );
  if (importer.dependencies.length > 0 && links.length === importer.dependencies.length) {
    throw new PruneShapeError(`${file}:${importer.start + 1}: importer ${importer.key} would be left with no dependencies`);
  }
  for (const link of links) {
    dropEntry(drop, { key: link.name, start: link.start, end: link.start + 2 }, false);
  }
  for (const [group, at] of importer.groups) {
    if (importer.dependencies.every((dependency) => dependency.group !== group || links.includes(dependency))) {
      drop.add(at);
    }
  }
}

/** The snapshots nothing the importers that stay install reaches, read by inputs.ts from the lockfile less what goes so far, and their packages. */
function dropUnreached(file: string, lines: readonly string[], staying: readonly string[], drop: Set<number>): void {
  const keep = reached(withoutLines(lines, drop), staying);
  const packages = new Set([...keep].map(packageKey));
  const packageEntries = blankSeparated(file, lines, "packages");
  const listed = new Set(packageEntries.map((entry) => entry.key));
  const unlisted = [...packages].find((key) => !listed.has(key));
  if (unlisted !== undefined) {
    throw new PruneShapeError(`${file}: a snapshot of ${unlisted} has no entry in packages`);
  }
  for (const entry of blankSeparated(file, lines, "snapshots").filter((each) => !keep.has(each.key))) {
    dropEntry(drop, entry, true);
  }
  for (const entry of packageEntries.filter((each) => !packages.has(each.key))) {
    dropEntry(drop, entry, true);
  }
}

/** The catalog entries no importer that stays names, as pnpm records only the entries some importer's `catalog:` specifier uses. */
function dropUnnamed(file: string, lines: readonly string[], staying: readonly LockedImporter[], drop: Set<number>): void {
  const name = (catalog: string, entry: string): string => `${catalog}\0${entry}`;
  const named = new Set(
    staying.flatMap((importer) =>
      importer.dependencies
        .filter((dependency) => dependency.specifier.startsWith("catalog:"))
        .map((dependency) => name(dependency.specifier.slice("catalog:".length) || "default", dependency.name)),
    ),
  );
  const catalogs = catalogEntries(file, lines);
  const recorded = new Set(catalogs.map(({ catalog, entry }) => name(catalog, entry.key)));
  const unrecorded = [...named].find((key) => !recorded.has(key));
  if (unrecorded !== undefined) {
    throw new PruneShapeError(`${file}: an importer names ${unrecorded.replace("\0", " ")} of a catalog the lockfile doesn't record`);
  }
  for (const { catalog, entry } of catalogs.filter((each) => !named.has(name(each.catalog, each.entry.key)))) {
    if (!catalogs.some((other) => other.catalog === catalog && named.has(name(other.catalog, other.entry.key)))) {
      throw new PruneShapeError(`${file}:${entry.start + 1}: catalog ${catalog} would be left empty`);
    }
    dropEntry(drop, entry, false);
  }
}

/** Read again, the pruned lockfile holds exactly what its importers install: every snapshot reached, every package one of theirs. */
function readsBack(file: string, pruned: string, staying: readonly string[]): void {
  const lines = pruned.split("\n");
  const importers = lockedImporters(file, pruned).map((importer) => importer.key);
  const installed = reached(pruned, importers);
  const snapshots = blankSeparated(file, lines, "snapshots").map((entry) => entry.key);
  const packages = blankSeparated(file, lines, "packages").map((entry) => entry.key);
  const same = (a: Iterable<string>, b: Iterable<string>): boolean => JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());
  if (JSON.stringify(importers) !== JSON.stringify(staying) || !same(snapshots, installed) || !same(snapshots.map(packageKey), packages)) {
    throw new PruneShapeError(`${file}: pruned, it doesn't read back as what its importers install`);
  }
}

/**
 * The importers the copy leaves out; in those that stay, their `link:` dependencies on one; the packages and snapshots nothing left installs;
 * and the catalog entries no importer left names.
 */
function pruneLockfile(file: string, text: string, context: PruneContext): string {
  const lines = text.split("\n");
  const importers = lockedImporters(file, text);
  const staying = importers.filter((importer) => !context.leftOut(manifestOf(importer.key)));
  if (staying.length === 0) {
    throw new PruneShapeError(`${file}: every importer would be pruned`);
  }
  const drop = new Set<number>();
  for (const importer of importers.filter((each) => !staying.includes(each))) {
    dropEntry(drop, importer, true);
  }
  for (const importer of staying) {
    dropLinks(file, importer, context, drop);
  }
  dropUnreached(
    file,
    lines,
    staying.map((importer) => importer.key),
    drop,
  );
  dropUnnamed(file, lines, staying, drop);
  const pruned = withoutLines(lines, drop);
  readsBack(
    file,
    pruned,
    staying.map((importer) => importer.key),
  );
  return pruned;
}

// The company's phone line on its own deployments: the numbers your Sylo calls from and the Telnyx connection and assistant they are set up on.
// Not secrets (a number is the caller id of every call), but they are the company's, and a copy's own deployment sets its own.
const PHONE_LINE_VARS: readonly string[] = ["CALL_NUMBERS", "TELNYX_CONNECTION_ID", "TELNYX_ASSISTANT_ID"];
const PHONE_NUMBER = /\+\d{8,15}/;

function readJsonc(file: string, text: string): Record<string, unknown> {
  const read = ts.parseConfigFileTextToJson(file, text);
  if (read.error !== undefined || typeof read.config !== "object" || read.config === null) {
    throw new PruneShapeError(`${file} isn't JSONC (${ts.flattenDiagnosticMessageText(read.error?.messageText ?? "no object", "\n")})`);
  }
  return read.config as Record<string, unknown>;
}

/** The config as it reads with the phone line's vars gone from the top-level vars and from each environment's. */
function withoutPhoneLine(config: Record<string, unknown>): Record<string, unknown> {
  const strip = (vars: unknown): unknown =>
    typeof vars === "object" && vars !== null ? Object.fromEntries(Object.entries(vars).filter(([key]) => !PHONE_LINE_VARS.includes(key))) : vars;
  const envs = config.env;
  return {
    ...config,
    ...("vars" in config ? { vars: strip(config.vars) } : {}),
    ...(typeof envs === "object" && envs !== null
      ? {
          env: Object.fromEntries(
            Object.entries(envs).map(([name, env]) => [
              name,
              typeof env === "object" && env !== null && "vars" in env ? { ...env, vars: strip(env.vars) } : env,
            ]),
          ),
        }
      : {}),
  };
}

/** apps/edge/wrangler.jsonc without the phone line: each of its vars on a line of its own that a comma ends, and no phone number anywhere else. */
function pruneEdgeConfig(file: string, text: string): string {
  const lines = text.split("\n");
  const entry = /^\s*"([A-Z_]+)": "[^"\\]*",$/;
  const drop = new Set<number>();
  for (const [at, line] of lines.entries()) {
    const named = PHONE_LINE_VARS.find((key) => line.includes(`"${key}"`));
    if (named !== undefined) {
      if (line.match(entry)?.[1] !== named) {
        throw shapeError(file, at, `"${named}": "<value>", on a line of its own, followed by another entry`, line);
      }
      drop.add(at);
    } else if (PHONE_NUMBER.test(line)) {
      throw shapeError(file, at, "no phone number outside the phone line's vars", line);
    }
  }
  const pruned = withoutLines(lines, drop);
  if (JSON.stringify(readJsonc(file, pruned)) !== JSON.stringify(withoutPhoneLine(readJsonc(file, text)))) {
    throw new PruneShapeError(`${file}: pruned, it reads as more than the file less the phone line's vars`);
  }
  return pruned;
}

const SECONDS = /^ {4}"([^"\\]+)": -?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?,?$/;

/** One part of the timings table from its opening line: its name, each test file's line, and its closing line. */
function timingsPart(file: string, lines: readonly string[], open: number): { part: string; entries: { at: number; key: string }[]; close: number } {
  const [, part] = lineAt(lines, open).match(/^ {2}"([^"\\]+)": \{$/) ?? [];
  if (part === undefined) {
    throw shapeError(file, open, `a part's opening line, two spaces in: "<part>": {`, lineAt(lines, open));
  }
  const entries: { at: number; key: string }[] = [];
  let at = open + 1;
  for (; !/^ {2}\},?$/.test(lineAt(lines, at)); at += 1) {
    const [, key] = lineAt(lines, at).match(SECONDS) ?? [];
    if (key === undefined) {
      throw shapeError(file, at, `a test file's line in the part ${part}, four spaces in: "<file>": <seconds>`, lineAt(lines, at));
    }
    entries.push({ at, key });
  }
  return { part, entries, close: at };
}

/** CI's timings table, each part's test files one a line as tools/src/ci/balance.ts writes them: the files the copy leaves out. */
function pruneTimings(file: string, text: string, context: PruneContext): string {
  const lines = text.split("\n");
  const table = parseJson(file, text) as Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  if (lineAt(lines, 0) !== "{") {
    throw shapeError(file, 0, "{", lineAt(lines, 0));
  }
  const drop = new Set<number>();
  const removed = new Map<string, ReadonlySet<string>>();
  let at = 1;
  while (lineAt(lines, at) !== "}") {
    const { part, entries, close } = timingsPart(file, lines, at);
    const gone = entries.filter((entry) => context.leftOut(entry.key));
    if (entries.length > 0 && gone.length === entries.length) {
      throw new PruneShapeError(`${file}: every file of the part ${part} would be pruned`);
    }
    for (const entry of gone) {
      drop.add(entry.at);
    }
    removed.set(part, new Set(gone.map((entry) => entry.key)));
    dropLastComma(
      lines,
      entries.map((entry) => entry.at),
      drop,
    );
    at = close + 1;
  }
  if (lines.slice(at + 1).join("\n") !== "") {
    throw shapeError(file, at + 1, "the end of the file after the table's last brace", lineAt(lines, at + 1));
  }
  const pruned = withoutLines(lines, drop);
  const expected = Object.fromEntries(
    Object.entries(table).map(([part, files]) => [part, Object.fromEntries(Object.entries(files).filter(([key]) => !removed.get(part)?.has(key)))]),
  );
  if (JSON.stringify(parseJson(file, pruned)) !== JSON.stringify(expected)) {
    throw new PruneShapeError(`${file}: pruned, it reads as more than the table less those files`);
  }
  return pruned;
}

/** How a list in a source file names its entries' paths: the top-level const that holds it as an object, and each entry's path from the root. */
export interface ListedPaths {
  readonly list: string;
  readonly path: (file: string, entry: ts.ObjectLiteralElementLike) => string | undefined;
}

/** An entry keyed by its path from the root, `"apps/x/": "why"`. */
export function keyPath(_file: string, entry: ts.ObjectLiteralElementLike): string | undefined {
  return ts.isPropertyAssignment(entry) && ts.isStringLiteral(entry.name) ? entry.name.text : undefined;
}

/** An entry whose value holds one `new URL("<path>", import.meta.url)`: that path read from the file's own folder. */
export function urlPath(file: string, entry: ts.ObjectLiteralElementLike): string | undefined {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" && node.arguments?.length === 2) {
      const [target, base] = node.arguments;
      const fromHere = base !== undefined && ts.isPropertyAccessExpression(base) && ts.isMetaProperty(base.expression) && base.name.text === "url";
      if (target !== undefined && ts.isStringLiteral(target) && fromHere) {
        found.push(target.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(entry);
  const [only] = found;
  return found.length === 1 && only !== undefined ? posix.join(posix.dirname(file), only) : undefined;
}

function listedIn(file: string, source: ts.SourceFile, list: string): ts.ObjectLiteralExpression {
  const found = source.statements.flatMap((statement) =>
    ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.filter((declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === list)
      : [],
  );
  const initializer = found.length === 1 ? found[0]?.initializer : undefined;
  if (initializer === undefined || !ts.isObjectLiteralExpression(initializer)) {
    throw new PruneShapeError(`${file}: expected one top-level const ${list} holding an object, found ${found.length}`);
  }
  return initializer;
}

/**
 * A source file's list of paths, `const <list> = { ... }` at its top level, each entry on lines of its own: the entries naming a path the copy leaves
 * out. Read back, the file parses and the list holds the same entries less those, in the same order.
 */
export function pruneListed(file: string, text: string, context: PruneContext, listed: ListedPaths): string {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const lines = text.split("\n");
  const entries = listedIn(file, source, listed.list).properties.map((entry) => {
    const first = source.getLineAndCharacterOfPosition(entry.getStart(source));
    const last = source.getLineAndCharacterOfPosition(entry.getEnd());
    const path = listed.path(file, entry);
    if (path === undefined) {
      throw shapeError(file, first.line, `an entry of ${listed.list} that names one path`, lineAt(lines, first.line));
    }
    // Its lines hold it alone: nothing before it on its first, and at most its comma after it on its last.
    if (lineAt(lines, first.line).slice(0, first.character).trim() !== "" || !/^,?$/.test(lineAt(lines, last.line).slice(last.character))) {
      throw shapeError(file, first.line, `an entry of ${listed.list} on lines of its own`, lineAt(lines, first.line));
    }
    return { path, first: first.line, last: last.line, goes: context.leftOut(path) };
  });
  if (entries.length === 0 || entries.every((entry) => entry.goes)) {
    throw new PruneShapeError(`${file}: ${listed.list} would be left empty`);
  }
  const drop = new Set(
    entries.filter((entry) => entry.goes).flatMap((entry) => Array.from({ length: entry.last - entry.first + 1 }, (_, at) => entry.first + at)),
  );
  const pruned = withoutLines(lines, drop);
  const [problem] = ts.transpileModule(pruned, { fileName: file, reportDiagnostics: true }).diagnostics ?? [];
  if (problem !== undefined) {
    throw new PruneShapeError(`${file}: pruned, it doesn't parse (${ts.flattenDiagnosticMessageText(problem.messageText, " ")})`);
  }
  const back = listedIn(file, ts.createSourceFile(file, pruned, ts.ScriptTarget.Latest, true), listed.list).properties.map((entry) => listed.path(file, entry));
  const expected = entries.filter((entry) => !entry.goes).map((entry) => entry.path);
  if (JSON.stringify(back) !== JSON.stringify(expected)) {
    throw new PruneShapeError(`${file}: pruned, ${listed.list} reads as more than it less those entries`);
  }
  return pruned;
}
