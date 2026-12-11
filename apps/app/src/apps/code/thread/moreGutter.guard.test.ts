import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (name: string): string => fs.readFileSync(`${filePathOf(new URL("./", import.meta.url))}${name}`, "utf8");

/** The web's "⋯" lies 22 pt over a bubble's end edge (./moreGutter), and a bubble's words keep 14 pt of its own padding plus the gutter. */
const BUTTON_OVER_EDGE = 22;
const FACE_PADDING = 14;

const MORE_GUTTER = Number(/MORE_GUTTER = (\d+)/.exec(read("moreGutter.ts"))?.[1]);

describe("the bubble's menu button", () => {
  it("never touches the last letter: the words stop at least 6 pt short of its box", () => {
    expect(FACE_PADDING + MORE_GUTTER - BUTTON_OVER_EDGE).toBeGreaterThanOrEqual(6);
  });

  it("is kept clear on the person's own bubble and on a reply", () => {
    const own = read("OwnBubble.tsx");
    const reply = read("Row.tsx");
    expect(own).toContain("MORE_GUTTER");
    expect(reply).toContain("moreClear");
  });
});

describe("a picture a tool gave back", () => {
  it("is drawn as the bounded whole thumbnail the person's own are, never a cropped full-width tile", () => {
    const row = read("Row.tsx");
    expect(row).toMatch(/<AttachmentsBlock refs=\{\[\.\.\.pictures\]\} side="them" thumbs \/>/);
  });
});
