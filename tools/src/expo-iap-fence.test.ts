// biome-ignore-all lint/security/noSecrets: the package's identifiers, a commit id and a tarball's integrity, which only look random to the check.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// expo-iap brings StoreKit to the iPhone, and beside it a hosted verifier that receives a purchase's signed transaction, Onside's store and Apple's
// external-purchase links. Only the iPhone's purchase interface imports it, by plain calls from a list, and hands it on only as our own interface;
// none of those other calls is named; the app's bundler maps no other name to it; and only the inbox finishes a transaction. The patch takes the
// verifier's native bridge out and fetches the Swift package at a commit; app-native-modules.test.ts holds the linking and the config plugin.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const PACKAGE = "apps/app/node_modules/expo-iap";
const PATCH = "patches/expo-iap@6.7.2.patch";
/** The commit OpenIAP's tag 4.4.1 named when this version was read through. */
const OPENIAP_COMMIT = "efa43cad20ee7534d21d28cc453a35effe1274c5";
/** The registry's integrity of the 6.7.2 tarball that was read through. */
const INTEGRITY = "sha512-yhr9oZmGuhzBwSCPg2Ei/A8Xxqj6+OCYoYNRRhV4KFL8vMcb4lJRslKo7L0WM+LamCnRoqIYm4U8sSnBiZuqRA==";

/** The one file the package may be imported from: the iPhone's purchase interface, which Metro takes on iOS alone. */
const IMPORTER = "apps/app/src/core/billing/purchases/purchases.ios.ts";
/** The one file that finishes a transaction through the purchase interface: the inbox, on the backend's answer for good. */
const FINISHER = "apps/app/src/core/billing/apple/inbox.ts";
/** The sample-data build's App Store (dev bundles only), whose own finish forwards to the scripted one's. */
const SAMPLE_STORE = "apps/app/src/core/billing/apple/pretend.ts";
/** What the interface may take from the package: plain calls, no hook, and the types of what they answer. */
const ALLOWED_CALLS = [
  "initConnection",
  "purchaseUpdatedListener",
  "purchaseErrorListener",
  "getPendingTransactionsIOS",
  "fetchProducts",
  "requestPurchase",
  "getAvailablePurchases",
  "restorePurchases",
  "finishTransaction",
  "showManageSubscriptionsIOS",
  "getStorefront",
];
const ALLOWED_TYPES = ["Purchase", "PurchaseIOS", "PurchaseError", "ProductSubscriptionIOS"];
/** The hosted verifier, Onside, external purchases, the hook that carries them, and finishing a purchase before our backend has seen it. */
const FORBIDDEN = [
  "verifyPurchaseWithProvider",
  "confirmWithIapkit",
  "kitApi",
  "createPurchaseFlow",
  "useIAP",
  "useOnside",
  "checkInstallationFromOnside",
  "openExternalPurchaseLink",
  "presentExternalPurchaseLinkIOS",
  "andDangerouslyFinishTransactionAutomatically",
];
/** The package's own names: its module, its native module, OpenIAP and its host. */
const PACKAGE_NAMES = /expo-iap|ExpoIap|OpenIAP|openiap/;
/** A script that names none of these, written plain or spelt with escapes, has nothing a finding is about; one that does is read whole. */
const WATCHED = new RegExp(`${PACKAGE_NAMES.source}|${FORBIDDEN.join("|")}`);
/** In the app's own scripts that hold the billing core, the purchase interface's finish is watched too. */
const FINISH = /\bfinish\b/;
/** The billing core, which holds the purchase interface: its own files, and every app script that imports one of them, may not reach its finish. */
const BILLING = "apps/app/src/core/billing/";
const SCRIPT = /\.(?:[cm]?[jt]sx?)$/;
const NATIVE = /\.(?:swift|kt|java|mm?|h|podspec)$/;
const TEST = /\.test\.[cm]?[jt]sx?$/;
/**
 * The app's bundler configuration: Babel's and Metro's (with Metro's own helpers), and the TypeScript paths and the manifest, both of which Metro reads.
 * Babel takes its project-wide config at the app's root and a `.babelrc` in any folder of the app's, for the files under it, in each of their forms.
 */
const BUNDLER_SCRIPT = /^apps\/app\/(?:(?:babel|metro)\.config\.[cm]?[jt]s|metro\/.+\.[cm]?[jt]s|(?:[^/]+\/)*\.babelrc\.[cm]?[jt]s)$/;
const BUNDLER_JSON = /^apps\/app\/(?:(?:tsconfig[^/]*|package|babel\.config|(?:[^/]+\/)*\.babelrc)\.json|(?:[^/]+\/)*\.babelrc)$/;
/** Where the manifest may name the package: as a dependency, and in Android's autolinking exclusion. */
const MANIFEST_PLACES = new Set(["dependencies > expo-iap", "expo > autolinking > android > exclude > *"]);
/** In native code a forbidden name is also the start of a longer one: OpenIAP's verifyPurchaseWithProviderObjC reaches the same hosted verifier. */
const NATIVE_NAMES = new RegExp(`\\b(?:${FORBIDDEN.join("|")})\\w*`, "g");
/**
 * A Swift import of either module, with any attributes, access level or kind; or an Objective-C import or include of their headers. Each starts a line
 * or follows a `;` on one (Swift and `@import` take several statements to a line), and the preprocessor takes blanks between `#` and its directive.
 */
