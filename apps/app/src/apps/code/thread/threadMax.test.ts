// Remote's rows and its composer take one cap, so a bubble's edges are the composer's at every width (phone, a foldable's inner screen, the desktop shell at 1000 and 1920).
import { describe, expect, it } from "vitest";
import { layout } from "@/design/tokens";
import { chatMax } from "@/features/chat/column";
import { filePathOf } from "../../../../test-support/file-path";
import { THREAD_GUTTER, threadEdge, threadMax } from "./threadMax";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (name: string) => fs.readFileSync(filePathOf(new URL(`./${name}`, import.meta.url)), "utf8");
const view = fs.readFileSync(filePathOf(new URL("./ThreadView.tsx", import.meta.url)), "utf8");

describe("the thread's one width cap", () => {
  const pages: Array<[number, boolean]> = [
    [390, false],
    [673, false],
    [1000, true],
    [1000 - 280, true],
    [1920, true],
  ];
  it.each(pages)("a row's content is the composer's content in a %i wide page (shell %s)", (pageW, shell) => {
    const colMax = chatMax(pageW, shell);
    const rowBox = Math.min(pageW, threadMax(colMax));
    const composerBox = Math.min(pageW, threadMax(colMax));
    expect(rowBox - layout.gutter.compact * 2).toBe(composerBox - layout.gutter.compact * 2);
    expect(rowBox - layout.gutter.compact * 2).toBe(Math.min(colMax, pageW - layout.gutter.compact * 2));
  });

  it("is what ThreadView caps both the row column and the composer pad with", () => {
    expect(view).toMatch(/styles\.column, \{ maxWidth: threadMax\(colMax\) \}/);
    expect(view).toMatch(/styles\.composerPad, \{ maxWidth: threadMax\(colMax\) \}/);
    expect(view).not.toContain("dockMax");
  });

  it.each(pages)("the edge of a row and of the composer from the page is one value, the gutter on a phone (page %i, shell %s)", (pageW, shell) => {
    const colMax = chatMax(pageW, shell);
    const edge = threadEdge(pageW, colMax);
    expect(edge).toBe(layout.gutter.compact + Math.max(0, (pageW - colMax - layout.gutter.compact * 2) / 2));
    if (!shell) expect(edge).toBe(THREAD_GUTTER);
    // a row box capped at the column (the old cap) stands a second gutter in
    const oldRowEdge = (pageW - Math.min(pageW, colMax)) / 2 + THREAD_GUTTER;
    if (!shell) expect(oldRowEdge).not.toBe(edge);
  });

  it("Row and the composer pad read the same gutter constant, and neither writes a number", () => {
    const row = read("Row.tsx");
    expect(row).toMatch(/gutter: \{ paddingHorizontal: THREAD_GUTTER \}/);
    expect(view).toMatch(/composerPad: \{ paddingHorizontal: THREAD_GUTTER,/);
    expect(row).not.toMatch(/gutter: \{ paddingHorizontal: \d/);
    expect(view).not.toMatch(/composerPad: \{ paddingHorizontal: \d/);
  });
});
