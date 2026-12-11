/**
 * The app's module graph, read the way a bundler reads it, for the guards that pin which module may reach which: every `import`, `export … from`, `require(`, `import(`,
 * `import x = require(`, `require.context(` (Metro's way to bring in every file of a folder, on in Expo's config) and `import("…")` type of every source file of the app is found in its syntax tree (not by how a call is spelled), and its specifier is resolved to
 * the file it means (`@/` and the other path aliases of tsconfig.ui.json, relative paths with or without an extension, a directory's index, `.js` for `.ts`, and a
 * platform's own file beside it). A guard that asks "who imports this file" is then asked of files, so an alias (`as`), a namespace import, a re-export, a different path to the
 * same file or another way to import it changes nothing.
 *
 * The graph is built from a map of file name to text, so a test can plant a file beside the real ones without writing it anywhere.
 */
import ts from "typescript";

export type RefKind = "import" | "export" | "require" | "require-context" | "dynamic-import" | "import-type" | "import-equals";

export interface ModuleRef {
  readonly kind: RefKind;
  /** The module's name as the file writes it, or `undefined` when it is not a string the bundler can read (`require(name)`, `import(`${x}`)`). */
  readonly specifier: string | undefined;
  /** An `import type`, `export type` or `import("x")` in a type position: erased from the output. */
  readonly typeOnly: boolean;
}

export type PathAliases = Readonly<Record<string, readonly string[]>>;

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"] as const;
const TEST_FILE = /\.(?:test|testing)\.[cm]?[jt]sx?$/u;
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/u;

/** Whether a file is a test or test support (`x.test.ts`, `x.testing.ts`): they import what they test and are never bundled, and nothing bundled may import one. */
export const isTestFile = (name: string): boolean => TEST_FILE.test(name);

/** A path from `base`'s folder, with `.` and `..` read: `join("src/a/b.ts", "../c")` is `src/a/c`. `undefined` when it leaves the root. */
function join(from: string, specifier: string): string | undefined {
  const parts = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.pop() === undefined) return undefined;
    } else parts.push(part);
  }
  return parts.join("/");
}

/** `require.context` and `require["context"]`: the name Metro reads to bring in the files of a folder by a pattern. */
function isRequireContext(expression: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(expression))
    return ts.isIdentifier(expression.expression) && expression.expression.text === "require" && expression.name.text === "context";
  if (ts.isElementAccessExpression(expression)) {
    const argument = expression.argumentExpression;
    return (
      ts.isIdentifier(expression.expression) && expression.expression.text === "require" && ts.isStringLiteralLike(argument) && argument.text === "context"
    );
  }
  return false;
}

function normalise(path: string): string | undefined {
  return join("file", path);
}

/** The package a bare specifier names (`react-native-webview/src/WebView` is `react-native-webview`, `@scope/pkg/x` is `@scope/pkg`), reading through a `node_modules/` path. */
export function packageOf(specifier: string): string {
  const inside = specifier.includes("node_modules/") ? specifier.slice(specifier.lastIndexOf("node_modules/") + "node_modules/".length) : specifier;
  const parts = inside.split("/");
  return inside.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
}

const kindOf = (name: string): ts.ScriptKind =>
  /\.[cm]?tsx$/u.test(name) ? ts.ScriptKind.TSX : /\.[cm]?jsx?$/u.test(name) ? ts.ScriptKind.JS : ts.ScriptKind.TS;

const specifierOf = (node: ts.Node | undefined): string | undefined =>
  node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;

export class ModuleGraph {
  private readonly trees = new Map<string, ts.SourceFile>();
  private readonly found = new Map<string, readonly ModuleRef[]>();

  /** File name from the app's root (`src/features/hub/catalogue.ts`) to its text. */
  readonly files: ReadonlyMap<string, string>;
  /** tsconfig's `paths`, from the app's root (`"@/*": ["./src/*"]`). */
  private readonly aliases: PathAliases;
  constructor(files: ReadonlyMap<string, string>, aliases: PathAliases) {
    this.files = files;
    this.aliases = aliases;
  }

