/**
 * What the Library tab costs to mount. A tab stays mounted once it has been seen, and a shelf of tiles in a scroll view paid for every folder, every
 * face a folder shows and every item on the first visit. These hold the shape that avoids it: a virtualised list whose rows are bands as wide as the
 * grid has columns, one band in the list view, memoised rows, and a list that opens at its top rather than holding the end its bones fit.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const screen = code(fs.readFileSync(filePathOf(new URL("./LibraryScreen.tsx", import.meta.url)), "utf8"));
const phone = screen.slice(screen.indexOf("function PhoneLibrary"), screen.indexOf("type FolderBand"));

describe("the Library tab mounts only the tiles near the screen", () => {
  it("draws its folders and items in a virtualised list, not a scroll view that maps them all", () => {
    expect(screen).toContain("<PlaceList");
    expect(screen).not.toMatch(/<(PlaceScrollView|ScrollView|Animated\.ScrollView)\b/);
    expect(screen).not.toContain("usePlaceRows(");
    expect(phone).not.toMatch(/\{bands\.map\(/);
    expect(phone).not.toMatch(/\{shown\.items\.map\(/);
  });

  it("keeps each band a memoised row, so a render of the page does not draw them again", () => {
    expect(screen).toMatch(/const FoldersRow = memo\(function FoldersRow/);
    expect(screen).toMatch(/const ItemsRow = memo\(function ItemsRow/);
    expect(screen).toMatch(/recycleItems=\{false\}/);
  });

  it("bands the grid as wide as its columns, and the list view one a row", () => {
    expect(phone).toMatch(/const step = list \? 1 : cols;/);
    expect(phone).toMatch(/bands\.slice\(at, at \+ step\)/);
    expect(phone).toMatch(/shown\.items\.slice\(at, at \+ step\)/);
  });

  it("keeps the grid's gap between the bands, not only beside the tiles of one", () => {
    expect(screen).toMatch(/marginBottom: look\.gap/);
    expect(phone).toMatch(/space: at \+ step < bands\.length/);
    expect(phone).toMatch(/space: at \+ step < shown\.items\.length/);
  });

  it("opens at the top: its list does not hold the end it reads while the bones fit the window", () => {
    expect(screen).toMatch(/<PlaceList[^>]*\bkeepsEnd=\{false\}/);
  });
});
