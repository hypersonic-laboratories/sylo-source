/**
 * Android draws a boxShadow as a BlurMaskFilter whose cached mask is keyed by the subpixel fraction of the view's transform, so a
 * shadow moving at subpixel offsets mints a new GPU mask every frame and memory ratchets. Every animated translate that moves a
 * shadow-bearing view must go through `snapPx` (design/motion.ts). This reads the overlays people open most and fails if one is not.
 *
 * It is a structural guard, not a text match: a style name or variable may be renamed freely. A style that moves a view with no
 * shadow of its own is marked `no-shadow` in the comment above it and is skipped; update this guard when one moves between the two.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { readFileSync } from "../ui/headlessChrome.ts";

const OVERLAYS = ["../features/sidechats/SideDrawer.tsx", "../ui/DetailSheet.tsx", "../ui/Banner.tsx", "../ui/Toast.tsx"];

type Moved = { at: string; snapped: boolean; noShadow: boolean };

const nameOf = (node: ts.Expression): string | undefined =>
  ts.isIdentifier(node) ? node.text : ts.isPropertyAccessExpression(node) ? node.name.text : undefined;

/** Whether the property sets a transform inside a `useAnimatedStyle` callback (a CSS keyframe object is not one: it cannot be snapped). */
function animated(node: ts.Node): boolean {
  for (let p: ts.Node = node.parent; p !== undefined; p = p.parent) if (ts.isCallExpression(p) && nameOf(p.expression) === "useAnimatedStyle") return true;
  return false;
}

function movesIn(rel: string): Moved[] {
  const text = readFileSync(new URL(rel, import.meta.url), "utf8");
  const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  const moved: Moved[] = [];
  const visit = (node: ts.Node): void => {
    const prop = ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && /^translate[XY]$/.test(node.name.text) ? node : undefined;
    if (prop !== undefined && animated(prop)) {
      let statement: ts.Node = prop;
      while (statement.parent !== undefined && !ts.isVariableStatement(statement)) statement = statement.parent;
      const line = file.getLineAndCharacterOfPosition(prop.getStart(file)).line + 1;
      moved.push({
        at: `${rel.replace("../", "")}:${line} ${prop.name.getText(file)}`,
        snapped: ts.isCallExpression(prop.initializer) && nameOf(prop.initializer.expression) === "snapPx",
        noShadow: /no-shadow/.test(statement.getFullText(file)),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return moved;
}

const moved = OVERLAYS.map(movesIn);
const all = moved.flat();

describe("shadows moved by an animated transform land on whole device pixels", () => {
  it("snaps every animated translate, except a style that marks itself no-shadow", () => {
    expect(all.filter((m) => !m.snapped && !m.noShadow).map((m) => m.at)).toEqual([]);
  });

  it("still holds every shadow-bearing overlay's transforms (a removed snap or a deleted animation fails here)", () => {
    const snapped = moved.map((m) => m.filter((each) => each.snapped).length);
    // SideDrawer: the card and its shade, each also in its Reduce Motion dissolve (four)
    expect(snapped).toEqual([4, 2, 1, 1]);
  });
});
