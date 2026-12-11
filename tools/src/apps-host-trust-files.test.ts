// The files the apps host's gate rests on, and that no platform has another of. A Hub app runs only from a bundle the verifier made (apps/app/src/features/apps-host/bundle.ts),
// which reads the build's pinned keys, opens its own crypto core through the platform's door, hashes with the platform's SHA-256 and decodes base64 its own way; each host takes
// a bundle and nothing else. Metro takes `x.ios.ts`, `x.android.ts`, `x.native.ts` or `x.web.ts` over `x.ts` on that platform, and `x.js` over `x.ts` anywhere, so a file placed
// beside one of these replaces it wholesale on a platform, with no import that any guard of the module graph sees. Nothing in the app's own
// tests reads the files beside each other, so this does, from the tracked files, and fails for a variant that is not one of the two pairs this build means.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = "apps/app/src";

/**
 * Where the gate starts: the verifier, and the platform files that stand in for what it imports (the phone's crypto core and its native binding). Everything these import at run
 * time, down to the leaves, is protected too (`gateFiles`), so a file the gate comes to depend on joins the list by being imported, not by someone remembering to add it.
 */
export const GATE_ROOTS: readonly string[] = [
  `${SRC}/features/apps-host/bundle.ts`,
  `${SRC}/core/device/crypto.native.ts`,
  `${SRC}/core/device/crypto-binding.native.ts`,
];

/** Files the gate rests on that import much else the gate does not rest on: the Hub reader that mints the bundles, and the host that renders them. Protected, not followed. */
export const GATE_LEAVES: readonly string[] = [`${SRC}/features/hub/catalogue.ts`, `${SRC}/features/apps-host/AppHost.tsx`];

/** The platform variants this build means, each beside the file it stands in for: the web host, the phone's crypto core and the phone's binding for it. Any other is refused. */
export const ALLOWED_VARIANTS: readonly string[] = [
  `${SRC}/features/apps-host/AppHost.web.tsx`,
  `${SRC}/core/device/crypto.native.ts`,
  `${SRC}/core/device/crypto-binding.native.ts`,
];

const SCRIPT = /\.(?:[cm]?[jt]sx?|json)$/u;
const PLATFORM = /\.(?:native|web|ios|android|macos|windows|electron|tv)$/u;
/** A test or a test's support is never bundled. */
const TESTING = /\.(?:test|testing)\.[cm]?[jt]sx?$/u;

/** The stem a file answers to when an import names it without an extension or a platform: `crypto.native.ts` and `crypto.js` are `crypto`. */
const stemOf = (file: string): string => file.replace(SCRIPT, "").replace(PLATFORM, "");

const literalOf = (node: ts.Node | undefined): string | undefined =>
  node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;

/** The name a declaration that is not type-only imports or re-exports: `import`, `export ... from` and `import x = require()`. */
function declaredSpec(node: ts.Node): string | undefined {
  if (ts.isImportDeclaration(node)) {
    return node.importClause?.isTypeOnly ? undefined : literalOf(node.moduleSpecifier);
  }
  if (ts.isExportDeclaration(node)) {
    return node.isTypeOnly ? undefined : literalOf(node.moduleSpecifier);
  }
  if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) {
    return literalOf(node.moduleReference.expression);
  }
  return undefined;
}

const loadsFile = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"));