  /** A copy of this graph with `extra` files beside (or in place of) the real ones. */
  with(extra: Readonly<Record<string, string>>): ModuleGraph {
    const next = new ModuleGraph(new Map([...this.files, ...Object.entries(extra)]), this.aliases);
    // what was already read of the files that did not change is not read again
    for (const [name, tree] of this.trees) if (!(name in extra)) next.trees.set(name, tree);
    for (const [name, refs] of this.found) if (!(name in extra)) next.found.set(name, refs);
    return next;
  }

  /** Every script of the app that is not a test, sorted. */
  sources(): string[] {
    return [...this.files.keys()].filter((name) => SCRIPT_FILE.test(name) && !isTestFile(name)).sort();
  }

  tree(name: string): ts.SourceFile {
    let tree = this.trees.get(name);
    if (tree === undefined) {
      tree = ts.createSourceFile(name, this.files.get(name) ?? "", ts.ScriptTarget.Latest, true, kindOf(name));
      this.trees.set(name, tree);
    }
    return tree;
  }

  /** Every place `name` brings in another module. */
  refs(name: string): readonly ModuleRef[] {
    let refs = this.found.get(name);
    if (refs === undefined) {
      const text = this.files.get(name) ?? "";
      // a file with none of these words cannot name a module
      refs = /\b(?:import|export|require)\b/u.test(text) ? this.read(name) : [];
      this.found.set(name, refs);
    }
    return refs;
  }

