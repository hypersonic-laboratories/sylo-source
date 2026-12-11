import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// No permission handler answers for the desktop window (on a Mac wry grants a device request with no prompt wherever the system allows the app the
// device), so what a frame may ask for rests on the frame: a cross-origin or sandboxed one gets no device by default, a same-origin unsandboxed one
// gets what the page has ('self'), and an `allow` attribute grants one by name. This lists every `allow` a frame is given, so a new one is read
// before it lands, and holds the apps' frames to granting none of the microphone, the camera or the screen.
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const DEVICES = ["microphone", "camera", "display-capture"];
/** The features the apps' frames are given, as policy.ts lists them (each one then set to 'none'). */
const APP_FEATURES = (
  readFileSync(join(SRC, "features/apps-host/policy.ts"), "utf8").match(
    /export const APP_ALLOW =\s*"([^"]+)"\s*\.split\(" "\)\s*\.map\(\(feature\) => `\$\{feature\} 'none'`\)/u,
  )?.[1] ?? ""
).split(" ");
/** Each place a frame is given an `allow`, as `file: what it is given`. */
const IN_MARKUP = `features/apps-host/document.ts: allow="\${APP_ALLOW}"`;
const ALLOWED = ["features/apps-host/AppHost.web.tsx: APP_ALLOW", IN_MARKUP, IN_MARKUP];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "locales" ? [] : sources(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

/** The `allow` in an iframe's props: `createElement("iframe", { allow })`. */
function inProps(node: ts.Node, file: ts.SourceFile): string[] {
  if (!ts.isCallExpression(node) || node.arguments[0]?.getText(file) !== '"iframe"') {
    return [];
  }
  const props = node.arguments[1];
  if (!(props && ts.isObjectLiteralExpression(props))) {
    return [];
  }
  return props.properties
    .filter((prop) => ts.isPropertyAssignment(prop) && prop.name.getText(file) === "allow")
    .map((prop) => (prop as ts.PropertyAssignment).initializer.getText(file));
}

/** The `allow` a JSX attribute, `setAttribute("allow", …)` or `.allow =` gives. */
function inCode(node: ts.Node, file: ts.SourceFile): string[] {
  if (ts.isJsxAttribute(node) && node.name.getText(file) === "allow") {
    return [node.initializer?.getText(file) ?? ""];
  }
  if (ts.isCallExpression(node) && node.expression.getText(file).endsWith("setAttribute") && node.arguments[0]?.getText(file) === '"allow"') {
    return [`setAttribute ${node.arguments[1]?.getText(file) ?? ""}`];
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && node.left.getText(file).endsWith(".allow")) {
    return [`= ${node.right.getText(file)}`];
  }
  return [];
}

/** The `allow` an iframe is written with in markup, in a string or a template. */
function inMarkup(node: ts.Node, file: ts.SourceFile): string[] {
  if (!(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node))) {
    return [];
  }
  return [...node.getText(file).matchAll(/<iframe\b[^>]*?\ballow="([^"]*)"/g)].map((match) => `allow="${match[1]}"`);
}

/** Each `allow` given to a frame in a file, as `file: what it is given`. */
function allows(path: string): string[] {
  const source = readFileSync(path, "utf8");
  if (!(/allow/.test(source) && /iframe/i.test(source))) {
    return [];
  }
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    found.push(...[...inProps(node, file), ...inCode(node, file), ...inMarkup(node, file)].map((given) => `${relative(SRC, path)}: ${given}`));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("a frame in the app", () => {
  // breaks if a frame is given an `allow` no one has read: it could then use a device the page has, with no ask of its own
  it("is given an allow only where the apps' frames are", () => {
    expect(sources(SRC).flatMap(allows).sort()).toEqual([...ALLOWED].sort());
  });

  // breaks if the apps' frames are given a device: the window's own grant would then reach an app's code
  it("grants an app's frame no microphone, camera or screen", () => {
    // each listed feature is refused ('none'), so a device on the list is one the frame can never have
    expect(DEVICES.filter((device) => !APP_FEATURES.includes(device))).toEqual([]);
  });
});
