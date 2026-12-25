import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";

// The test files a change can reach, from the repository's own import graph read as text: seconds, where Vitest's `--changed` transforms every test file of the
// selected projects first (minutes on a loaded machine). The graph over-approximates (a specifier that resolves to nothing it knows reaches nothing, a package
// subpath it can't map reaches the whole package) and it answers only for changes it understands: anything else (a config, a manifest, a deletion, the app's
// own aliases) returns undefined and prepush asks Vitest, as before.

const CODE = /\.(?:[cm]?[jt]sx?)$/;
const TEST = /\.test\.[cm]?[jt]sx?$/;
const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+|\bvi\.(?:mock|doMock|importActual|importMock|unmock)\s*\(\s*)(["'])([^"'\n]+)\1/g;
/** Paths Vitest reruns everything for, or that reach tests other than by import (setup files, aliases, manifests, bindings). */
const OPAQUE =
  /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|vitest\.[\w.]+|vite\.config\.[\w.]+|tsconfig[\w.]*\.json|wrangler\.jsonc|test-support\/.*|.*setup[\w.-]*\.[cm]?[jt]sx?)$/;
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

type Exports = Record<string, string | Record<string, string>>;
type Workspace = { dir: string; exports: Exports };

function git(root: string, args: string[]): string[] {
  const out = execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd: root, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  return out.split("\n").filter((line) => line !== "");
}

function readWorkspaces(root: string, files: ReadonlySet<string>): Map<string, Workspace> {
  const found = new Map<string, Workspace>();
  for (const file of files) {
    if (!/^(?:apps|packages|crypto)\/[^/]+\/package\.json$/.test(file)) {
      continue;
    }
    const manifest = JSON.parse(readFileSync(join(root, file), "utf8")) as { name?: string; exports?: Exports };
    if (manifest.name !== undefined) {
      found.set(manifest.name, { dir: dirname(file), exports: manifest.exports ?? {} });
    }
  }
  return found;
}

/** A `@sylo/<package>[/<subpath>]` import: its source file by the package's exports, or every source file of the package when the map has no answer. */
function workspaceTargets(spec: string, workspaces: ReadonlyMap<string, Workspace>, files: ReadonlySet<string>): string[] {
  const [scope, name, ...rest] = spec.split("/");
  const pkg = workspaces.get(`${scope}/${name}`);
  if (pkg === undefined) {
    return [];
  }
  const entry = pkg.exports[rest.length === 0 ? "." : `./${rest.join("/")}`];
  const source = typeof entry === "object" ? entry["@sylo/source"] : undefined;
  const target = source === undefined ? undefined : posix.normalize(posix.join(pkg.dir, source));
  return target !== undefined && files.has(target) ? [target] : [...files].filter((file) => file.startsWith(`${pkg.dir}/src/`) && CODE.test(file));
}

function relativeTarget(spec: string, from: string, files: ReadonlySet<string>): string | undefined {
  const base = posix.normalize(posix.join(posix.dirname(from), spec.replace(/[?#].*$/, "")));
  const swapped = base.replace(/\.js$/, ".ts").replace(/\.mjs$/, ".mts");
  const options = [...EXTENSIONS.map((extension) => base + extension), swapped, `${swapped}x`, ...EXTENSIONS.map((extension) => `${base}/index${extension}`)];
  return options.find((option) => files.has(option));
}

function targetsOf(spec: string, from: string, files: ReadonlySet<string>, workspaces: ReadonlyMap<string, Workspace>): (string | undefined)[] {
  if (spec.startsWith(".")) {
    return [relativeTarget(spec, from, files)];
  }
  return spec.startsWith("@sylo/") ? workspaceTargets(spec, workspaces, files) : [];
}

/** Who imports each file: the specifiers of every code file, resolved to the files they name. */
function importerMap(root: string, files: ReadonlySet<string>, workspaces: ReadonlyMap<string, Workspace>): Map<string, string[]> {
  const importers = new Map<string, string[]>();
  for (const file of files) {
    if (!CODE.test(file)) {
      continue;
    }
    for (const match of readFileSync(join(root, file), "utf8").matchAll(SPECIFIER)) {
      for (const target of targetsOf(match[2] ?? "", file, files, workspaces)) {
        if (target !== undefined) {
          importers.set(target, [...(importers.get(target) ?? []), file]);
        }
      }
    }
  }
  return importers;
}

/** Where these projects' test files are: their own folders, and the edge's workerd project also runs the extension's link tests and the people harness's. */
export function testFolders(projects: readonly string[]): string[] {
  return projects.includes("apps/edge") ? [...projects, "apps/extension/test/workerd", "tools/chat/test/workerd"] : [...projects];
}

/**
 * The test files, among `folders`, that import (however indirectly) one of `changed`, or undefined when the graph can't answer for this change.
 * A changed code path that no longer exists is a deletion the graph does not follow.
 */
export function relatedTests(root: string, changed: readonly string[], folders: readonly string[]): string[] | undefined {
  const files = new Set([...git(root, ["ls-files"]), ...git(root, ["ls-files", "--others", "--exclude-standard"])]);
  if (folders.includes("apps/app") || changed.some((path) => OPAQUE.test(path) || (CODE.test(path) && !files.has(path)))) {
    return undefined;
  }
  const importers = importerMap(root, files, readWorkspaces(root, files));
  const reached = new Set(changed);
  const queue = [...changed];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const importer of importers.get(next) ?? []) {
      if (!reached.has(importer)) {
        reached.add(importer);
        queue.push(importer);
      }
    }
  }
  return [...reached].filter((file) => TEST.test(file) && folders.some((folder) => file.startsWith(`${folder}/`))).sort();
}