  private read(name: string): ModuleRef[] {
    const refs: ModuleRef[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node)) {
        refs.push({ kind: "import", specifier: specifierOf(node.moduleSpecifier), typeOnly: node.importClause?.isTypeOnly === true });
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
        refs.push({ kind: "export", specifier: specifierOf(node.moduleSpecifier), typeOnly: node.isTypeOnly });
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        refs.push({ kind: "import-equals", specifier: specifierOf(node.moduleReference.expression), typeOnly: node.isTypeOnly });
      } else if (ts.isCallExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          refs.push({ kind: "dynamic-import", specifier: specifierOf(node.arguments[0]), typeOnly: false });
        } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
          refs.push({ kind: "require", specifier: specifierOf(node.arguments[0]), typeOnly: false });
        } else if (isRequireContext(node.expression)) {
          refs.push({ kind: "require-context", specifier: specifierOf(node.arguments[0]), typeOnly: false });
        }
      } else if (ts.isImportTypeNode(node)) {
        const argument = node.argument;
        refs.push({ kind: "import-type", specifier: ts.isLiteralTypeNode(argument) ? specifierOf(argument.literal) : undefined, typeOnly: true });
      }
      ts.forEachChild(node, visit);
    };
    visit(this.tree(name));
    return refs;
  }

  /** The files a specifier written in `from` can mean, or none when it names a package (or a file that is not in the app). */
  resolve(from: string, specifier: string): string[] {
    const bases: string[] = [];
    if (specifier.startsWith(".")) {
      const base = join(from, specifier);
      if (base !== undefined) bases.push(base);
    } else if (specifier.startsWith("/")) {
      // an absolute path is no module of the app
    } else {
      bases.push(...this.aliasBases(specifier));
    }
    const out = new Set<string>();
    const index = this.index();
    for (const base of bases) {
      for (const file of index.get(base) ?? []) out.add(file);
      // `./x.js` names x.ts (TypeScript's own rule)
      const stem = base.replace(/\.[cm]?[jt]sx?$/u, "");
      if (stem !== base) for (const file of index.get(stem) ?? []) out.add(file);
    }
    return [...out];
  }

  private names: Map<string, string[]> | undefined;

  /** Each name a file answers to: its own, without its extension, without its platform (`x.web.tsx` is `x.web.tsx`, `x.web` and `x`), and a folder's for its index. */
  private index(): Map<string, string[]> {
    if (this.names === undefined) {
      const names = new Map<string, string[]>();
      const add = (key: string, file: string): void => {
        const list = names.get(key);
        if (list === undefined) names.set(key, [file]);
        else list.push(file);
      };
      for (const file of this.files.keys()) {
        add(file, file);
        const bare = file.replace(/\.(?:[cm]?[jt]sx?|json)$/u, "");
        if (bare === file) continue;
        const unplatformed = bare.replace(/\.(?:native|web|ios|android)$/u, "");
        for (const key of new Set([bare, unplatformed])) {
          add(key, file);
          if (key.endsWith("/index") || key === "index") add(key.slice(0, -"index".length).replace(/\/$/u, ""), file);
        }
      }
      this.names = names;
    }
    return this.names;
  }

  /**
   * Every file `name` brings in that is a file of the app. A `require.context(folder, …)` brings in every file under the folder (the pattern only picks among them at run time, and
   * is read by no guard), and one whose folder is not a string the bundler can read brings in every file of the app.
   */
  importsOf(name: string, options: { readonly types?: boolean } = {}): string[] {
    const out = new Set<string>();
    for (const ref of this.refs(name)) {
      if (ref.kind === "require-context") {
        for (const file of this.contextFiles(name, ref)) out.add(file);
        continue;
      }
      if (ref.specifier === undefined || (ref.typeOnly && options.types !== true)) continue;
      for (const file of this.resolve(name, ref.specifier)) out.add(file);
    }
    return [...out];
  }

  /** The files of the app a `require.context` reaches: all those under its folder, or all of them when the folder is not a plain string. */
  private contextFiles(name: string, ref: ModuleRef): string[] {
    const all = [...this.files.keys()].filter((file) => SCRIPT_FILE.test(file) && file !== name);
    if (ref.specifier === undefined) return all;
    const folders = ref.specifier.startsWith(".") ? [join(name, ref.specifier)] : ref.specifier.startsWith("/") ? [] : this.aliasBases(ref.specifier);
    return all.filter((file) => folders.some((folder) => folder !== undefined && (file === folder || file.startsWith(`${folder}/`))));
  }

  /** What an aliased specifier (`@/features/apps-host`) names, by the longest alias that matches it: each place its targets point to. */
  private aliasBases(specifier: string): string[] {
    let best: { pattern: string; star: string } | undefined;
    for (const pattern of Object.keys(this.aliases)) {
      const at = pattern.indexOf("*");
      if (at === -1 ? pattern === specifier : specifier.startsWith(pattern.slice(0, at)) && specifier.endsWith(pattern.slice(at + 1))) {
        const star = at === -1 ? "" : specifier.slice(at, specifier.length - (pattern.length - at - 1));
        if (best === undefined || pattern.length > best.pattern.length) best = { pattern, star };
      }
    }
    if (best === undefined) return [];
    const out: string[] = [];
    for (const target of this.aliases[best.pattern] ?? []) {
      const base = normalise(target.replace("*", best.star));
      if (base !== undefined) out.push(base);
    }
    return out;
  }

  private reverse: Map<string, string[]> | undefined;

  /** The files (tests aside, unless asked) that bring in `target` in any way, type-only included. */
  importersOf(target: string, options: { readonly tests?: boolean } = {}): string[] {
    if (this.reverse === undefined) {
      const reverse = new Map<string, string[]>();
      for (const name of [...this.files.keys()].filter((file) => SCRIPT_FILE.test(file)).sort()) {
        for (const imported of this.importsOf(name, { types: true })) {
          const list = reverse.get(imported);
          if (list === undefined) reverse.set(imported, [name]);
          else list.push(name);
        }
      }
      this.reverse = reverse;
    }
    return (this.reverse.get(target) ?? []).filter((name) => name !== target && (options.tests === true || !isTestFile(name)));
  }
}

/** Installed packages, anywhere, and the app's own build output, at its root only: a folder of one of those names under `src` is source like any other, and is read. */
const EXCLUDED = ["**/node_modules/**", "dist/**", ".expo/**", ".turbo/**", "coverage/**"];

