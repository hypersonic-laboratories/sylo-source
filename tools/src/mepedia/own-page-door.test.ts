// The own page has one door: every own-page text reaches the store through `ArticlesDesk.#write`, and the completeness check runs there on the exact words handed to
// `pages.write`. A write added anywhere else, or a check moved out of the door, fails here.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE = readFileSync(fileURLToPath(new URL("../../../apps/edge/src/page-articles.ts", import.meta.url)), "utf8");

describe("the own page's one door", () => {
  it("pages.write is called from #write alone, and #write runs the completeness check (`#lacks`, which calls ownComplete) before it", () => {
    const calls = [...SOURCE.matchAll(/\bpages\.write\(/gu)];
    expect(calls).toHaveLength(1);
    const start = SOURCE.indexOf("async #write(");
    expect(start).toBeGreaterThan(0);
    const door = SOURCE.slice(start, calls[0]?.index ?? 0);
    expect(door).toContain("this.#lacks(");
    const lacks = SOURCE.slice(SOURCE.indexOf("#lacks(door: OwnDoor"));
    expect(lacks.slice(0, lacks.indexOf("\n  }\n"))).toContain("ownComplete(");
  });
});