const NATIVE_IMPORT = new RegExp(
  [
    String.raw`(?:^|;)[ \t]*(?:(?:@\w+(?:\([^)\n]*\))?[ \t]+)*(?:(?:public|package|internal|fileprivate|private|open)[ \t]+)?`,
    String.raw`import[ \t]+(?:(?:typealias|struct|class|enum|protocol|let|var|func)[ \t]+)?|(?:#[ \t]*|@)(?:import|include)[ \t]*[<"]?)(?:OpenIAP|ExpoIap)\b`,
  ].join(""),
  "m",
);
/** A pod of ours depending on the package's pod or on the Swift package itself. */
const NATIVE_DEPENDENCY = /\bdependency\b[^\n]*['"](?:ExpoIap|OpenIAP)['"]|hyodotdev\/openiap/;

const KINDS: Readonly<Record<string, ts.ScriptKind>> = { ".tsx": ts.ScriptKind.TSX, ".jsx": ts.ScriptKind.JSX, ".ts": ts.ScriptKind.TS };
const kindOf = (file: string): ts.ScriptKind => KINDS[file.slice(file.lastIndexOf("."))] ?? (/\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS);

/**
 * An escape in a string, a template or an identifier, as the lexer reads it: `\u{X}`, `\uXXXX`, `\xXX`, a legacy octal, a line continuation, one of
 * the single-letter controls, or any other character standing for itself (`\i` is `i`). Read left to right over a whole file, a pair never straddles
 * a literal's opening quote, so every literal's escapes are cooked here exactly as the lexer cooks them.
 */
const ESCAPE = /\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([0-3][0-7]{0,2}|[4-7][0-7]?)|(\r\n|[\n\r\u2028\u2029])|([\s\S]))/g;
const CONTROLS: Readonly<Record<string, string>> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };

/** The text with every escape cooked: a name spelt with escapes reads as the name. */
function cooked(text: string): string {
  if (!text.includes("\\")) {
    return text;
  }
  return text.replace(
    ESCAPE,
    (_escape, braced: string | undefined, four: string | undefined, two: string | undefined, octal: string | undefined, _line, other) => {
      if (braced !== undefined) {
        const point = Number.parseInt(braced, 16);
        return point <= 0x10ffff ? String.fromCodePoint(point) : "";
      }
      const hex = four ?? two;
      if (hex !== undefined) {
        return String.fromCharCode(Number.parseInt(hex, 16));
      }
      if (octal !== undefined) {
        return String.fromCharCode(Number.parseInt(octal, 8));
      }
      return typeof other === "string" ? (CONTROLS[other] ?? other) : "";
    },
  );
}

/** Whether a file is one of the app's own scripts that the bundle may carry, where the purchase interface's finish is reached only by the inbox. */
const finishWatched = (file: string): boolean =>
  file.startsWith("apps/app/") && SCRIPT.test(file) && !TEST.test(file) && file !== FINISHER && file !== SAMPLE_STORE;

/** The app's file a module specifier names, for the app's own `@/` and relative ones; undefined for a package's. */
function target(file: string, module: string): string | undefined {
  if (module.startsWith("@/")) {
    return `apps/app/src/${module.slice(2)}`;
  }
  return module.startsWith("./") || module.startsWith("../") ? posix.join(posix.dirname(file), module) : undefined;
}

/** The module a node imports, re-exports, imports dynamically or requires, if it is one of those. */
function specifier(node: ts.Node): string | undefined {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
    return node.moduleSpecifier.text;
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) {
    return node.moduleReference.expression.text;
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
    return node.argument.literal.text;
  }
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))
  ) {
    const [first] = node.arguments;
    return first && ts.isStringLiteralLike(first) ? first.text : undefined;
  }
  return undefined;
}

/** What the interface takes: named imports alone, each an allowed call or an allowed type imported as a type; anything else takes the whole. */
function takenFindings(node: ts.Node): string[] {
  const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
  const named = clause?.namedBindings;
  if (clause === undefined || clause.name !== undefined || named === undefined || !ts.isNamedImports(named)) {
    return ["takes expo-iap other than by named imports"];
  }
  const typesOnly = clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
  return named.elements.flatMap((element) => {
    const name = (element.propertyName ?? element.name).text;
    const allowed = (ALLOWED_CALLS.includes(name) && !typesOnly && !element.isTypeOnly) || ((typesOnly || element.isTypeOnly) && ALLOWED_TYPES.includes(name));
    return allowed ? [] : [`imports ${name} from expo-iap`];
  });
}

function importFinding(file: string, node: ts.Node): string[] {
  const module = specifier(node);
  if (module !== "expo-iap" && !module?.startsWith("expo-iap/")) {
    return [];
  }
  let found = [`imports ${module}`];
  if (module === "expo-iap") {
    found = file === IMPORTER ? takenFindings(node) : ["imports expo-iap outside the iPhone's purchase interface"];
  }
  // `export *`, `export * as` and `import * as` take every export, the hosted verifier's client among them, without naming one; the package has no
  // default export, so these are every way to hand the whole of it on, refused in any file.
  if (ts.isExportDeclaration(node) && (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause))) {
    found.push(`re-exports all of ${module}`);
  }
  const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : undefined;
  if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
    found.push(`imports all of ${module}`);
  }
  return found;
}

