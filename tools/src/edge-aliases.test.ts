// A deploy bundles the edge, key-release and review Workers with wrangler, whose bundler takes no custom export condition: a workspace subpath a Worker
// reaches without an alias in its wrangler.jsonc resolves to a build that a deploy never makes, and fails there while every test, taking source,
// passes.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const WORKERS = {
  edge: fileURLToPath(new URL("../../apps/edge/", import.meta.url)),
  keyrelease: fileURLToPath(new URL("../../apps/keyrelease/", import.meta.url)),
};

function aliases(app: string): Readonly<Record<string, string>> {
  const path = resolve(app, "wrangler.jsonc");
  const { config, error } = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
  if (error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
  }
  return (config as { alias?: Record<string, string> }).alias ?? {};
}

/** A call `import("x")` can only be in a file that has the word followed by a parenthesis, so only those files get their whole tree walked. */
const DYNAMIC_IMPORT = /\bimport\s*\(/;

/**
 * What a source text imports at run time: type-only imports and exports never reach the bundle. A Worker reaches some 350 files, which a CI runner
 * under load did not read in a test's 5 seconds when each was parsed whole and walked node by node; the static ones are statements of the file's top
 * level, and its doc comments are of no use to this, so neither is done.
 */
function runtimeImports(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone });
  const found: string[] = [];
  const read = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly !== true && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    }
  };
  if (DYNAMIC_IMPORT.test(text)) {
    const visit = (node: ts.Node): void => {
      read(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
  } else {
    source.statements.forEach(read);
  }
  return found;
}

/** Each file is read once: the Workers reach many of the same ones. */
const importsRead = new Map<string, readonly string[]>();
function importsOf(file: string): readonly string[] {
  let imports = importsRead.get(file);
  if (imports === undefined) {
    imports = runtimeImports(file, readFileSync(file, "utf8"));
    importsRead.set(file, imports);
  }
  return imports;
}

/** A module of ours the bundler must find: `@sylo/` code, not an asset (`.wasm`), which wrangler's module rules take. */
function isWorkspaceModule(specifier: string): boolean {
  return specifier.startsWith("@sylo/") && !/\.(?!ts$)\w+$/.test(specifier);
}

/** The source file an import leads to, if the walk follows it: an alias's target, or a relative TypeScript file (`.tsx` too, the review page's views). */
function followed(app: string, from: string, specifier: string, alias: Readonly<Record<string, string>>): string | undefined {
  const target = alias[specifier];
  if (target !== undefined) {
    return resolve(app, target);
  }
  return specifier.startsWith(".") && /\.tsx?$/.test(specifier) ? resolve(dirname(from), specifier) : undefined;
}

/** Each module of ours the Worker reaches from its entry, through relative imports and the aliases. */
function workspaceImports(app: string, alias: Readonly<Record<string, string>>): Set<string> {
  const reached = new Set<string>();
  const seen = new Set<string>();
  const queue = [resolve(app, "src/main.ts")];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    for (const specifier of importsOf(file)) {
      if (isWorkspaceModule(specifier)) {
        reached.add(specifier);
      }
      const next = followed(app, file, specifier, alias);
      if (next !== undefined) {
        queue.push(next);
      }
    }
  }
  return reached;
}

// The walk grows with the code it reads and runs beside the other test files of a loaded runner, so it has the room the repository scans have.
describe.for(Object.entries(WORKERS))("the %s Worker's bundle", { timeout: 60_000 }, ([, app]) => {
  it("maps every workspace module it reaches to its source", () => {
    const alias = aliases(app);
    const reached = workspaceImports(app, alias);
    // A walk that went nowhere would pass the check below: the smallest of these, the review page, reaches four.
    expect(reached.size).toBeGreaterThanOrEqual(4);
    expect([...reached].filter((specifier) => alias[specifier] === undefined).sort()).toEqual([]);
  });
});

describe("the imports a file makes at run time", () => {
  it("leave out type-only statements and take static and dynamic imports wherever they are", () => {
    const text = [
      'import type { A } from "@sylo/a";',
      'import { type B, type C } from "@sylo/b";',
      'import { D, type E } from "@sylo/d";',
      'import type * as F from "@sylo/f";',
      'export type { G } from "@sylo/g";',
      'export type * from "@sylo/h";',
      'export * from "@sylo/i";',
      'export * as J from "@sylo/j";',
      'export { K } from "@sylo/k";',
      'import "@sylo/l";',
      'import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";',
      'import { M } from "./m.ts";',
      "export type N = { readonly x: number };",
      "export async function later() {",
      '  const o = await import("@sylo/o");',
      "  const text = \"import { P } from '@sylo/p'\";",
      "  return [o, text];",
      "}",
    ].join("\n");
    expect(runtimeImports("file.ts", text)).toEqual([
      "@sylo/b",
      "@sylo/d",
      "@sylo/i",
      "@sylo/j",
      "@sylo/k",
      "@sylo/l",
      "@sylo/crypto/sylo_crypto.wasm",
      "./m.ts",
      "@sylo/o",
    ]);
    expect(runtimeImports("file.ts", ["export async function later() {", '  return import("@sylo/o");', "}"].join("\n"))).toEqual(["@sylo/o"]);
  });
});
