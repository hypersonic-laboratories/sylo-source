import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

// The app's shell (one, on every platform): however it renders the routes, it renders them under side chats' sidebar, or ☰ on the bar opens nothing.
const SHELLS = ["_layout.tsx"];
const ROUTES = new Set(["Slot", "TabSlot"]);

// TypeScript's own reader: the app's tests have no Node types, so no fileURLToPath. On Windows a file URL's path is /B:/..., read without that slash.
function read(file: string): string {
  const path = filePathOf(new URL(`../app/(app)/${file}`, import.meta.url));
  const text = ts.sys.readFile(path);
  if (text === undefined) throw new Error(`can't read the shell ${file}`);
  return text;
}

function tagName(node: ts.Node): string | undefined {
  if (ts.isJsxElement(node)) return node.openingElement.tagName.getText();
  if (ts.isJsxSelfClosingElement(node)) return node.tagName.getText();
  return undefined;
}

/**
 * Each element rendering the routes, and whether a SideDrawer holds it: directly, or through components of the same file that a SideDrawer
 * renders, at any depth (the shell keeps its tabs in one, so the drawer is not re-rendered with them).
 */
function routeElements(file: string): { tag: string; line: number; underDrawer: boolean }[] {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const drawn = new Set<string>();
  const collect = (node: ts.Node, underDrawer: boolean): void => {
    const tag = tagName(node);
    if (underDrawer && tag !== undefined) drawn.add(tag);
    ts.forEachChild(node, (child) => collect(child, underDrawer || tag === "SideDrawer"));
  };
  collect(source, false);
  // and through the components those render, to any depth (the tabs' slot sits in a component the shell renders)
  for (let size = -1; size !== drawn.size; ) {
    size = drawn.size;
    ts.forEachChild(source, (node) => {
      if (ts.isFunctionDeclaration(node) && node.name !== undefined && drawn.has(node.name.text)) collect(node, true);
    });
  }
  const found: { tag: string; line: number; underDrawer: boolean }[] = [];
  const visit = (node: ts.Node, underDrawer: boolean): void => {
    const tag = tagName(node);
    if (tag !== undefined && ROUTES.has(tag)) {
      found.push({ tag, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, underDrawer });
    }
    const holds = underDrawer || tag === "SideDrawer" || (ts.isFunctionDeclaration(node) && node.name !== undefined && drawn.has(node.name.text));
    ts.forEachChild(node, (child) => visit(child, holds));
  };
  visit(source, false);
  return found;
}

describe("the app shell", () => {
  it("draws the page before the bar and the sidebar, so Tab reaches the page first and there is nothing to skip", () => {
    const text = read("_layout.tsx");
    expect(text.indexOf("<ShellTabSlot />")).toBeGreaterThan(0);
    expect(text.indexOf("<ShellTabSlot />")).toBeLessThan(text.indexOf("<ShellNav"));
  });

  it.each(SHELLS)("renders the routes under side chats' sidebar, in every branch (%s)", (file) => {
    const routes = routeElements(file);
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.filter((route) => !route.underDrawer)).toEqual([]);
  });
});
