// The number of tasks at once for a person who never chose one, in the client protocol (rule 1000 and the `prefs` table), is the code's: when one changes,
// the other follows, or this fails. The spec once said 10 there while the server had used 32 since #3105, and nothing noticed.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TASKS_AT_ONCE_DEFAULT } from "@sylo/protocol/client/prefs";
import { describe, expect, it } from "vitest";

const SPEC = readFileSync(fileURLToPath(new URL("../../docs/specs/client-protocol/v1.md", import.meta.url)), "utf8");

/** The text of one numbered rule, from its number to the next rule's. */
function rule(number: number): string {
  const from = SPEC.search(new RegExp(`^${number}\\. \\*\\*`, "mu"));
  expect(from, `rule ${number} is in the spec`).toBeGreaterThan(-1);
  const start = from + String(number).length;
  const to = SPEC.slice(start).search(/^\d+\. \*\*/mu);
  return SPEC.slice(from, to === -1 ? undefined : start + to).replace(/\s+/gu, " ");
}

describe("the tasks at once for a person who never chose, in the spec and in the code", () => {
  it("rule 1000 names the code's number", () => {
    expect(rule(1000)).toContain(`${TASKS_AT_ONCE_DEFAULT} for a person who never set one`);
  });

  it("the prefs table's tasksAtOnce row names the code's number", () => {
    const row = SPEC.split("\n").find((line) => line.startsWith("| `tasksAtOnce` |") && line.includes("absent until a device set it"));
    expect(row, "the prefs record's table has a tasksAtOnce row").toBeDefined();
    expect(row).toContain(`and ${TASKS_AT_ONCE_DEFAULT} stands`);
  });
});
