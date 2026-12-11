import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Phones run the app on Hermes, which lacks some of ES2025, and a call to a method it lacks throws the first time it runs: Mepedia's article
// reader called Array.prototype.toSorted, and every page with an article threw on iOS and Android while the tab drew (GlitchTip issues 10,
// 11, 12 and 16), though Node, the tests and the web never saw it. Every newer method the code a phone runs calls is held here to the
// app's polyfills (apps/app/src/core/platform/polyfills.ts), and an API with no polyfill there is refused outright. Syntax can't be
// polyfilled: a regular expression with the `v` flag, which Hermes 250829098 can't compile, is refused wherever the phone's code writes one.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** The methods the app installs where they're missing: polyfills.ts's own `POLYFILLED` list, read from its source (tools can't import the app). */
const POLYFILLS_FILE = "apps/app/src/core/platform/polyfills.ts";
const POLYFILLED: readonly string[] = (() => {
  const source = readFileSync(join(ROOT, POLYFILLS_FILE), "utf8");
  const list = source.split("export const POLYFILLED = [")[1]?.split("]")[0] ?? "";
  return [...list.matchAll(/"([^"]+)"/g)].map((name) => name[1] ?? "");
})();

/** The source a phone build runs: the app and the workspace packages it depends on, the crypto bindings' TypeScript among them. */
const PHONE_SOURCES = [
  "apps/app/src",
  "packages/protocol/src",
  "packages/mepedia/src",
  "packages/connectors/src",
  "packages/diagnostics/src",
  "crypto/mobile/ts",
  "crypto/wasm/ts",
];

/** Files under those folders a phone never runs. */
const NOT_SHIPPED = /(\.test\.tsx?$|\/test-[\w-]+\.ts$|\/__tests__\/)/;