function nameFindings(node: ts.Node): string[] {
  if (ts.isIdentifier(node)) {
    return FORBIDDEN.includes(node.text) ? [`names ${node.text}`] : [];
  }
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text === "ExpoIap" ? ["reaches the native module ExpoIap"] : [];
  }
  if (!ts.isStringLiteralLike(node)) {
    return [];
  }
  return [
    ...(FORBIDDEN.includes(node.text) ? [`names "${node.text}"`] : []),
    ...(node.text === "ExpoIap" ? ["reaches the native module ExpoIap"] : []),
    ...(node.text.includes("openiap.dev") ? ["names the hosted verifier's host"] : []),
  ];
}

const exported = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((each) => each.kind === ts.SyntaxKind.ExportKeyword);

/** `export const purchases: Purchases = {...}`: the interface's one export, in our own interface's shape. */
function ourPurchases(node: ts.VariableStatement): boolean {
  const [only, ...more] = node.declarationList.declarations;
  const type = only?.type;
  return (
    (node.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
    more.length === 0 &&
    only !== undefined &&
    ts.isIdentifier(only.name) &&
    only.name.text === "purchases" &&
    type !== undefined &&
    ts.isTypeReferenceNode(type) &&
    ts.isIdentifier(type.typeName) &&
    type.typeName.text === "Purchases" &&
    type.typeArguments === undefined
  );
}

/** `module.exports` or `exports`, CommonJS's ways out of a file. */
function commonJs(node: ts.Node): boolean {
  const object = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) ? node.expression : undefined;
  if (object === undefined || !ts.isIdentifier(object)) {
    return false;
  }
  return object.text === "exports" || (object.text === "module" && ts.isPropertyAccessExpression(node) && node.name.text === "exports");
}

/** What an exported declaration names: its variables, or its own name (a default export has none). */
function exportedNames(node: ts.Node): string {
  if (ts.isVariableStatement(node)) {
    return node.declarationList.declarations.map((each) => (ts.isIdentifier(each.name) ? each.name.text : each.name.getText())).join(", ");
  }
  const name = (node as ts.Node & { readonly name?: ts.Node }).name;
  return name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : "default";
}

/** What the iPhone's purchase interface exports besides its `purchases`: each a way to hand the library on in its own shape, the types included. */
function exportFindings(node: ts.Node): string[] {
  const other = (what: string) => [`exports ${what} other than as its Purchases`];
  if (ts.isExportAssignment(node)) {
    return other(node.isExportEquals === true ? "=" : "default");
  }
  if (ts.isExportDeclaration(node)) {
    const clause = node.exportClause;
    return other(clause !== undefined && ts.isNamedExports(clause) ? clause.elements.map((each) => (each.propertyName ?? each.name).text).join(", ") : "*");
  }
  if (commonJs(node)) {
    return ["exports through module.exports"];
  }
  return !exported(node) || (ts.isVariableStatement(node) && ourPurchases(node)) ? [] : other(exportedNames(node));
}

/** A way to the purchase interface's finish: its property read, a destructured binding of it, or its name as a string (an element read, a Reflect.get). */
function finishFindings(node: ts.Node): string[] {
  const key = ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) ? (node.propertyName ?? node.name) : undefined;
  const reaches =
    (ts.isPropertyAccessExpression(node) && node.name.text === "finish") ||
    (ts.isStringLiteralLike(node) && node.text === "finish") ||
    (key !== undefined && ts.isIdentifier(key) && key.text === "finish");
  return reaches ? ["reaches the purchase interface's finish outside the inbox"] : [];
}

/** Whether a script reaches the purchase interface's finish, read from its syntax tree. */
function reachesFinish(file: string, text: string): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    found ||= finishFindings(node).length > 0;
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kindOf(file)));
  return found;
}

/** In the app's bundler configuration, the package's name anywhere: an alias, a module map or a resolver that hands another name the package. */
function bundlerFindings(node: ts.Node): string[] {
  let text: string | undefined;
  if (ts.isRegularExpressionLiteral(node)) {
    text = cooked(node.text);
  } else if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isIdentifier(node)) {
    text = node.text;
  }
  return text !== undefined && PACKAGE_NAMES.test(text) ? ["names expo-iap in the app's bundler configuration"] : [];
}

/** What a script imports and names, read from its syntax tree, so a comment that names a call is not a use of it. */
function scriptFindings(file: string, text: string): string[] {
  const found: string[] = [];
  const importer = file === IMPORTER;
  const finishes = finishWatched(file);
  const bundler = BUNDLER_SCRIPT.test(file);
  // a way to a member named finish counts where the file holds the billing core: in it, or importing from it
  let billing = file.startsWith(BILLING);
  const reaching: string[] = [];
  const visit = (node: ts.Node): void => {
    found.push(...importFinding(file, node), ...nameFindings(node));
    if (importer) {
      found.push(...exportFindings(node));
    }
    if (finishes) {
      const module = specifier(node);
      billing ||= module !== undefined && target(file, module)?.startsWith(BILLING) === true;
      reaching.push(...finishFindings(node));
    }
    if (bundler) {
      found.push(...bundlerFindings(node));
    }
    ts.forEachChild(node, visit);
  };
  // parents are set, so a binding's pattern is read from the binding itself
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kindOf(file)));
  return billing ? [...found, ...reaching] : found;
}

