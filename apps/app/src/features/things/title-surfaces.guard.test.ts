// No title surface draws a model's title raw. A task, a side chat and a routine are named by the model, and the model puts a bell or a bold mark in
// a name now and then. Producers wash a title where it is made (packages/protocol `plainTitle`); the app washes again where one is drawn, through
// the one display function (fx/plain-title.ts `titleWords`, or `thingTitle` for a thing's, which leaves a person's own to-do alone). This test reads
// the sources of the surfaces that draw one: every line of code in them that reaches a title says it through that function.
import { describe, expect, test } from "vitest";

import { readFileSync } from "../../ui/headlessChrome.ts";

/** Code only: a comment or a string of prose that names `thing.title` is not a draw. */
const code = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

/** A surface, and the names its title is read from (`thing.title`, `task.title`, ...). */
const SURFACES: readonly { file: string; from: readonly string[] }[] = [
  { file: "../things/TaskRow.tsx", from: ["thing"] },
  { file: "../things/NeedsCard.tsx", from: ["thing"] },
  { file: "../things/ThingPage.tsx", from: ["thing"] },
  { file: "../things/ThingSheet.tsx", from: ["thing"] },
  { file: "../things/TaskMenu.tsx", from: ["thing"] },
  { file: "../things/derive.ts", from: ["t"] },
  { file: "../background/TaskHeader.tsx", from: ["task"] },
  { file: "../background/task.ts", from: ["t"] },
  { file: "../search/Rows.tsx", from: ["result", "result.task"] },
  { file: "../sidechats/SidebarBody.tsx", from: ["t"] },
  { file: "../sidechats/ThreadMenu.tsx", from: ["thread", "shown"] },
  { file: "../routines/RoutinesList.tsx", from: ["row"] },
  { file: "../routines/RoutineSheet.tsx", from: ["row"] },
  { file: "../today/live-day.ts", from: ["run", "routine", "r"] },
];

/** A line may read the title raw only to hand it to a washer, or to compare it: never to draw it. */
const WASHED = /\b(titleWords|washedTitle|thingTitle|taskTitle|runTitle)\(/;

describe("every title surface draws a title through the one display function", () => {
  for (const surface of SURFACES) {
    test(surface.file.replace("../", ""), () => {
      const source = code(readFileSync(new URL(surface.file, import.meta.url), "utf8"));
      const read = new RegExp(`\\b(?:${surface.from.map((name) => name.replace(".", "\\.")).join("|")})\\.title\\b`);
      const raw = source
        .split("\n")
        .map((line, index) => ({ line, at: index + 1 }))
        .filter(({ line }) => read.test(line) && !WASHED.test(line))
        // a title handed on as data (a dependency list, a comparison, a map entry) is not a draw
        .filter(({ line }) => !/\[[^\]]*\.title\]\)?;?$/.test(line) && !/=== |!== |=> \[/.test(line) && !/^\s*(import|export type)/.test(line));
      expect(raw.map(({ at, line }) => `${at}: ${line.trim()}`)).toEqual([]);
    });
  }

  // The bell on staging was never in the title: it was the task's own emoji, drawn in the row's emoji column (client protocol, rule 692) while the task had
  // no page still yet. The sheet under the chat's header is a surface with no emoji, so its rows are drawn `plain`, and a plain row never reaches `emojiOf`.
  test("the Background tasks sheet draws its rows without the task's emoji", () => {
    const panel = code(readFileSync(new URL("../background/TasksPanel.tsx", import.meta.url), "utf8"));
    expect(panel.match(/<TaskRow\b[\s\S]*?\/>/)?.[0]).toMatch(/\bplain\b/);
    const row = code(readFileSync(new URL("./TaskRow.tsx", import.meta.url), "utf8"));
    expect(row.indexOf("plain === true")).toBeGreaterThan(-1);
    expect(row.indexOf("plain === true")).toBeLessThan(row.indexOf("emojiOf(thing)"));
    expect(row).not.toMatch(/plain === true[^:]*emojiOf/);
  });

  test("the display function is the protocol's washer, not a copy", () => {
    const plain = readFileSync(new URL("../../fx/plain-title.ts", import.meta.url), "utf8");
    expect(plain).toMatch(/from "@sylo\/protocol\/client\/plain-title"/);
  });
});
