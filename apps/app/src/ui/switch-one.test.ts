// The app has one switch (ui/Switch.tsx): nothing takes react-native's own, which draws a different shape on each platform.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

const APP = filePathOf(new URL("../..", import.meta.url));
const ROOTS = [`${APP}src`];

/** Every source file under the app's code folder (`src`: the routes live in `src/app`), tests aside. */
function sources(): string[] {
  return ROOTS.flatMap((root) => ts.sys.readDirectory(root, [".ts", ".tsx"], undefined, undefined)).filter((file) => !/\.test\./.test(file));
}

/** Whether the file takes `Switch` from react-native: named, renamed, re-exported, through a namespace or default import (`RN.Switch`), or `require("react-native").Switch`. */
function takesNativeSwitch(text: string): boolean {
  const file = ts.createSourceFile("x.tsx", text, ts.ScriptTarget.Latest, true);
  const fromNative = (node: ts.Expression | undefined): boolean => node !== undefined && ts.isStringLiteral(node) && node.text === "react-native";
  const viaStatement = file.statements.some((statement) => {
    if (ts.isExportDeclaration(statement)) {
      const names = statement.exportClause;
      return (
        fromNative(statement.moduleSpecifier) &&
        (names === undefined || !ts.isNamedExports(names) || names.elements.some((each) => (each.propertyName ?? each.name).text === "Switch"))
      );
    }
    if (!ts.isImportDeclaration(statement) || !fromNative(statement.moduleSpecifier)) return false;
    const bindings = statement.importClause?.namedBindings;
    if (bindings !== undefined && ts.isNamedImports(bindings)) return bindings.elements.some((each) => (each.propertyName ?? each.name).text === "Switch");
    const whole = bindings !== undefined && ts.isNamespaceImport(bindings) ? bindings.name.text : statement.importClause?.name?.text;
    return whole !== undefined && new RegExp(`\\b${whole}\\.Switch\\b`).test(text);
  });
  if (viaStatement) return true;
  let required = false;
  const visit = (node: ts.Node): void => {
    // require("react-native").Switch, or const { Switch } = require("react-native")
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require" && fromNative(node.arguments[0])) {
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.name.text === "Switch") required = true;
      if (
        ts.isVariableDeclaration(parent) &&
        ts.isObjectBindingPattern(parent.name) &&
        parent.name.elements.some((each) => (each.propertyName ?? each.name).getText() === "Switch")
      )
        required = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return required;
}

describe("one Switch", () => {
  it("is never taken from react-native", () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(500);
    expect(files.filter((file) => takesNativeSwitch(ts.sys.readFile(file) ?? "")).map((file) => file.slice(APP.length))).toEqual([]);
  }, 30_000);

  it("notices each way of taking it", () => {
    expect(takesNativeSwitch('import { Switch } from "react-native";')).toBe(true);
    expect(takesNativeSwitch('import { Switch as Native } from "react-native";')).toBe(true);
    expect(takesNativeSwitch('import * as RN from "react-native";\nconst a = <RN.Switch />;')).toBe(true);
    expect(takesNativeSwitch('export { Switch } from "react-native";')).toBe(true);
    expect(takesNativeSwitch('export { Switch as Native } from "react-native";')).toBe(true);
    expect(takesNativeSwitch('export * from "react-native";')).toBe(true);
    expect(takesNativeSwitch('const Native = require("react-native").Switch;')).toBe(true);
    expect(takesNativeSwitch('const { Switch } = require("react-native");')).toBe(true);
    expect(takesNativeSwitch('import { View } from "react-native";\nimport { Switch } from "@/ui";')).toBe(false);
    expect(takesNativeSwitch('export { View } from "react-native";')).toBe(false);
  });
});