/** The manifest and the TypeScript configs: the package named anywhere, in a key or a value, but the manifest's own places for it. */
function configFindings(file: string, text: string): string[] {
  const found: string[] = [];
  const check = (name: string, at: readonly string[]): void => {
    const place = at.join(" > ");
    if (PACKAGE_NAMES.test(name) && !(file === "apps/app/package.json" && MANIFEST_PLACES.has(place))) {
      found.push(`names expo-iap in the app's bundler configuration, at ${place}`);
    }
  };
  const walk = (value: unknown, at: readonly string[]): void => {
    if (typeof value === "string") {
      check(value, at);
      return;
    }
    if (typeof value !== "object" || value === null) {
      return;
    }
    for (const [key, each] of Array.isArray(value) ? value.map((item): [string, unknown] => ["*", item]) : Object.entries(value)) {
      check(key, [...at, key]);
      walk(each, [...at, key]);
    }
  };
  const parsed = ts.parseConfigFileTextToJson(file, text);
  if (parsed.error !== undefined) {
    return ["is not a configuration this check can read"];
  }
  walk(parsed.config, []);
  return found;
}

/** What our own native code names: the same calls, the native module, the hosted host, and an import of, or a pod depending on, the package. */
function nativeFindings(text: string): string[] {
  const found = [...new Set(text.match(NATIVE_NAMES) ?? [])].map((name) => `names ${name}`);
  if (/["']ExpoIap["']|openiap\.dev|dev\.hyo\.openiap/.test(text)) {
    found.push("reaches the package's module, host or settings");
  }
  if (NATIVE_IMPORT.test(text)) {
    found.push("imports the package's native code");
  }
  if (NATIVE_DEPENDENCY.test(text)) {
    found.push("depends on the package's native code");
  }
  return found;
}

/**
 * A file's findings. Every script is read with its escapes cooked, and one whose text, raw or cooked, names a watched name is read from its syntax
 * tree, where each string, template and identifier is compared by its value; the bundler's configuration is read whole, and native code as text.
 */
function findings(file: string, text: string): string[] {
  if (NATIVE.test(file)) {
    return [...new Set([...nativeFindings(text), ...nativeFindings(cooked(text))])];
  }
  if (BUNDLER_JSON.test(file)) {
    return configFindings(file, text);
  }
  if (!SCRIPT.test(file)) {
    return [];
  }
  const plain = cooked(text);
  const names = (pattern: RegExp): boolean => pattern.test(text) || pattern.test(plain);
  const whole = file === IMPORTER || BUNDLER_SCRIPT.test(file) || names(WATCHED) || (finishWatched(file) && names(FINISH));
  return whole ? scriptFindings(file, text) : [];
}

function git(args: readonly string[]): string[] {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.stderr}`);
  }
  return result.stdout.split("\0").filter((file) => file !== "");
}

/** Every file under these folders: tracked, new (not ignored), and added to the index inside an ignored folder (a new module's ios/). */
const listed = (folders: readonly string[]): string[] =>
  [...new Set(git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...folders]))].filter((file) => existsSync(join(ROOT, file))).sort();

describe("expo-iap in our own source", () => {
  const files = listed(["apps", "packages", "crypto"]).filter((file) => SCRIPT.test(file) || NATIVE.test(file) || BUNDLER_JSON.test(file));

  it("is imported only by the iPhone's purchase interface, by allowed names and by value, handed on only as our own interface, finished only by the inbox, aliased by no bundler setting, and none of its hosted, Onside or external calls is named", () => {
    // a list that read nothing fails here
    expect(files.filter((file) => SCRIPT.test(file)).length).toBeGreaterThan(5000);
    for (const file of [IMPORTER, FINISHER, "apps/app/babel.config.js", "apps/app/metro.config.js", "apps/app/package.json", "apps/app/tsconfig.json"]) {
      expect(files).toContain(file);
    }
    const found = files.flatMap((file) => findings(file, read(file)).map((what) => `${file}: ${what}`));
    expect(found).toEqual([]);
  });

  it("is finished through the purchase interface by the inbox, the one script of the app's that reaches its finish beside the sample-data build's App Store", () => {
    expect(reachesFinish(FINISHER, read(FINISHER))).toBe(true);
    expect(reachesFinish(SAMPLE_STORE, read(SAMPLE_STORE))).toBe(true);
    expect(reachesFinish(IMPORTER, read(IMPORTER))).toBe(false);
  });

  // Metro tries, for each source extension in turn, the platform's own file, then `.native` on a phone, then the plain one. Android taking a file
  // that imports the package would bundle a library whose every call throws there, as its native module is not linked.
  it("is taken by the iPhone alone: Android and the web resolve the purchase interface to its file with no App Store", () => {
    const folder = "apps/app/src/core/billing/purchases/";
    const names = listed([folder]).map((file) => file.slice(folder.length));
    const platforms = { ios: ["ios", "native"], android: ["android", "native"], web: ["web"] };
    const taken = Object.fromEntries(
      Object.entries(platforms).map(([platform, suffixes]) => [
        platform,
        ["ts", "tsx", "mjs", "js", "jsx"]
          .flatMap((ext) => [...suffixes, ""].map((suffix) => `purchases${suffix && `.${suffix}`}.${ext}`))
          .find((name) => names.includes(name)),
      ]),
    );
    expect(taken).toEqual({ ios: "purchases.ios.ts", android: "purchases.ts", web: "purchases.ts" });
    expect(names.filter((name) => name.startsWith("purchases.") && !/\.test\.tsx?$/.test(name)).sort()).toEqual(["purchases.ios.ts", "purchases.ts"]);
    expect(findings(`${folder}purchases.ts`, read(`${folder}purchases.ts`))).toEqual([]);
    expect(read(`${folder}purchases.ts`)).not.toMatch(/from "expo-iap"/);
  });

  it("tells an import or a call apart from a comment that names it", () => {
    const billing = IMPORTER;
    expect(findings(billing, 'import { fetchProducts, type Purchase } from "expo-iap";')).toEqual([]);
    expect(findings(billing, 'import type { PurchaseIOS } from "expo-iap";')).toEqual([]);
    expect(findings("apps/app/src/core/billing/purchases/purchases.ts", 'import { fetchProducts } from "expo-iap";')).toEqual([
      "imports expo-iap outside the iPhone's purchase interface",
    ]);
    expect(findings("apps/app/src/core/billing/store.ios.ts", 'import { fetchProducts } from "expo-iap";')).toEqual([
      "imports expo-iap outside the iPhone's purchase interface",
    ]);
    expect(findings(billing, 'import { getActiveSubscriptions, Purchase } from "expo-iap";')).toEqual([
      "imports getActiveSubscriptions from expo-iap",
      "imports Purchase from expo-iap",
    ]);
    expect(findings(billing, 'import iap from "expo-iap";')).toEqual(["takes expo-iap other than by named imports"]);
    expect(findings(billing, 'export { fetchProducts } from "expo-iap";')).toEqual([
      "takes expo-iap other than by named imports",
      "exports fetchProducts other than as its Purchases",
    ]);
    expect(findings(billing, 'const iap = await import("expo-iap");')).toEqual(["takes expo-iap other than by named imports"]);
    expect(findings("apps/app/src/features/plan/Plan.tsx", 'const iap = await import("expo-iap");')).toHaveLength(1);
    expect(findings("apps/app/src/features/plan/Plan.tsx", 'export * from "expo-iap";')).toEqual([
      "imports expo-iap outside the iPhone's purchase interface",
      "re-exports all of expo-iap",
    ]);
    expect(findings("apps/app/modules/x/index.js", 'const iap = require("expo-iap");')).toHaveLength(1);
    expect(findings("apps/app/src/core/billing/types.ts", 'type P = import("expo-iap").Purchase;')).toHaveLength(1);
    expect(findings(billing, 'import { useOnside } from "expo-iap/onside";')).toEqual(["imports expo-iap/onside", "names useOnside"]);
    expect(findings(billing, 'import { kitApi } from "expo-iap";')).toEqual(["imports kitApi from expo-iap", "names kitApi"]);
    expect(findings(billing, 'const m = requireNativeModule("ExpoIap");')).toEqual(["reaches the native module ExpoIap"]);
    expect(findings(billing, "NativeModules.ExpoIap.verifyPurchase();")).toEqual(["reaches the native module ExpoIap"]);
    expect(findings(billing, 'iap["verifyPurchaseWithProvider"]({});')).toEqual(['names "verifyPurchaseWithProvider"']);
    expect(findings(billing, "requestPurchase({ request, andDangerouslyFinishTransactionAutomatically: true });")).toEqual([
      "names andDangerouslyFinishTransactionAutomatically",
    ]);
    expect(findings(billing, 'fetch("https://kit.openiap.dev/v1/purchase/verify");')).toEqual(["names the hosted verifier's host"]);
    expect(findings(billing, "// Purchases are checked by our backend, never with verifyPurchaseWithProvider or kitApi.")).toEqual([]);
  });

  it("refuses a re-export of the whole package even from the iPhone's purchase interface", () => {
    for (const line of ['export * from "expo-iap";', 'export * as iap from "expo-iap";']) {
      expect(findings(IMPORTER, line), line).toEqual([
        "takes expo-iap other than by named imports",
        "re-exports all of expo-iap",
        "exports * other than as its Purchases",
      ]);
    }
  });

  it("refuses a namespace import of the package in any file, the iPhone's purchase interface included", () => {
    for (const line of ['import * as iap from "expo-iap";', 'import type * as iap from "expo-iap";']) {
      expect(findings(IMPORTER, line), line).toEqual(["takes expo-iap other than by named imports", "imports all of expo-iap"]);
      expect(findings("apps/app/src/features/plan/Plan.tsx", line), line).toEqual([
        "imports expo-iap outside the iPhone's purchase interface",
        "imports all of expo-iap",
      ]);
    }
    expect(findings(IMPORTER, 'import * as onside from "expo-iap/onside";')).toEqual(["imports expo-iap/onside", "imports all of expo-iap/onside"]);
  });

  it("finds an import of either native module in every form Swift and Objective-C write one", () => {
    const swift = "apps/app/modules/x/ios/X.swift";
    expect(findings(swift, "import OpenIAP\nlet r = try await OpenIapModule.shared.verifyPurchaseWithProvider(p)")).toEqual([
      "names verifyPurchaseWithProvider",
      "imports the package's native code",
    ]);
    for (const line of [
      "@preconcurrency import OpenIAP",
      "@_implementationOnly import OpenIAP",
      "@_spi(Internal) import ExpoIap",
      "internal import OpenIAP",
      "public import ExpoIap",
      "package import OpenIAP",
      "@preconcurrency internal import OpenIAP",
      "import class OpenIAP.OpenIapModule",
      "import struct ExpoIap.ExpoIapModule",
    ]) {
      expect(findings(swift, `import Foundation\n  ${line}\n`), line).toEqual(["imports the package's native code"]);
    }
    for (const line of ["#import <OpenIAP/OpenIAP-Swift.h>", '#import "ExpoIap-Swift.h"', "@import OpenIAP;", "#include <OpenIAP/OpenIAP-Swift.h>"]) {
      expect(findings("apps/app/modules/x/ios/X.h", line), line).toEqual(["imports the package's native code"]);
      expect(findings("apps/app/modules/x/ios/X.m", line), line).toEqual(["imports the package's native code"]);
    }
    expect(findings(swift, "import OpenIAPLookalike\n// OpenIAP is imported only by the package")).toEqual([]);
  });

  it("finds a second import after a semicolon on one line, and a directive written with blanks after its #", () => {
    const swift = "apps/app/modules/x/ios/X.swift";
    for (const line of ["import Foundation; import OpenIAP", "import Foundation;@preconcurrency import ExpoIap", "let x = 1;  import OpenIAP"]) {
      expect(findings(swift, `${line}\n`), line).toEqual(["imports the package's native code"]);
    }
    for (const line of [
      "@import Foundation; @import OpenIAP;",
      "# import <OpenIAP/OpenIAP-Swift.h>",
      '#  include "ExpoIap-Swift.h"',
      "\t#\timport <OpenIAP/X.h>",
    ]) {
      expect(findings("apps/app/modules/x/ios/X.m", line), line).toEqual(["imports the package's native code"]);
    }
    expect(findings(swift, "import Foundation; import OpenIAPLookalike\n")).toEqual([]);
  });

  it("finds the hosted verifier's Objective-C entry points, whose names extend the forbidden one", () => {
    const objc = "apps/app/modules/x/ios/X.m";
    expect(findings(objc, "[OpenIapModule verifyPurchaseWithProviderObjC:props completion:done];")).toEqual(["names verifyPurchaseWithProviderObjC"]);
    expect(findings(objc, "[module verifyPurchaseWithProviderPayloadObjC:payload];")).toEqual(["names verifyPurchaseWithProviderPayloadObjC"]);
  });

  it("finds a pod of ours depending on the package's pod or its Swift package", () => {
    const podspec = "apps/app/modules/x/ios/X.podspec";
    expect(findings(podspec, "  s.dependency 'ExpoIap'")).toEqual(["reaches the package's module, host or settings", "depends on the package's native code"]);
    expect(findings(podspec, "  spm_dependency(s, url: 'https://github.com/hyodotdev/openiap.git', products: ['OpenIAP'])")).toEqual([
      "depends on the package's native code",
    ]);
  });

  it("reads a module's name by its value, however a string or a template spells it", () => {
    const plan = "apps/app/src/features/plan/Plan.tsx";
    for (const line of [
      'import * as iap from "expo-\\u0069ap";',
      'import { fetchProducts } from "expo-\\x69ap";',
      'const iap = require("expo-\\u{69}ap");',
      "const iap = await import(`expo-\\u0069ap`);",
      'export { requestPurchase } from "exp\\o-iap";',
      'import "expo-\\\niap";',
    ]) {
      expect(findings(plan, line), line).toContain("imports expo-iap outside the iPhone's purchase interface");
    }
    expect(findings(IMPORTER, 'import * as iap from "expo-\\u0069ap";')).toEqual(["takes expo-iap other than by named imports", "imports all of expo-iap"]);
    expect(findings(IMPORTER, 'import { kit\\u0041pi } from "expo-iap";')).toEqual(["imports kitApi from expo-iap", "names kitApi"]);
  });

  it("finds a forbidden call, the native module and the hosted host however a string or an identifier spells them", () => {
    const plan = "apps/app/src/features/plan/Plan.tsx";
    expect(findings(plan, "iap.verifyPurchaseWith\\u0050rovider(purchase);")).toEqual(["names verifyPurchaseWithProvider"]);
    expect(findings(plan, 'iap["kit\\x41pi"].post({});')).toEqual(['names "kitApi"']);
    expect(findings(plan, 'const m = requireNativeModule("Expo\\u0049ap");')).toEqual(["reaches the native module ExpoIap"]);
    expect(findings(plan, "NativeModules.Expo\\u{49}ap.verifyPurchase();")).toEqual(["reaches the native module ExpoIap"]);
    expect(findings(plan, 'fetch("https://kit.openi\\u0061p.dev/v1/purchase/verify");')).toEqual(["names the hosted verifier's host"]);
    expect(findings("apps/app/modules/x/ios/X.swift", 'let m = requireNativeModule("Expo\\u{49}ap")')).toEqual([
      "reaches the package's module, host or settings",
    ]);
  });

  it("finds the package named in the app's bundler configuration: an alias, a module map or a resolver that hands it another name", () => {
    const configured = "names expo-iap in the app's bundler configuration";
    expect(findings("apps/app/babel.config.js", 'module.exports = { plugins: [["module-resolver", { alias: { store: "expo-iap" } }]] };')).toEqual([
      configured,
    ]);
    expect(findings("apps/app/metro.config.js", 'config.resolver.extraNodeModules = { store: path.join(__dirname, "node_modules", "expo-iap") };')).toEqual([
      configured,
    ]);
    expect(findings("apps/app/metro.config.js", 'if (moduleName === "store") return resolve(context, "expo-\\u0069ap", platform);')).toEqual([configured]);
    expect(findings("apps/app/metro/aliases.js", "module.exports = [[/^store$/, `expo-iap`]];")).toEqual([configured]);
    expect(findings("apps/app/metro.config.js", "const STORE = /node_modules\\/expo\\-iap/;")).toEqual([configured]);
    expect(findings("apps/app/metro.config.js", 'config.resolver.assetExts.push("woff2");')).toEqual([]);
    // Babel's other config files, at the app's root or in a folder of the app's
    const alias = '{ "plugins": [["module-resolver", { "alias": { "store": "expo-iap" } }]] }';
    for (const file of ["apps/app/.babelrc", "apps/app/.babelrc.json", "apps/app/babel.config.json", "apps/app/src/core/.babelrc"]) {
      expect(findings(file, alias), file).toEqual([`${configured}, at plugins > * > * > alias > store`]);
    }
    for (const file of ["apps/app/.babelrc.js", "apps/app/.babelrc.cjs", "apps/app/src/core/.babelrc.js"]) {
      expect(findings(file, `module.exports = ${alias};`), file).toEqual([configured]);
    }
    expect(findings("apps/app/.babelrc.mjs", `export default ${alias};`)).toEqual([configured]);
    expect(findings("apps/app/.babelrc", '{ "presets": ["babel-preset-expo"] }')).toEqual([]);
    expect(findings("apps/app/tsconfig.json", '{ "compilerOptions": { "paths": { "store": ["./node_modules/expo-iap"] } } }')).toEqual([
      `${configured}, at compilerOptions > paths > store > *`,
    ]);
    expect(findings("apps/app/package.json", '{ "react-native": { "store": "expo-iap" }, "dependencies": { "expo-iap": "catalog:" } }')).toEqual([
      `${configured}, at react-native > store`,
    ]);
    const manifest = '{ "dependencies": { "expo-iap": "catalog:" }, "expo": { "autolinking": { "android": { "exclude": ["expo-iap"] } } } }';
    expect(findings("apps/app/package.json", manifest)).toEqual([]);
    expect(findings("apps/app/tsconfig.ui.json", manifest)).toEqual([
      `${configured}, at dependencies > expo-iap`,
      `${configured}, at expo > autolinking > android > exclude > *`,
    ]);
  });

  it("lets the iPhone's purchase interface hand the library on only as its Purchases", () => {
    const head = 'import { finishTransaction, type Purchase } from "expo-iap";\nimport type { Purchases } from "./types.ts";\n';
    expect(findings(IMPORTER, `${head}export const purchases: Purchases = { finish };`)).toEqual([]);
    for (const [line, what] of [
      ["export { finishTransaction };", "finishTransaction"],
      ["export { finishTransaction as finish };", "finishTransaction"],
      ["export const finish = finishTransaction;", "finish"],
      ["export let purchases: Purchases = { finish };", "purchases"],
      ["export const purchases = { finish: finishTransaction };", "purchases"],
      ["export default finishTransaction;", "default"],
      ["export default function () { return finishTransaction; }", "default"],
      ["export function finish() { return finishTransaction; }", "finish"],
      ["export class Store { done = finishTransaction; }", "Store"],
      ["export type { Purchase };", "Purchase"],
      ["export type Library = Purchase;", "Library"],
      ["export interface Library { done: typeof finishTransaction }", "Library"],
      ["export = finishTransaction;", "="],
      ['export * from "./types.ts";', "*"],
    ] as const) {
      expect(findings(IMPORTER, `${head}${line}`), line).toEqual([`exports ${what} other than as its Purchases`]);
    }
    for (const line of ["module.exports = { finishTransaction };", "exports.done = finishTransaction;"]) {
      expect(findings(IMPORTER, `${head}${line}`), line).toEqual(["exports through module.exports"]);
    }
  });

  it("finds a way to the purchase interface's finish in any of the app's own scripts that holds the billing core, but the inbox", () => {
    const screen = "apps/app/src/features/settings/PlanScreen.tsx";
    for (const head of [
      'import { appleDeps } from "@/core/billing/apple/live";\n',
      'import type { Purchases } from "../../core/billing/purchases/types.ts";\n',
      'const { purchases } = require("@/core/billing/purchases/purch\u0061ses");\n',
    ]) {
      expect(findings(screen, `${head}void purchases.finish(id);`), head).toEqual(["reaches the purchase interface's finish outside the inbox"]);
      // a file that holds nothing of billing finishes its own things
      expect(findings("apps/app/src/core/export/assemble.ts", `${head.replace("billing", "export")}await zip.finish();`), head).toEqual([]);
    }
    expect(findings("apps/app/src/core/billing/apple/apple-billing.ts", "void deps.purchases.finish(id);")).toEqual([
      "reaches the purchase interface's finish outside the inbox",
    ]);
    const billing = 'import { appleDeps } from "@/core/billing/apple/live";\n';
    for (const line of [
      "void purchases.finish(id);",
      "void deps.purchases?.finish(id);",
      'void purchases["fin\\u0069sh"](id);',
      "const { finish } = purchases;",
      "const { finish: done } = appleDeps(api).purchases;",
      'const done = Reflect.get(purchases, "finish");',
    ]) {
      expect(findings(screen, `${billing}${line}`), line).toEqual(["reaches the purchase interface's finish outside the inbox"]);
    }
    expect(findings(FINISHER, "void this.#store.finish(id);")).toEqual([]);
    expect(findings("apps/app/src/core/billing/apple/inbox.test.ts", "await store.finish(id);")).toEqual([]);
    expect(findings("apps/edge/src/stream.ts", "writer.finish();")).toEqual([]);
    expect(findings(screen, `${billing}// the inbox will finish it once the backend answers`)).toEqual([]);
  });
});

