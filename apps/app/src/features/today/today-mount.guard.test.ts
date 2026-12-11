/**
 * What the Today tab costs to mount. A tab stays mounted once it has been seen, and a page that drew the hero, every card and the whole day in one
 * scroll view paid for all of it on the first visit. These hold the shape that avoids it: a virtualised list whose rows are the page's pieces (a
 * card a need), and a list that opens at its top rather than holding the end its bones fit.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const screen = code(fs.readFileSync(filePathOf(new URL("./TodayScreen.tsx", import.meta.url)), "utf8"));
const page = screen.slice(screen.indexOf("const pieces: Piece[]"), screen.indexOf("const top ="));

describe("the Today tab mounts only the pieces near the screen", () => {
  it("draws the page in a virtualised list, not a scroll view that maps it all", () => {
    expect(screen).toContain("<PlaceList");
    expect(screen).not.toMatch(/<(PlaceScrollView|ScrollView|Animated\.ScrollView)\b/);
    expect(screen).not.toContain("usePlaceRows(");
    expect(page).not.toContain("<NeedsCard");
  });

  it("gives every need a row of its own, rather than one piece holding the whole list", () => {
    expect(screen).toMatch(/needs\.forEach\(\(n, i\) => pieces\.push\(\{ key: `need-\$\{n\.thing\.id\}`/);
    expect(screen).toMatch(/const needCards = needs\.map\(/);
  });

  it("holds no press state across rows: nothing is recycled", () => {
    expect(screen).toMatch(/recycleItems=\{false\}/);
  });

  it("rises the day in on the unlock it sees, not on the seal before it", () => {
    expect(screen).toMatch(/if \(closed \|\| !sawClosed\) \{/);
    expect(screen).toMatch(/\}, \[closed, sawClosed\]\);/);
  });

  it("opens at the top: its list does not hold the end it reads while the bones fit the window", () => {
    expect(screen).toMatch(/<PlaceList[^>]*\bkeepsEnd=\{false\}/);
  });
});
