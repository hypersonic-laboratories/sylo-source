// The feed gives way to the person's own work, and only a pick from the shared pool (no model call) may start beside the drive. Both rest on two lines of
// the Durable Object (apps/edge/src/sylo.ts) that no desk-level test can see, because a routine is served on its own runs and a dev user keeps none:
// the feed's `busy` must see a routine going, and `#feedBesideDrive` must start nothing that is not a pick.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SYLO = readFileSync(fileURLToPath(new URL("../../apps/edge/src/sylo.ts", import.meta.url)), "utf8");

/** The text from `start` to the first line that is exactly `end` (its closing brace), `start` included. */
function between(start: string, end: string): string {
  const from = SYLO.indexOf(start);
  expect(from, `${start} is in sylo.ts`).toBeGreaterThan(-1);
  const to = SYLO.indexOf(end, from);
  expect(to).toBeGreaterThan(from);
  return SYLO.slice(from, to);
}

describe("the feed beside the person's work", () => {
  it("counts a routine that is being served as the person's work, which an edition waits for", () => {
    // the feed host is the one that supplies the planner's view of the person (`lately`, `standing`)
    const host = between(
      "      wakeAt: (at) => {\n        this.#setAlarm(at);\n        this.#feedBesideDrive(at);",
      "      lately: () => this.#home.latelyForPlanner(),",
    );
    expect(host).toMatch(/busy: \(\) =>[^\n]*this\.#routineRuns\?\.busy === true/);
  });

  it("starts nothing beside the drive that writes with a model: a pick only", () => {
    const beside = between("  #feedBesideDrive(at: number): void {", "\n  }\n");
    expect(beside).toContain("this.#feed.waitedOnPick");
    expect(beside).not.toMatch(/this\.#feed\.waitedOn(?!Pick)/);
    // beside a pass too (`runPasses`): only after the same check
    expect(beside.indexOf("waitedOnPick")).toBeLessThan(beside.indexOf("feedNow"));
  });

  it("keeps the alarm open for the pick it starts beside the drive", () => {
    // `ctx.waitUntil` holds nothing in an object: the drive has to track the run, or the alarm ends and the next pass starts beside it
    const beside = between("  #feedBesideDrive(at: number): void {", "\n  }\n").replace(/^\s*\/\/.*$/gm, "");
    expect(beside).toMatch(/this\.#track\(\s*driving,\s*this\.#feed\.alarm\(/);
    expect(beside).not.toContain("waitUntil");
  });
});