describe("the expo-iap patch", () => {
  const patch = read(PATCH);
  const hash = createHash("sha256").update(patch).digest("hex");
  const lock = read("pnpm-lock.yaml");
  const podspec = read(`${PACKAGE}/ios/ExpoIap.podspec`);

  it("is registered for 6.7.2, the one version the lockfile holds, as the tarball that was read through", () => {
    expect(read("pnpm-workspace.yaml")).toMatch(/^ {2}expo-iap@6\.7\.2: patches\/expo-iap@6\.7\.2\.patch$/m);
    expect(read("pnpm-workspace.yaml")).toMatch(/^ {2}expo-iap: 6\.7\.2$/m);
    expect(lock).toContain(`  expo-iap@6.7.2: ${hash}\n`);
    expect(lock).toContain(`version: 6.7.2(patch_hash=${hash})`);
    expect(lock).toContain(`  expo-iap@6.7.2:\n    resolution: {integrity: ${INTEGRITY}}`);
    expect(lock.match(/^ {2}expo-iap@[^:(]+:$/gm)).toEqual(["  expo-iap@6.7.2:"]);
    expect((JSON.parse(read(`${PACKAGE}/package.json`)) as { version: string }).version).toBe("6.7.2");
  });

  it("changes the podspec and the native module, and nothing else", () => {
    const files = ["ios/ExpoIap.podspec", "ios/ExpoIapModule.swift"];
    expect([...patch.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map((match) => [match[1], match[2]])).toEqual(files.map((file) => [file, file]));
    expect([...patch.matchAll(/^--- (\S+)$/gm)].map((match) => match[1])).toEqual(files.map((file) => `a/${file}`));
    expect([...patch.matchAll(/^\+\+\+ (\S+)$/gm)].map((match) => match[1])).toEqual(files.map((file) => `b/${file}`));
  });

  it("takes the hosted verifier's bridge out of the module the iPhone build compiles, and keeps the on-device check", () => {
    const module = read(`${PACKAGE}/ios/ExpoIapModule.swift`);
    expect(module).not.toContain("verifyPurchaseWithProvider");
    expect(module).toContain('AsyncFunction("verifyPurchase")');
    expect(module).toContain('AsyncFunction("finishTransaction")');
  });

  it("fetches OpenIAP's Swift package from its one URL at the commit of its tag 4.4.1, which neither a moved tag nor the environment changes", () => {
    expect(podspec).toContain("    url: 'https://github.com/hyodotdev/openiap.git',\n");
    expect(podspec).toContain(`    requirement: { kind: 'revision', revision: '${OPENIAP_COMMIT}' },\n`);
    expect(podspec).not.toContain("exactVersion");
    expect(podspec).not.toContain("ENV[");
    expect((JSON.parse(read(`${PACKAGE}/openiap-versions.json`)) as { apple: string }).apple).toBe("4.4.1");
  });

  it("builds none of Onside: no OnsideKit pod, and the onside/ sources left out of the pod", () => {
    expect(podspec).not.toContain("OnsideKit");
    expect(podspec).toContain('  s.source_files = "**/*.{h,m,swift}"\n  s.exclude_files = "onside/**/*"\n');
  });
});

describe("what else of expo-iap reaches the iPhone build", () => {
  it("registers only the purchase module and its app-start subscriber, none of Onside's", () => {
    const config = JSON.parse(read(`${PACKAGE}/expo-module.config.json`)) as { ios: Readonly<Record<string, unknown>> };
    expect(config.ios).toEqual({ modules: ["ExpoIapModule"], appDelegateSubscribers: ["ExpoIapAppDelegateSubscriber"] });
  });

  // OpenIAP's Swift package is MIT code in the iPhone binary that no npm entry names: its line links the licence, copyright line
  // included, at the pinned commit.
  it("is named in the app's licence list, the package and the Swift package each at the version the build carries", () => {
    const licenses = JSON.parse(read("apps/app/src/features/settings/licenses.json")) as readonly Readonly<Record<string, string>>[];
    expect(licenses.find((entry) => entry.name === "expo-iap")).toMatchObject({ version: "6.7.2", license: "MIT" });
    const apple = (JSON.parse(read(`${PACKAGE}/openiap-versions.json`)) as { apple: string }).apple;
    expect(licenses.find((entry) => entry.name === "OpenIAP")).toEqual({
      name: "OpenIAP",
      version: apple,
      license: "MIT",
      url: `https://github.com/hyodotdev/openiap/blob/${OPENIAP_COMMIT}/LICENSE`,
    });
  });
});
