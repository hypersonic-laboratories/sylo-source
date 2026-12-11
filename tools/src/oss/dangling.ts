import { posix } from "node:path";
import ts from "typescript";
import { namedPaths } from "../ci/named-paths.ts";
import { workspaceGlobs } from "../ci/tests.ts";
import { lockedImporters, scriptTargets, workspaceFolders } from "./prune.ts";

// What would leave the written copy unable to install, build or test on its own: a reference from a file that goes to one that stays here.
// Read from the tree alone, with no install and no build, so it can hold on every pull request.

/** The copy as it would be written, beside what this repository holds that it leaves out. */
export interface CopyTree {
  /** The files the copy holds, from its root. */
  readonly files: ReadonlySet<string>;
  /** This repository's files the copy leaves out. */
  readonly leftOut: ReadonlySet<string>;
  /** The workspace packages the copy leaves out: each one's folder, by its name. */
  readonly leftOutPackages: ReadonlyMap<string, string>;
  /** A file of the copy as it is written, pruned where it is. */
  readonly read: (path: string) => string;
}

/** A reference that dangles in the copy: where it is (line 0 for the file as a whole), what it names, and what to do about it. */
export interface Dangling {
  readonly file: string;
  readonly line: number;
  readonly what: string;
  readonly fix: string;
}

export function formatDangling(problem: Dangling): string {
  return `${problem.file}${problem.line > 0 ? `:${problem.line}` : ""}: ${problem.what}; ${problem.fix}`;
}

const PRUNE = "prune it in tools/src/oss/prune.ts, or stop naming it";
const DENY_FILE = "stop importing it, or deny this file in tools/src/oss/paths.ts with its reason";
const DENY_TEST = "deny this test in tools/src/oss/paths.ts with its reason, or move the cases that need it to a sibling test that is denied";

const DENY_HELPER = "deny the tests that load this helper in tools/src/oss/paths.ts with their reason, or stop naming it";
/** A path a file of the copy names that the copy leaves out, and that no run of the copy's tests opens. Each entry states why. */
export interface NeverOpened {
  readonly file: string;
  readonly path: string;
  readonly reason: string;
}

export const NEVER_OPENED: readonly NeverOpened[] = [
  {
    file: "apps/api/src/test/backend.ts",
    path: "apps/api/src/commercial/test/backend.ts",
    reason:
      "testEditionMaker opens it only when API_TEST_EDITION names the commercial edition, which the copy doesn't run, and edition-switch.test.ts injects the loader",
  },
  {
    file: "tools/src/prepush-related.test.ts",
    path: "apps/site",
    reason: "a project of the made-up repository the test writes in a temporary folder; this repository's apps/site is never read",
  },
];

const SOURCE = /\.[cm]?[jt]sx?$/;
const TEST = /\.test\.[cm]?[jt]sx?$|(?:^|\/)vitest\.config\.[cm]?[jt]s$/;

type Group = "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies";

/** The groups pnpm installs and records per importer; peerDependencies are installed through them. */
const MANIFEST_GROUPS: readonly Group[] = ["dependencies", "devDependencies", "optionalDependencies"];

/** The first line (from 1) holding `needle`, or 0. */
function lineOf(text: string, needle: string): number {
  return text.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

/** Files and folders by path, and files by path less their extension, as an import that leaves the extension out names them. */
interface PathIndex {
  readonly exact: ReadonlySet<string>;
  readonly stems: ReadonlySet<string>;
  readonly folders: ReadonlySet<string>;
}

const stem = (path: string): string => path.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "");

function indexOf(paths: Iterable<string>): PathIndex {
  const exact = new Set<string>();
  const stems = new Set<string>();
  const folders = new Set<string>();
  for (const path of paths) {
    exact.add(path);
    stems.add(stem(path));
    for (let at = path.indexOf("/"); at !== -1; at = path.indexOf("/", at + 1)) {
      folders.add(path.slice(0, at));
    }
  }
  return { exact, stems, folders };
}

const holds = (index: PathIndex, path: string): boolean => index.exact.has(path) || index.stems.has(stem(path)) || index.folders.has(path);

