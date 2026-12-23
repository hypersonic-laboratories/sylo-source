// The one air above a Settings page's first block (./page-air): a page that opens with words stands as far under its title as one that opens with a card.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { BLOCK_AIR, LEDE, messageTop, NOTE } from "./page-air";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string, options: { recursive: true }): string[];
};
const src = filePathOf(new URL("../../", import.meta.url));
const pages = fs
  .readdirSync(src, { recursive: true })
  .filter((file) => file.endsWith(".tsx"))
  .map((file) => ({ file, code: fs.readFileSync(`${src}/${file}`, "utf8") }))
  // the pages, and the parts of a page that open one from a file of their own
  .filter(({ file, code }) => /<SettingsPage\b/.test(code) || /(slack\/parts|sylo\/NameScreen|VoiceSection|ChatPreview)\.tsx$/.test(file));

describe("a page's first block", () => {
  it("has one air above it, whatever it is", () => {
    expect(LEDE.marginTop).toBe(BLOCK_AIR);
    expect(NOTE.marginTop).toBe(BLOCK_AIR);
  });

  it("is never given a tighter one of the page's own", () => {
    expect(pages.length).toBeGreaterThan(40);
    const tight = pages.flatMap(({ file, code }) =>
      [
        ...code.matchAll(
          /^ {2}(lede|hero|form|privacy|siteLine|pageBody|preview|banner|phase|progress|thanks|section|bleed): \{[^}]*?\b(?:marginTop|paddingTop): (-?\d+)/gm,
        ),
      ]
        .filter((match) => Number(match[2]) < BLOCK_AIR)
        .map((match) => `${file}: ${match[1]} ${match[2]}`),
    );
    expect(tight).toEqual([]);
  });
});

describe("a page that is only a message", () => {
  it("sits down in a phone's page, and never closer than 48 in a short window", () => {
    expect(messageTop(852)).toBe(102);
    expect(messageTop(320)).toBe(48);
  });
});
