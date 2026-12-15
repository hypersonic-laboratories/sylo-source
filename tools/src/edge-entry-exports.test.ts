// workerd takes every named export of a Worker's entry for an entrypoint and refuses to load one that is no class, function or handler
// ("Incorrect type for map entry"). The Workers test pool lets such an export pass, so only a server started on raw workerd would find it.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ENTRY = fileURLToPath(new URL("../../apps/edge/src/main.ts", import.meta.url));

/** The names the entry exports as values that are neither a function nor a class: `export const`, `let` and `var`. */
function exportedVariables(text: string): string[] {
  const source = ts.createSourceFile("main.ts", text, ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  for (const statement of source.statements) {
    const exported = ts.isVariableStatement(statement) && statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (exported) {
      names.push(...statement.declarationList.declarations.map((declaration) => declaration.name.getText(source)));
    }
  }
  return names;
}

describe("the edge's entry", () => {
  it("exports no constant, which workerd would refuse to load", () => {
    expect(exportedVariables(readFileSync(ENTRY, "utf8"))).toEqual([]);
  });

  it("finds one when there is one", () => {
    expect(exportedVariables('export const HEADER = "x";\nconst kept = 1;\nexport function f() {}\nexport default {};\n')).toEqual(["HEADER"]);
  });
});
