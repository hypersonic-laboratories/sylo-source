// What the Hub lists, it lists one way: an app, a skill, a soul and your saved skills are the same row (a picture, a name, a line, a button; the whole row but
// the button opens the item), under a section heading that is a step above the name of any item. Souls were a shelf of
// their own, only their picture opened them, and a heading was the size of a name.
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const source = (file: string) => fs.readFileSync(new URL(file, import.meta.url), "utf8");

const SCREENS = [
  "./HubHome.tsx",
  "./HubShelf.tsx",
  "./HubDetail.tsx",
  "./HubUsage.tsx",
  "./HubSource.tsx",
  "./parts.tsx",
  "./detail-parts.tsx",
  "./detail-sections.tsx",
  "./store.tsx",
];

describe("one row for everything the Hub lists", () => {
  it("has no shelf, card or row of a kind of its own", () => {
    const home = source("./HubHome.tsx");
    const parts = source("./parts.tsx");
    expect(parts).not.toContain("SoulCard");
    expect(home).not.toContain("SoulCard");
    expect(home).not.toMatch(/function Souls\b/);
    // the three shelves, and "See all", are the same list of the same row
    expect(home.match(/<Columns\b/g)).toHaveLength(3);
    expect(source("./HubShelf.tsx")).toContain("<EntryRow");
    // your saved skills are that row too
    expect(home.slice(home.indexOf("function YourSkillsRow"))).toContain("<ShelfRow");
  });

  it("opens the item from the picture, the name and the line, and from nothing else but its own button", () => {
    const parts = source("./parts.tsx");
    const row = parts.slice(parts.indexOf("export function ShelfRow("), parts.indexOf("/** An entry as a row"));
    expect(row).toMatch(/<PressableScale[\s\S]*onPress=\{onOpen\}[\s\S]*\{picture\}[\s\S]*rowTitle[\s\S]*foot[\s\S]*<\/PressableScale>/);
    expect(row).toMatch(/<\/PressableScale>\s*<View style=\{styles\.rowButton\}>\{button\}<\/View>/);
  });
});

describe("the Hub's type", () => {
  it("heads a section a step above what it lists, with the app's own tokens", () => {
    const look = source("./look.tsx");
    expect(look).toMatch(/heading: hubType\("title\.1"/);
    expect(look).toMatch(/rowTitle: hubType\("body"/);
    const type = source("../../design/typography.ts");
    const size = (token: string) => Number(new RegExp(`${token.replace(".", "\\.")}"?: t\\(\\{ fontSize: (\\d+)`).exec(type)?.[1]);
    expect(size("title.1")).toBeGreaterThanOrEqual(size("body") + 6);
  });

  it("draws every section heading as a heading and every item name as a row title", () => {
    for (const file of SCREENS) {
      const text = source(file);
      expect(text, file).not.toMatch(/kind="(t3|headline|section)"/);
    }
    expect(source("./parts.tsx")).toMatch(/<T kind="heading" accessibilityRole="header">\s*\{title\}/);
  });
});

describe("what the Hub calls its apps", () => {
  it("says Apps, never Sylo apps", () => {
    for (const file of ["./words.ts", "./HubHome.tsx", "./parts.tsx", "./HubShelf.tsx"]) {
      expect(source(file), file).not.toMatch(/sylo apps/i);
    }
    expect(source("./words.ts")).toMatch(/get apps\(\) \{\s+return t`Apps`;/);
  });
});