/** The app's graph as it is on disk: every script under `root` (a folder path, no trailing slash) but installed packages and the app's build output. */
export function loadModuleGraph(root: string): ModuleGraph {
  const names = ts.sys
    .readDirectory(
      root,
      SOURCE_EXTENSIONS.filter((extension) => extension !== ".json"),
      EXCLUDED,
    )
    .map((path) => path.slice(root.length + 1));
  const files = new Map<string, string>();
  // a test is only a name here (so a bundled file that imports one is found): what it imports is its own business, and it is never read
  for (const name of names) files.set(name, isTestFile(name) ? "" : (ts.sys.readFile(`${root}/${name}`) ?? ""));
  const config = ts.readConfigFile(`${root}/tsconfig.ui.json`, ts.sys.readFile).config as
    | { compilerOptions?: { paths?: Record<string, string[]> } }
    | undefined;
  return new ModuleGraph(files, config?.compilerOptions?.paths ?? {});
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// who may build a host

/** The two hosts: the only components that hold an app, each taking a verified bundle and no html (./AppHost.tsx, ./AppHost.web.tsx). */
export const HOSTS: readonly string[] = ["src/features/apps-host/AppHost.tsx", "src/features/apps-host/AppHost.web.tsx"];

/**
 * What a host is made of besides its view: the bridge that answers an app's calls with the capabilities of its manifest, the document that holds the app's frame, and the link
 * from that frame to the bridge. Each takes what it is given (a manifest, an html string) and checks nothing, so only a host, which takes them from a verified bundle, uses them.
 */
export const HOST_PARTS: readonly string[] = ["src/features/apps-host/bridge.ts", "src/features/apps-host/document.ts", "src/features/apps-host/frameLink.ts"];

/** Every bundled file other than a host (or a part itself) that brings in a part of a host by value, in any import form: a second host in the making. */
export function hostPartUsers(graph: ModuleGraph): string[] {
  return graph
    .sources()
    .filter((name) => !HOSTS.includes(name) && !HOST_PARTS.includes(name) && graph.importsOf(name).some((file) => HOST_PARTS.includes(file)));
}

/**
 * Every bundled file that calls `require.context`. Expo's config turns it on for expo-router, whose own use is in the package and not in `src`; a call in `src` takes every file
 * of a folder by a pattern that no guard here reads, so it could take the host's parts or a host's document without an import any guard would see.
 */
export function requireContextUsers(graph: ModuleGraph): string[] {
  return graph.sources().filter((name) => graph.refs(name).some((ref) => ref.kind === "require-context"));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// every WebView in the process

/** The packages that make a native or DOM WebView. */
const WEBVIEW_PACKAGES = new Set(["react-native-webview", "@expo/dom-webview"]);

/**
 * Where a native WebView is made: a file that names react-native-webview or Expo's DOM WebView package in any way (any import form, any subpath, a type-only one too), or that
 * names a native view called a WebView, or is a 'use dom' component.
 */
export function webViewMakers(graph: ModuleGraph): string[] {
  return graph.sources().filter((name) => {
    const text = graph.files.get(name) ?? "";
    return (
      graph.refs(name).some((ref) => ref.specifier !== undefined && WEBVIEW_PACKAGES.has(packageOf(ref.specifier))) ||
      text.includes("ExpoDomWebViewModule") ||
      /requireNativeView(?:<[^>]*>)?\(\s*["'][^"']*WebView/u.test(text) ||
      /^["']use dom["'];?/mu.test(text)
    );
  });
}

/**
 * Every file that makes a WebView, and every file that imports one (through its exports, however many files re-export them): what makes a view lives in few files and is used
 * from a few more, and a new one, or a new user of an export such as `NativeWebView`, is found here by the import graph, not by a name someone remembered to list.
 */
export function webViewUsers(graph: ModuleGraph): string[] {
  const sources = graph.sources();
  const carriers = new Set(webViewMakers(graph));
  const reexports = (name: string): string[] =>
    graph
      .refs(name)
      .filter((ref) => ref.kind === "export" && !ref.typeOnly && ref.specifier !== undefined)
      .flatMap((ref) => graph.resolve(name, ref.specifier ?? ""));
  for (let grew = true; grew; ) {
    grew = false;
    for (const name of sources) {
      if (!carriers.has(name) && reexports(name).some((from) => carriers.has(from))) {
        carriers.add(name);
        grew = true;
      }
    }
  }
  const users = new Set(carriers);
  for (const name of sources) if (graph.importsOf(name).some((from) => carriers.has(from))) users.add(name);
  return [...users].sort();
}
