import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (file: string) => fs.readFileSync(filePathOf(new URL(`./${file}`, import.meta.url)), "utf8");

/** Every surface that draws a song's title and artist says the take label through `subline`, so two takes of one title can be told apart on all of them. */
describe("the take label on every title line", () => {
  it.each(["NowPlayingScreen.tsx", "parts.tsx"])("%s draws its artist line through subline", (file) => {
    const source = read(file);
    expect(source).toContain("subline(");
  });

  it("Now Playing reads the label by the player's song id", () => {
    for (const file of ["NowPlayingScreen.tsx"]) expect(read(file)).toContain("useTakeLabelOf(");
  });
});

/** The status of a take ("Take 1 · Ready", "Plays next") is its own line and never cut to a few characters beside the buttons. */
describe("a take's status line in the making row", () => {
  it("is drawn whole, and the buttons sit under it", () => {
    const source = read("Making.tsx");
    expect(source).toContain("takeLine(");
    expect(source).not.toMatch(/footnote"[^>]*numberOfLines=\{1\}/u);
    expect(source).toContain("buttons:");
  });
});
