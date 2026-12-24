// Where a task came from is said on its row ("from Code", "from Meeting notes"), and the wiring that says it is read from the source, as this repo's
// guard tests read one (title-surfaces.guard.test.ts): the row asks for the hub app's name, passes it to the words, and draws the line. Each of these fails
// when the one thing it names is taken away, which no pure test of `fromWords` sees (a row that stops passing the name says "from an app" and still passes).
import { describe, expect, test } from "vitest";

import { readFileSync } from "../../ui/headlessChrome.ts";

/** Code only: a comment that names a call is not a call. */
const code = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

const row = code(readFileSync(new URL("./TaskRow.tsx", import.meta.url), "utf8"));
const names = code(readFileSync(new URL("./app-name.ts", import.meta.url), "utf8"));

describe("a Tasks row says where its work came from", () => {
  test("it asks for the name of the hub app the work's source names, and hands that name to the words", () => {
    expect(row).toMatch(/const hubName = useHubAppName\(thing\.source\?\.app\);/);
    expect(row).toMatch(/const from = fromWords\(thing, hubName\);/);
  });

  test("it draws the line, on a footnote of its own under Sylo's, and says it to a screen reader", () => {
    expect(row).toMatch(/\{from \? \(\s*<Text variant="footnote"[^>]*>\s*\{from\}\s*<\/Text>\s*\) : null\}/);
    // a to-do's and a task's spoken row both end with where it came from
    expect(row).toMatch(/\[title, request\?\.words, state, where, from\]\.filter\(Boolean\)/);
    expect(row).toMatch(/\[spokenThing\(thing, state, derived\.metaSpoken\), from\]\.filter\(Boolean\)/);
  });
});

describe("a hub app's name comes from the Hub's catalogue and nowhere else", () => {
  test("no module that reaches a production bundle holds the sample data's names", () => {
    expect(names).not.toMatch(/journal\/items\/sample|SAMPLE_APP_NAMES/);
    expect(row).not.toMatch(/journal\/items\/sample|SAMPLE_APP_NAMES/);
  });
});