/** The newer methods Hermes may lack, each found by its call, with the name the polyfills list it under. */
const NEWER: readonly { readonly name: string; readonly call: RegExp }[] = [
  { name: "String.prototype.isWellFormed", call: /\.isWellFormed\(/ },
  { name: "String.prototype.toWellFormed", call: /\.toWellFormed\(/ },
  { name: "Array.prototype.toSorted", call: /\.toSorted\(/ },
  { name: "Array.prototype.toReversed", call: /\.toReversed\(/ },
  { name: "Array.prototype.toSpliced", call: /\.toSpliced\(/ },
  { name: "Array.prototype.findLast", call: /\.findLast\(/ },
  { name: "Array.prototype.findLastIndex", call: /\.findLastIndex\(/ },
  { name: "Promise.withResolvers", call: /\bPromise\.withResolvers\b/ },
  { name: "Object.groupBy", call: /\bObject\.groupBy\b/ },
  { name: "Map.groupBy", call: /\bMap\.groupBy\b/ },
  { name: "Array.fromAsync", call: /\bArray\.fromAsync\b/ },
  { name: "structuredClone", call: /\bstructuredClone\(/ },
  { name: "Intl.Segmenter", call: /\bIntl\.Segmenter\b/ },
  { name: "Set.prototype.intersection", call: /\.intersection\(/ },
  { name: "Set.prototype.difference", call: /\.difference\(/ },
  { name: "Set.prototype.symmetricDifference", call: /\.symmetricDifference\(/ },
  { name: "Set.prototype.isSubsetOf", call: /\.isSubsetOf\(/ },
  { name: "Set.prototype.isSupersetOf", call: /\.isSupersetOf\(/ },
  { name: "Set.prototype.isDisjointFrom", call: /\.isDisjointFrom\(/ },
];

/** Text that could be a literal's flags with `v` among them, or a call of RegExp: a file without either has no such expression. */
const MAYBE_V_FLAG = /\/[dgimsuy]*v[dgimsuy]*(?![\w$])|\bRegExp\(/;

/**
 * The regular expressions in `source` written with a flag Hermes can't compile: the `v` flag (ES2024's set notation), which Hermes
 * 250829098 lacks, as a literal (`/[\p{L}--[a-z]]/v`) or as `RegExp`'s flags in a string (`new RegExp(text, "v")`). A literal Hermes can't
 * compile fails the whole bundle as it loads; a constructor's throws a SyntaxError where it runs. Read by TypeScript's parser, so a `/v`
 * in a string, a comment or a division is never one.
 */
function unsupportedRegExps(file: string, source: string): string[] {
  // parsing every file the phone runs takes long; only one that could hold such a flag is parsed
  if (!MAYBE_V_FLAG.test(source)) {
    return [];
  }
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const at = (node: ts.Node): number => parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isRegularExpressionLiteral(node)) {
      const flags = node.text.slice(node.text.lastIndexOf("/") + 1);
      if (flags.includes("v")) {
        found.push(`${file}:${at(node)} writes a regular expression with the v flag, which Hermes can't compile`);
      }
    } else if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression) && node.expression.text === "RegExp") {
      const flags = node.arguments?.[1];
      if (flags !== undefined && ts.isStringLiteralLike(flags) && flags.text.includes("v")) {
        found.push(`${file}:${at(node)} makes a RegExp with the v flag, which Hermes can't compile`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
}

function phoneFiles(): string[] {
  const listed = spawnSync("git", ["ls-files", "--", ...PHONE_SOURCES], { cwd: ROOT, encoding: "utf8" });
  return listed.stdout
    .split("\n")
    .filter((file) => /\.tsx?$/.test(file))
    .filter((file) => file !== "" && !NOT_SHIPPED.test(file))
    .filter((file) => file !== POLYFILLS_FILE);
}

/** A line with its comments taken off, so a doc comment that names a method isn't a call. */
function code(line: string): string {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
    return "";
  }
  return line.replace(/\s\/\/.*$/, "");
}

describe("what a phone's engine runs", () => {
  const files = phoneFiles();

  it("reads the app's polyfills", () => {
    expect(POLYFILLED).toContain("Array.prototype.toSorted");
    expect(POLYFILLED.length).toBeGreaterThan(5);
  });

  it("finds the phone's source", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files).toContain("packages/mepedia/src/article.ts");
    expect(files).toContain("crypto/mobile/ts/adapter.ts");
  });

  it("calls no newer method the app doesn't polyfill", () => {
    const missing: string[] = [];
    for (const file of files) {
      const lines = readFileSync(join(ROOT, file), "utf8").split("\n");
      lines.forEach((line, index) => {
        const said = code(line);
        for (const api of NEWER) {
          if (api.call.test(said) && !POLYFILLED.includes(api.name)) {
            missing.push(`${file}:${index + 1} calls ${api.name}, which Hermes may lack and the app doesn't polyfill`);
          }
        }
      });
    }
    expect(missing).toEqual([]);
  });

  it("writes no regular expression with a flag Hermes can't compile", () => {
    const unsupported = files.flatMap((file) => unsupportedRegExps(file, readFileSync(join(ROOT, file), "utf8")));
    expect(unsupported).toEqual([]);
  }, 30_000);

  it("finds the v flag in a literal and in RegExp's flags, and nowhere else", () => {
    const sample = [
      "const letters = /[\\p{L}--[a-z]]/v;",
      'const made = new RegExp(text, "gv");',
      'const called = RegExp(text, "v");',
      'const fine = /a\\/v/u; const words = "/v"; // a /v in a comment',
      "const half = total / v / 2;",
    ].join("\n");
    expect(unsupportedRegExps("sample.ts", sample)).toEqual([
      "sample.ts:1 writes a regular expression with the v flag, which Hermes can't compile",
      "sample.ts:2 makes a RegExp with the v flag, which Hermes can't compile",
      "sample.ts:3 makes a RegExp with the v flag, which Hermes can't compile",
    ]);
  });

  it("would catch the call that broke Mepedia on phones", () => {
    const article = readFileSync(join(ROOT, "packages/mepedia/src/article.ts"), "utf8");
    const toSorted = NEWER.find((api) => api.name === "Array.prototype.toSorted");
    expect(toSorted?.call.test(article)).toBe(true);
    expect(POLYFILLED).toContain("Array.prototype.toSorted");
  });
});