interface Manifest {
  readonly name?: string;
  readonly scripts?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

const manifestPath = (dir: string): string => (dir === "." ? "package.json" : `${dir}/package.json`);

/** The copy's workspace: its package folders (the root's `.` first) and each one's manifest, as pnpm reads them from the pruned list. */
export function copyWorkspace(tree: CopyTree): Map<string, Manifest> {
  const dirs = [".", ...workspaceFolders(workspaceGlobs(tree.read("pnpm-workspace.yaml")), tree.files)];
  return new Map(dirs.map((dir) => [dir, JSON.parse(tree.read(manifestPath(dir))) as Manifest]));
}

/** A folder the packages list names that the copy holds no package in, and a `workspace:` dependency on a package the copy doesn't hold. */
export function workspaceProblems(tree: CopyTree): Dangling[] {
  const workspace = copyWorkspace(tree);
  const names = new Set([...workspace.values()].map((manifest) => manifest.name));
  const yaml = tree.read("pnpm-workspace.yaml");
  const listed = workspaceGlobs(yaml)
    .filter((glob) => !/[*?!{[]/.test(glob) && !workspace.has(glob))
    .map((glob) => ({
      file: "pnpm-workspace.yaml",
      line: lineOf(yaml, `- ${glob}`),
      what: `the packages list names ${glob}, which the copy holds no package in`,
      fix: PRUNE,
    }));
  const linked = [...workspace].flatMap(([dir, manifest]) =>
    [...MANIFEST_GROUPS, "peerDependencies" as const].flatMap((group) =>
      Object.entries(manifest[group] ?? {})
        .filter(([name, version]) => version.startsWith("workspace:") && !names.has(name))
        .map(([name]) => ({
          file: manifestPath(dir),
          line: lineOf(tree.read(manifestPath(dir)), `"${name}"`),
          what: `${group} names ${name}, a package the copy doesn't hold`,
          fix: PRUNE,
        })),
    ),
  );
  return [...listed, ...linked];
}

type Tsconfig = { readonly references?: readonly { readonly path?: unknown }[]; readonly extends?: unknown };

/** The tsconfigs a tsconfig extends: one, a list, or none. */
function extendedBy(config: Tsconfig): string[] {
  if (typeof config.extends === "string") {
    return [config.extends];
  }
  return Array.isArray(config.extends) ? config.extends.map(String) : [];
}

function tsconfigProblems(tree: CopyTree, file: string): Dangling[] {
  const text = tree.read(file);
  const parsed = ts.parseConfigFileTextToJson(file, text);
  if (parsed.error !== undefined) {
    return [{ file, line: 0, what: `isn't a tsconfig (${ts.flattenDiagnosticMessageText(parsed.error.messageText, " ")})`, fix: PRUNE }];
  }
  const config = parsed.config as Tsconfig;
  const dir = posix.dirname(file);
  const references = (config.references ?? []).map((reference) => String(reference.path));
  const missingReferences = references.flatMap((path) => {
    const target = posix.join(dir, path);
    const named = target.endsWith(".json") ? target : `${target}/tsconfig.json`;
    return tree.files.has(named) ? [] : [{ file, line: lineOf(text, `"${path}"`), what: `references ${named}, which the copy doesn't hold`, fix: PRUNE }];
  });
  // A base named by a package (`@tsconfig/x`) resolves in node_modules, which the lockfile check covers.
  const missingBases = extendedBy(config)
    .filter((base) => base.startsWith("."))
    .flatMap((base) => {
      const target = posix.join(dir, base.endsWith(".json") ? base : `${base}.json`);
      return tree.files.has(target) ? [] : [{ file, line: lineOf(text, `"${base}"`), what: `extends ${target}, which the copy doesn't hold`, fix: PRUNE }];
    });
  return [...missingReferences, ...missingBases];
}

/** A project reference, or a tsconfig extended by a relative path, that names a tsconfig the copy doesn't hold; and a tsconfig that isn't one. */
export function referenceProblems(tree: CopyTree): Dangling[] {
  return [...tree.files].filter((path) => /(?:^|\/)tsconfig[^/]*\.json$/.test(path)).flatMap((file) => tsconfigProblems(tree, file));
}

/** A project of the root Vitest config with no Vitest config in the copy, read in one match as the test selection reads it. */
export function projectProblems(tree: CopyTree): Dangling[] {
  const text = tree.read("vitest.config.ts");
  const projects = [...(text.match(/projects: \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(([, dir = ""]) => dir);
  if (projects.length === 0) {
    return [{ file: "vitest.config.ts", line: 0, what: "lists no projects", fix: PRUNE }];
  }
  return projects
    .filter((dir) => ![".ts", ".mts", ".js", ".mjs"].some((extension) => tree.files.has(`${dir}/vitest.config${extension}`)))
    .map((dir) => ({ file: "vitest.config.ts", line: lineOf(text, `"${dir}"`), what: `the project ${dir} has no Vitest config in the copy`, fix: PRUNE }));
}

/** The lockfile's overrides of a package by its name alone (no `parent>` and no version), which pnpm records as that package's specifier. */
function overrides(text: string): Map<string, string> {
  const lines = text.split("\n");
  const start = lines.indexOf("overrides:");
  const found = new Map<string, string>();
  for (const line of start === -1 ? [] : lines.slice(start + 1)) {
    const [, name, value] = line.match(/^ {2}('[^']+'|[^'\s:]+): (.+)$/) ?? [];
    if (name === undefined || value === undefined) {
      break;
    }
    found.set(name.replace(/^'(.*)'$/, "$1"), value.replace(/^'(.*)'$/, "$1"));
  }
  return new Map([...found].filter(([name]) => !name.includes(">") && !/.@/.test(name)));
}

/**
 * The lockfile's importers against the copy's packages: one for each, and each one's specifiers its manifest's, group by group, but where an
 * override replaces one.
 */
export function lockfileProblems(tree: CopyTree): Dangling[] {
  const file = "pnpm-lock.yaml";
  const workspace = copyWorkspace(tree);
  const text = tree.read(file);
  const importers = new Map(lockedImporters(file, text).map((importer) => [importer.key, importer]));
  const overridden = overrides(text);
  const problems: Dangling[] = [];
  for (const [dir, importer] of importers) {
    if (!workspace.has(dir)) {
      problems.push({ file, line: importer.start + 1, what: `importer ${dir} is no package of the copy`, fix: PRUNE });
    }
  }
  for (const [dir, manifest] of workspace) {
    const importer = importers.get(dir);
    if (importer === undefined) {
      problems.push({ file, line: 0, what: `the copy's package ${dir} has no importer`, fix: PRUNE });
      continue;
    }
    const locked = importer.dependencies.map((dependency) => `${dependency.group} ${dependency.name} ${dependency.specifier}`).sort();
    const wanted = MANIFEST_GROUPS.flatMap((group) =>
      Object.entries(manifest[group] ?? {}).map(([name, spec]) => `${group} ${name} ${overridden.get(name) ?? spec}`),
    ).sort();
    for (const extra of locked.filter((entry) => !wanted.includes(entry))) {
      problems.push({ file, line: importer.start + 1, what: `importer ${dir} records ${extra}, which ${manifestPath(dir)} doesn't say`, fix: PRUNE });
    }
    for (const missing of wanted.filter((entry) => !locked.includes(entry))) {
      problems.push({ file, line: importer.start + 1, what: `importer ${dir} lacks ${missing}, which ${manifestPath(dir)} says`, fix: PRUNE });
    }
  }
  return problems;
}

// What loads another file: a static import or export's `from`, a bare import, import(), require(), import.meta.resolve(), and a path handed to
// `new URL(..., import.meta.url)`, which is how the repository's tests and scripts load files beside them.
const LOADS: readonly RegExp[] = [
  /\bfrom\s*["']([^"']+)["']/g,
  /^\s*import\s*["']([^"']+)["']/g,
  /\bimport\(\s*["'`]([^"'`$]+)["'`]\s*[,)]/g,
  /\brequire\(\s*["'`]([^"'`$]+)["'`]\s*\)/g,
  /\bimport\.meta\.resolve\(\s*["'`]([^"'`$]+)["'`]\s*\)/g,
  /\bnew URL\(\s*["'`]([^"'`$]+)["'`]\s*,\s*import\.meta\.url\s*\)/g,
];
const LOADING = /\b(?:from|import|require|URL)\b/;

const packageOf = (specifier: string): string =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

/** What one loaded specifier leaves dangling: a relative path the copy leaves out (and holds nothing at), or a package it leaves out. */
function dangles(tree: CopyTree, indexes: { readonly copy: PathIndex; readonly gone: PathIndex }, file: string, specifier: string): string | undefined {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const path = posix.normalize(posix.join(posix.dirname(file), specifier)).replace(/\/$/, "");
    // A path that is nowhere in this repository (a build's output, a module the bundler makes) is no one's to judge here.
    return !path.startsWith("../") && !holds(indexes.copy, path) && holds(indexes.gone, path) ? `loads ${path}, which the copy leaves out` : undefined;
  }
  const dir = tree.leftOutPackages.get(packageOf(specifier));
  return dir === undefined ? undefined : `imports ${packageOf(specifier)} (${dir}), a package the copy leaves out`;
}

/** What a source file loads, each specifier with its line (from 1): code only, comment lines left out. */
function loadsOf(text: string): { readonly line: number; readonly specifier: string }[] {
  return (
    [...text.split("\n").entries()]
      // One cheap test a line before the six patterns: the copy's sources run to about a million lines, and this runs on every pull request.
      .filter(([, line]) => LOADING.test(line) && !/^\s*(?:\/\/|\/\*|\*)/.test(line))
      .flatMap(([at, line]) =>
        LOADS.flatMap((load) => [...line.matchAll(load)].map(([, found = ""]) => ({ line: at + 1, specifier: found.replace(/[?#].*$/, "") }))),
      )
  );
}

/** A source file that loads a file the copy leaves out, or a workspace package it leaves out. */
export function importProblems(tree: CopyTree): Dangling[] {
  const indexes = { copy: indexOf(tree.files), gone: indexOf(tree.leftOut) };
  return [...tree.files]
    .filter((path) => SOURCE.test(path))
    .flatMap((file) =>
      loadsOf(tree.read(file)).flatMap(({ line, specifier }) => {
        const what = dangles(tree, indexes, file, specifier);
        return what === undefined ? [] : [{ file, line, what, fix: DENY_FILE }];
      }),
    );
}

const EXTENSIONS = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];

/** The copy files one source file loads by a relative path, as the file each resolves to. */
function loadedFiles(tree: CopyTree, file: string): string[] {
  return loadsOf(tree.read(file))
    .filter(({ specifier }) => specifier.startsWith("./") || specifier.startsWith("../"))
    .flatMap(({ specifier }) => {
      const path = posix.normalize(posix.join(posix.dirname(file), specifier)).replace(/\/$/, "");
      const candidates = [path, ...EXTENSIONS.flatMap((ext) => [`${stem(path)}.${ext}`, `${path}.${ext}`, `${path}/index.${ext}`])];
      const target = candidates.find((candidate) => tree.files.has(candidate) && SOURCE.test(candidate));
      return target === undefined ? [] : [target];
    });
}

/** The source files of the copy that tests load, directly or through one another, and no file that isn't such a helper or a test does. */
function testOnlyHelpers(tree: CopyTree): string[] {
  const sources = [...tree.files].filter((path) => SOURCE.test(path));
  const loads = new Map(sources.map((file) => [file, loadedFiles(tree, file)]));
  const reachFrom = (starts: readonly string[]): Set<string> => {
    const reached = new Set<string>();
    const queue = [...starts];
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      for (const target of loads.get(file) ?? []) {
        if (!reached.has(target) && !TEST.test(target)) {
          reached.add(target);
          queue.push(target);
        }
      }
    }
    return reached;
  };
  const byTests = reachFrom(sources.filter((file) => TEST.test(file)));
  // Product code is every other non-test file and whatever those load, and a module with a test of its own, held or left out: that test judges it,
  // and the paths it names are its subject's, not files a test reads.
  const judged = (file: string): boolean => {
    const own = file.replace(/(\.[cm]?[jt]sx?)$/, ".test$1");
    return tree.files.has(own) || tree.leftOut.has(own);
  };
  const product = sources.filter((file) => !TEST.test(file) && (!byTests.has(file) || judged(file)));
  const byProduct = new Set([...product, ...reachFrom(product)]);
  return [...byTests].filter((file) => !byProduct.has(file));
}

/**
 * A test file or Vitest config that names a path the copy leaves out: a file of this repository the copy doesn't hold, or a folder all of whose
 * files it leaves out. Paths are found as the test selection finds what a test reads (tools/src/ci/named-paths.ts), from every top-level folder.
 * A helper module only tests load is read like a test; product code stays unread, as it names paths of its own that the copy may do without.
 */
export function testNameProblems(tree: CopyTree, exempt: readonly NeverOpened[] = NEVER_OPENED): Dangling[] {
  return namedGone(tree)
    .filter((named) => !exempt.some((entry) => entry.file === named.file && entry.path === named.path))
    .map(({ file, line, what, fix }) => ({ file, line, what, fix }));
}

/** An entry of NEVER_OPENED that matches no path a file names that the copy leaves out: it names nothing, so it goes. */
export function exemptionProblems(tree: CopyTree, exempt: readonly NeverOpened[] = NEVER_OPENED): Dangling[] {
  const named = namedGone(tree);
  return exempt
    .filter((entry) => !named.some((found) => found.file === entry.file && found.path === entry.path))
    .map((entry) => ({
      file: entry.file,
      line: 0,
      what: `is exempt for naming ${entry.path}, which it no longer names, or the copy no longer leaves out`,
      fix: "remove its entry from NEVER_OPENED in tools/src/oss/dangling.ts",
    }));
}

function namedGone(tree: CopyTree): (Dangling & { readonly path: string })[] {
  const copy = indexOf(tree.files);
  const gone = indexOf(tree.leftOut);
  const roots = [...new Set([...tree.files, ...tree.leftOut].filter((path) => path.includes("/")).map((path) => path.slice(0, path.indexOf("/"))))];
  const helpers = new Set(testOnlyHelpers(tree));
  return [...tree.files]
    .filter((path) => TEST.test(path) || helpers.has(path))
    .flatMap((file) =>
      namedPaths(file, tree.read(file), { roots, loose: true })
        .filter(({ path }) => gone.exact.has(path) || (gone.folders.has(path) && !copy.folders.has(path)))
        .map(({ path, line }) => ({ file, line, what: `names ${path}, which the copy leaves out`, fix: TEST.test(file) ? DENY_TEST : DENY_HELPER, path })),
    );
}

const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
// A word of a workflow line that may be a path from the root: in a command, a `with:` value or a comment. A sentence's last dot isn't part of it.
const WORKFLOW_WORD = /[\w.@-]+(?:\/[\w.@-]+)*\/?/g;
const DENY_WORKFLOW = "stop naming it in the copy's own workflow (tools/src/oss/public/), or let the copy carry it in tools/src/oss/paths.ts";

/** A path the copy's own workflows (the CI it adds) name that it leaves out: a file, or a folder all of whose files it leaves out. */
export function workflowProblems(tree: CopyTree): Dangling[] {
  const copy = indexOf(tree.files);
  const gone = indexOf(tree.leftOut);
  return [...tree.files]
    .filter((path) => WORKFLOW.test(path))
    .flatMap((file) =>
      [...tree.read(file).split("\n").entries()].flatMap(([at, line]) =>
        [...new Set([...line.matchAll(WORKFLOW_WORD)].map(([word]) => posix.normalize(word).replace(/[./]+$/, "")))]
          .filter((path) => gone.exact.has(path) || (gone.folders.has(path) && !copy.folders.has(path)))
          .map((path) => ({ file, line: at + 1, what: `names ${path}, which the copy leaves out`, fix: DENY_WORKFLOW })),
      ),
    );
}

/** A published Markdown file, whose relative links a reader of the copy follows. */
export const MARKDOWN = /\.mdx?$/;

/** A relative link of a Markdown file: its line (from 1) and the repository path it points at, its anchor and query dropped. */
export interface MarkdownLink {
  readonly line: number;
  readonly target: string;
}

// `[text](target)` and `![alt](target)`, the target bare or in angle brackets and an optional title after it; and a reference definition,
// `[label]: target`. A fence opens and closes code, and a code span is text: a link in either is no link.
const INLINE_LINK = /!?\[[^\]]*\]\(\s*(<[^>]*>|[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const REFERENCE = /^ {0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const CODE_SPAN = /(`+)[^`]*?\1/g;

// A target with a stray `%` is the path as written.
function unescaped(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

/** The repository path a link's target names, or undefined for an address with a scheme, an anchor alone, or a path outside the repository. */
function linkedPath(file: string, target: string): string | undefined {
  const bare = target.replace(/^<(.*)>$/, "$1").replace(/[?#].*$/, "");
  if (bare === "" || bare.startsWith("//") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(bare)) {
    return undefined;
  }
  const decoded = unescaped(bare);
  // GitHub reads a link that starts with `/` from the repository's root, and any other from the file's folder.
  const path = posix.normalize(decoded.startsWith("/") ? decoded.slice(1) : posix.join(posix.dirname(file), decoded)).replace(/\/$/, "");
  return path === "" || path === "." || path === ".." || path.startsWith("../") ? undefined : path;
}

/** The lines of a Markdown file outside fenced code, each with its number (from 1), its code spans taken out. */
function proseLines(text: string): { readonly line: number; readonly prose: string }[] {
  const lines: { readonly line: number; readonly prose: string }[] = [];
  let fence: string | undefined;
  for (const [at, raw] of text.split("\n").entries()) {
    const marker = raw.match(FENCE)?.[1];
    if (fence === undefined && marker !== undefined) {
      fence = marker;
    } else if (fence !== undefined) {
      // A fence closes on a marker of its own character at least as long as the one that opened it.
      fence = marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length ? undefined : fence;
    } else {
      lines.push({ line: at + 1, prose: raw.replace(CODE_SPAN, "") });
    }
  }
  return lines;
}

/** Every relative link of a Markdown file, outside code, with the path it names. */
export function markdownLinks(file: string, text: string): MarkdownLink[] {
  return proseLines(text).flatMap(({ line, prose }) => {
    const reference = prose.match(REFERENCE)?.[1];
    const targets = [...[...prose.matchAll(INLINE_LINK)].map(([, target = ""]) => target), ...(reference === undefined ? [] : [reference])];
    return targets.flatMap((target) => {
      const path = linkedPath(file, target);
      return path === undefined ? [] : [{ line, target: path }];
    });
  });
}

/**
 * Whether the copy leaves a path out: it holds no file or folder there, and this repository holds a file there, or a folder all of whose files
 * the copy leaves out. A path that is nowhere in this repository is a broken link, not one the copy broke.
 */
export function copyLeavesOut(files: Iterable<string>, leftOut: Iterable<string>): (path: string) => boolean {
  const copy = indexOf(files);
  const gone = indexOf(leftOut);
  return (path) => !copy.exact.has(path) && !copy.folders.has(path) && (gone.exact.has(path) || gone.folders.has(path));
}

const DENY_LINK = "link what the copy holds, or say it in words";

/** The links of one Markdown file whose target the copy leaves out, by the copy's verdict on a path. */
export function danglingLinks(file: string, text: string, leavesOut: (path: string) => boolean): Dangling[] {
  return markdownLinks(file, text)
    .filter(({ target }) => leavesOut(target))
    .map(({ line, target }) => ({ file, line, what: `links ${target}, which the copy leaves out`, fix: DENY_LINK }));
}

/** A relative link in a Markdown file of the copy to a file it leaves out, or a folder all of whose files it leaves out. */
export function linkProblems(tree: CopyTree): Dangling[] {
  const leavesOut = copyLeavesOut(tree.files, tree.leftOut);
  return [...tree.files].filter((path) => MARKDOWN.test(path)).flatMap((file) => danglingLinks(file, tree.read(file), leavesOut));
}

/** A script of a package in the copy that runs or reads a file the copy leaves out. */
export function scriptProblems(tree: CopyTree): Dangling[] {
  const gone = indexOf(tree.leftOut);
  return [...copyWorkspace(tree)].flatMap(([dir, manifest]) =>
    Object.entries(manifest.scripts ?? {}).flatMap(([name, command]) =>
      scriptTargets(command)
        .map((target) => posix.join(dir, target))
        .filter((path) => gone.exact.has(path))
        .map((path) => ({
          file: manifestPath(dir),
          line: lineOf(tree.read(manifestPath(dir)), `"${name}":`),
          what: `the script ${name} runs ${path}, which the copy leaves out`,
          fix: PRUNE,
        })),
    ),
  );
}