/** What a file loads at run time, read from its syntax tree: the names it imports, and whether it also loads by a name it computes. `import type` and `export type` are erased by the compiler and cannot bring a file in. */
export function loadsOf(file: string, source: string): { readonly specs: string[]; readonly computed: boolean } {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const specs: string[] = [];
  let computed = false;
  const visit = (node: ts.Node): void => {
    const declared = declaredSpec(node);
    if (declared !== undefined) {
      specs.push(declared);
    }
    if (loadsFile(node)) {
      const called = literalOf(node.arguments[0]);
      if (called === undefined) {
        computed = true;
      } else {
        specs.push(called);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { specs, computed };
}

/** The file an import of `spec` from `from` names, if it is one of this app's: a relative path or the `@/` alias, with or without its extension. Packages are not ours. */
function resolveImport(from: string, spec: string, files: ReadonlySet<string>): string | undefined {
  if (!spec.startsWith(".") && !spec.startsWith("@/")) {
    return undefined;
  }
  const base = spec.startsWith("@/") ? `${SRC}/${spec.slice(2)}` : posix.join(posix.dirname(from), spec);
  const stem = base.replace(SCRIPT, "");
  const found = [base, `${stem}.ts`, `${stem}.tsx`, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((candidate) => files.has(candidate));
  if (found === undefined) {
    throw new Error(`${from} imports ${spec}, which is not a tracked file`);
  }
  return found;
}

/** The roots, and every file of the app they import at run time, and so on down; and the leaves, which are protected but not followed. */
export function gateFiles(roots: readonly string[], leaves: readonly string[], files: readonly string[], read: (file: string) => string): string[] {
  const tracked = new Set(files);
  const seen = new Set<string>();
  const queue = [...roots];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) {
      continue;
    }
    if (!tracked.has(file)) {
      throw new Error(`${file} is a root of the gate and is not a tracked file`);
    }
    seen.add(file);
    const { specs, computed } = loadsOf(file, read(file));
    if (computed) {
      throw new Error(`${file} loads a file by a name it computes, which the gate's graph cannot follow`);
    }
    for (const spec of specs) {
      const next = resolveImport(file, spec, tracked);
      if (next !== undefined) {
        queue.push(next);
      }
    }
  }
  return [...new Set([...seen, ...leaves])].sort();
}

/** Every file beside a trust file that an import of it could resolve to instead: the same stem in the same folder, which is not that file or an allowed variant. */
export function variantsOf(files: readonly string[], trust: readonly string[], allowed: readonly string[]): string[] {
  const stems = new Set(trust.map(stemOf));
  return files.filter((file) => SCRIPT.test(file) && !TESTING.test(file) && stems.has(stemOf(file)) && !trust.includes(file) && !allowed.includes(file)).sort();
}

const tracked = (): string[] =>
  execFileSync("git", ["-C", ROOT, "ls-files", "--", SRC], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line !== "");

const text = (file: string): string => readFileSync(join(ROOT, file), "utf8");

describe("the files the apps host's gate rests on have no platform of their own", () => {
  const files = tracked();
  const TrustFiles = gateFiles(GATE_ROOTS, GATE_LEAVES, files, text);

  it("derives the files from the gate's imports, and they include what the core's identity and the dev gate rest on", () => {
    for (const name of [
      "features/apps-host/bundle.ts",
      "features/apps-host/devBuild.ts",
      "features/apps-host/plain.ts",
      "features/apps-host/surface.ts",
      "features/hub/pinned-keys.ts",
      "features/hub/base64.ts",
      "features/hub/catalogue.ts",
      "features/apps-host/AppHost.tsx",
      "core/device/crypto.ts",
      "core/device/open-crypto.ts",
      "core/device/crypto-binding.ts",
      "core/device/crypto-binding.native.ts",
      "core/desktop/native-window.ts",
      "core/desktop/native-door.ts",
      "core/dev-build/native-build-gate.ts",
      "core/platform/sha256.ts",
    ]) {
      expect(TrustFiles, name).toContain(`${SRC}/${name}`);
    }
  });

  it("follows a run-time import to a new file, and not a type-only one or a package", () => {
    const tree: Record<string, string> = {
      [`${SRC}/a/root.ts`]: 'import { x } from "./mid";\nimport type { Y } from "./erased";\nimport { z } from "some-package";\nexport * from "@/a/wide";',
      [`${SRC}/a/mid.ts`]: 'import { deep } from "../b/deep.ts";\nconst late = require("./late");',
      [`${SRC}/a/erased.ts`]: "export type Y = 1;",
      [`${SRC}/a/wide.tsx`]: "// import { gone } from './erased';\nexport const wide = 1;",
      [`${SRC}/b/deep.ts`]: 'export const deep = import("./deeper");',
      [`${SRC}/b/deeper.ts`]: "export const deeper = 1;",
      [`${SRC}/a/late.ts`]: "export const late = 1;",
      [`${SRC}/a/leaf.ts`]: 'import { never } from "./erased";',
    };
    const read = (file: string): string => tree[file] ?? "";
    expect(gateFiles([`${SRC}/a/root.ts`], [`${SRC}/a/leaf.ts`], Object.keys(tree), read)).toEqual(
      [`${SRC}/a/root.ts`, `${SRC}/a/mid.ts`, `${SRC}/a/wide.tsx`, `${SRC}/b/deep.ts`, `${SRC}/b/deeper.ts`, `${SRC}/a/late.ts`, `${SRC}/a/leaf.ts`].sort(),
    );
    // an import that names no tracked file, and a load by a computed name, are refused rather than skipped
    expect(() => gateFiles([`${SRC}/a/root.ts`], [], Object.keys(tree), (file) => (file.endsWith("mid.ts") ? 'import "./missing";' : read(file)))).toThrow(
      /not a tracked file/u,
    );
    expect(() => gateFiles([`${SRC}/a/root.ts`], [], Object.keys(tree), (file) => (file.endsWith("mid.ts") ? "require(name);" : read(file)))).toThrow(
      /computes/u,
    );
  });

  it("reads imports from the syntax, not the text: spacing, a regex literal that looks like a comment, a default import named type", () => {
    const source = [
      "const hide = /a\\/*b/;",
      'import ("./spaced");',
      'import type from "./default-type";',
      'import { type Only } from "./named-type";',
      'import typeOnly from "./erased";',
      'import type { Gone } from "./erased";',
      'export type { Gone } from "./erased";',
      'import x = require("./equals");',
      "const closer = /b*/;",
      "const lazy = () => import(`./template`);",
      "const text = \"import { no } from './string'\";",
    ].join("\n");
    const { specs, computed } = loadsOf("a.ts", source);
    expect(specs.sort()).toEqual(["./default-type", "./equals", "./erased", "./named-type", "./spaced", "./template"].sort());
    expect(computed).toBe(false);
    expect(loadsOf("a.ts", "require ( name );").computed).toBe(true);
    expect(loadsOf("a.ts", "import(`./a` + name);").computed).toBe(true);
  });

  it("finds a file replaced on one platform, by any platform suffix or another extension", () => {
    const planted = [
      `${SRC}/features/apps-host/bundle.android.ts`,
      `${SRC}/features/apps-host/bundle.ios.ts`,
      `${SRC}/features/apps-host/bundle.native.ts`,
      `${SRC}/features/apps-host/bundle.web.tsx`,
      `${SRC}/features/apps-host/bundle.js`,
      `${SRC}/features/apps-host/plain.ios.ts`,
      `${SRC}/features/hub/pinned-keys.android.ts`,
      `${SRC}/features/hub/pinned-keys.web.ts`,
      `${SRC}/features/hub/catalogue.native.ts`,
      `${SRC}/core/device/crypto.ios.ts`,
      `${SRC}/core/device/crypto.android.ts`,
      `${SRC}/core/device/crypto.web.ts`,
      `${SRC}/core/device/open-crypto.native.ts`,
      `${SRC}/core/platform/sha256.native.ts`,
      `${SRC}/features/apps-host/AppHost.android.tsx`,
      `${SRC}/features/apps-host/AppHost.ios.tsx`,
      `${SRC}/features/apps-host/AppHost.native.tsx`,
      // what the core's identity and the dev gate rest on: a copy of the gate for the web could make a development build of it
      `${SRC}/core/dev-build/native-build-gate.web.ts`,
      `${SRC}/core/dev-build/native-build-gate.native.ts`,
      `${SRC}/core/dev-build/native-build-gate.js`,
      `${SRC}/core/desktop/native-window.web.ts`,
      `${SRC}/core/desktop/native-window.ios.ts`,
      `${SRC}/core/desktop/native-door.android.ts`,
      `${SRC}/core/desktop/native-door.native.ts`,
      `${SRC}/core/device/crypto-binding.web.ts`,
      `${SRC}/core/device/crypto-binding.ios.ts`,
      `${SRC}/features/apps-host/devBuild.web.ts`,
    ];
    expect(variantsOf([...files, ...planted], TrustFiles, ALLOWED_VARIANTS)).toEqual([...planted].sort());
  });

  it("lets a test or a file of another name sit beside them", () => {
    const beside = [`${SRC}/features/apps-host/bundle.test.ts`, `${SRC}/features/apps-host/bundle.testing.ts`, `${SRC}/features/apps-host/bundleOf.ts`];
    expect(variantsOf([...files, ...beside], TrustFiles, ALLOWED_VARIANTS)).toEqual([]);
  });

  it("has none in the tracked tree", () => {
    expect(variantsOf(files, TrustFiles, ALLOWED_VARIANTS)).toEqual([]);
  });

  it("has every file it names, and each allowed variant beside the file it stands in for (a renamed or removed file does not pass unseen)", () => {
    for (const file of [...TrustFiles, ...ALLOWED_VARIANTS]) {
      expect(files, file).toContain(file);
    }
    const stands = [`${SRC}/features/apps-host/AppHost.tsx`, `${SRC}/core/device/crypto.ts`, `${SRC}/core/device/crypto-binding.ts`];
    expect(ALLOWED_VARIANTS.map(stemOf)).toEqual(stands.map(stemOf));
    for (const file of stands) {
      expect(TrustFiles, file).toContain(file);
    }
  });
});

describe("the verifier's crypto core is the platform's own, opened by the verifier", () => {
  const bundle = text(`${SRC}/features/apps-host/bundle.ts`);
  const code = bundle.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");

  it("opens it through the door (`@/core/device/crypto`, which Metro resolves to crypto.native.ts on a phone), in one place", () => {
    expect(code).toMatch(/import \{ openCrypto \} from "@\/core\/device\/crypto";/u);
    expect(code.match(/\bopenCrypto\(/gu)).toHaveLength(1);
  });

  it("takes no core, no clock and no keys from its caller", () => {
    expect(code).toMatch(
      /export async function verifyHubSeed\(seed: SignedSeed, env: SignedSeed\["env"\], floor: HeadFloor = \{ generation: 0, seq: 0 \}\): Promise<SeedVerdict>/u,
    );
    expect(code).not.toMatch(/\bnow: number\b/u);
    expect(code).not.toMatch(/\(\s*crypto: SyloCrypto/u);
  });

  it("is a door each platform's file defines, as the one name the verifier imports", () => {
    for (const file of ["crypto.ts", "crypto.native.ts"]) {
      expect(text(`${SRC}/core/device/${file}`), file).toMatch(/export const openCrypto: OpenCrypto =/u);
    }
  });
});
