// A module split by platform (x.ts beside x.native.ts, x.web.ts, x.ios.ts or x.android.ts) is imported without an extension: Metro takes the
// exact file an import names before any platform's, so `./x.ts` gives every platform that one file. Type-only imports are erased, and tests,
// which Metro never bundles, name a platform's file on purpose.
import ts from "typescript";
import { describe, expect, it } from "vitest";

const PLATFORM_FILE = /\.(native|web|ios|android)\.(tsx?)$/;

/** A file URL's path as TypeScript's file system names it: `B:/…` on Windows, `/…` elsewhere. */
function pathOf(url: URL): string {
  const path = decodeURIComponent(url.pathname);
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
}

function urlOf(path: string): URL {
  return new URL(path.startsWith("/") ? `file://${path}` : `file:///${path}`);
}

/** The relative imports and re-exports in `file` that name a TypeScript file, leaving out type-only ones. */
function valueImports(file: string): string[] {
  const source = ts.createSourceFile(file, ts.sys.readFile(file) ?? "", ts.ScriptTarget.Latest, false);
  const named: string[] = [];
  for (const statement of source.statements) {
    const isImport = ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly !== true;
    const isExport = ts.isExportDeclaration(statement) && !statement.isTypeOnly;
    const specifier = isImport || isExport ? statement.moduleSpecifier : undefined;
    if (specifier !== undefined && ts.isStringLiteral(specifier) && specifier.text.startsWith(".") && /\.tsx?$/.test(specifier.text)) {
      named.push(specifier.text);
    }
  }
  return named;
}

describe("modules split by platform", () => {
  it("are imported without an extension, so Metro takes each platform's own file", () => {
    const root = pathOf(new URL("../../", import.meta.url));
    const files = ts.sys.readDirectory(root, [".ts", ".tsx"]);
    const split = new Set(files.filter((file) => PLATFORM_FILE.test(file)).map((file) => file.replace(PLATFORM_FILE, ".$2")));
    expect(split.size).toBeGreaterThan(0);
    const offences = files
      .filter((file) => !/\.test\.tsx?$/.test(file))
      .flatMap((file) =>
        valueImports(file)
          .filter((specifier) => split.has(pathOf(new URL(specifier, urlOf(file)))))
          .map((specifier) => `${file.slice(root.length)} imports ${specifier}`),
      );
    expect(offences).toEqual([]);
  }, 30_000);
});
