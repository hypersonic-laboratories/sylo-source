// The Feed's numbers in the client protocol (rules 330 and 331) are the numbers of the code that holds them: when one changes, the other follows, or this fails.
// The open gap once read "60 minutes" in the spec while the code held an open for a whole local day, and nothing noticed.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  EDITION_GAP_MINUTES,
  OPEN_FLOOR_MINUTES,
  OPEN_PICK_ROOM_MIN_USD,
  OPEN_PICKS_DAY_CAP_USD,
  PICK_MISSES_A_DAY,
  PULL_DAY_CAP_USD,
  PULL_GAP_SECONDS,
  PULL_ROOM_MIN_USD,
  PULL_RUN_CAP_USD,
  PULLS_A_DAY_MAX,
  PULLS_AN_HOUR_MAX,
  RUNS_A_DAY_MAX,
} from "@sylo/loop/feed-budget";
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

const cents = (usd: number): number => Math.round(usd * 100);
const WORD = ["no", "one", "two", "three", "four", "five", "six"];

describe("the Feed's numbers in the spec and in the code", () => {
  const when = rule(330);
  const asking = rule(331);

  it("rule 330: the open's gap, its floor, its misses and its money", () => {
    expect(when).toContain(`began more than ${EDITION_GAP_MINUTES} minutes ago and no update began in the last ${OPEN_FLOOR_MINUTES} minutes (\`open\``);
    expect(when).toContain(`${WORD[PICK_MISSES_A_DAY]} times in a local day`);
    expect(when).toContain(
      `spend at most ${cents(OPEN_PICKS_DAY_CAP_USD)} cents, one with less than ${cents(OPEN_PICK_ROOM_MIN_USD)} cents of them left is refused`,
    );
  });

  it("rule 330: the pull's gap, its few an hour and a day, its money and the day's updates", () => {
    expect(when).toContain(`less than ${PULL_GAP_SECONDS} seconds ago`);
    expect(when).toContain(`${PULLS_AN_HOUR_MAX} times in the last hour or ${PULLS_A_DAY_MAX} in the last day`);
    expect(when).toContain(`spends at most ${cents(PULL_RUN_CAP_USD)} cents of its own and the day's pulls together at most ${cents(PULL_DAY_CAP_USD)} cents`);
    expect(when).toContain(`one with less than ${cents(PULL_ROOM_MIN_USD)} cents of them left is refused`);
    expect(when).toContain(`inside ${WORD[RUNS_A_DAY_MAX]} updates`);
  });

  it("rule 331: the reasons an open is turned away name the same numbers", () => {
    expect(asking).toContain(`used their ${cents(OPEN_PICKS_DAY_CAP_USD)} cents`);
    expect(asking).toContain(
      `less than ${EDITION_GAP_MINUTES === 60 ? "an hour" : `${EDITION_GAP_MINUTES} minutes`} after the last update that kept a post or the last choice the model answered, or less than ${OPEN_FLOOR_MINUTES} minutes after any update`,
    );
    expect(asking).toContain(`${WORD[RUNS_A_DAY_MAX]} updates today`);
  });
});
