/**
 * What the Feed tab costs to mount. A tab stays mounted once it has been seen, so a page that drew every post in a scroll view paid for the whole
 * stream (and every picture it could hold) on the first visit. These hold the shape that avoids it: a virtualised list of memoised rows, a picture
 * asked for only by a row that is drawn, and a list that opens at its top rather than holding the end its bones fit.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const screen = code(fs.readFileSync(filePathOf(new URL("./FeedScreen.tsx", import.meta.url)), "utf8"));
const page = screen.slice(screen.indexOf("const page = ("), screen.indexOf("const toast = ("));

describe("the Feed tab mounts only the posts near the screen", () => {
  it("draws its posts in a virtualised list, not a scroll view that maps them all", () => {
    expect(screen).toContain("<PlaceList");
    expect(screen).not.toMatch(/<(PlaceScrollView|ScrollView|Animated\.ScrollView)\b/);
    expect(screen).not.toContain("usePlaceRows(");
    expect(page).not.toContain("<FeedPost");
  });

  it("keeps each post a memoised row, so a render of the page does not draw them again", () => {
    expect(screen).toMatch(/const PostRow = memo\(function PostRow/);
    expect(screen).toMatch(/recycleItems=\{false\}/);
  });

  it("asks for a post's pictures only where its row is drawn: a row is near the screen by being mounted", () => {
    expect(screen).toMatch(/<FeedPost[^>]*\bnear\b/);
  });

  it("keeps a failed picture's place above the screen: a post the reader scrolled past is away", () => {
    expect(screen).toMatch(/<FeedPost[^>]*\baway=\{away\}/);
    expect(screen).not.toMatch(/<FeedPost[^>]*\baway=\{false\}/);
    // a row reads whether it is past the screen itself, from the list's viewability, so a fling draws only the rows that cross
    expect(screen).toMatch(/index < passed\.get\(\)/);
    expect(screen).toMatch(/useSyncExternalStore\(passed\.subscribe/);
    expect(screen).toMatch(/each\.index \?\? Number\.POSITIVE_INFINITY/);
  });

  it("opens at the top: its list does not hold the end it reads while the bones fit the window", () => {
    expect(screen).toMatch(/<PlaceList[^>]*\bkeepsEnd=\{false\}/);
  });
});
