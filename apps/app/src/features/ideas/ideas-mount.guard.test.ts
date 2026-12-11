/**
 * What the Ideas tab costs to mount. A new person's list is forty or so cards, and a tab stays mounted once it has been seen, so a page that draws
 * every card in a scroll view paid for all of them (hundreds of native views) on the first visit and again, in a render of every card, on each
 * return. These hold the shape that avoids it: a virtualised list, a memoised row, and no read of the tab's focus by the page itself.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const screen = code(fs.readFileSync(filePathOf(new URL("./IdeasScreen.tsx", import.meta.url)), "utf8"));
const page = screen.slice(screen.indexOf("export function IdeasScreen"), screen.indexOf("function UndoToast"));

describe("the Ideas tab mounts only the cards near the screen", () => {
  it("draws its cards in a virtualised list, not a scroll view that maps them all", () => {
    expect(screen).toContain("<PlaceList");
    expect(screen).not.toMatch(/<(PlaceScrollView|ScrollView|Animated\.ScrollView)\b/);
    expect(page).not.toContain("<IdeaCard");
  });

  it("keeps each card a memoised row, so a render of the page does not draw them again", () => {
    expect(screen).toMatch(/const IdeaRow = memo\(function IdeaRow/);
    expect(screen).toMatch(/recycleItems=\{false\}/);
  });

  it("does not read the tab's focus in the page: a tab coming to the front draws the toast only", () => {
    expect(page).not.toContain("useScreenFocused(");
    expect(screen).toMatch(/function UndoToast[\s\S]*useScreenFocused\(\)/);
  });

  it("opens at the top: its list does not hold the end it reads while the bones fit the window", () => {
    expect(screen).toMatch(/<PlaceList[^>]*\bkeepsEnd=\{false\}/);
    expect(screen).not.toMatch(/<PlaceList[^>]*\bkey=/);
    const list = code(fs.readFileSync(filePathOf(new URL("../../ui/list-place/PlaceList.tsx", import.meta.url)), "utf8"));
    expect(list).toMatch(/keepsEnd = true/);
    expect(list).toMatch(/ownsEnd = !keepsEnd/);
  });
});
