import { describe, expect, test } from "vitest";

import { needsWords, stateWords } from "./derive";
import { liveThings } from "./live-model";
import { EMPTY_BOOK, heard } from "./runs";
import type { Thing } from "./types";

const NOW = 1_000_000;
const thing = (over: Partial<Thing> = {}): Thing => ({ id: "t", title: "Booking a table", state: "needs", ...over });
const run = (over: Record<string, unknown> = {}) => ({
  runId: "r1",
  title: "Booking a table",
  state: "waiting" as const,
  startedAt: NOW,
  kind: "browser" as const,
  site: "opentable.com",
  ...over,
});
const row = (r: ReturnType<typeof run>) => liveThings(heard(EMPTY_BOOK, { kind: "run_start", run: r }, NOW), new Map(), "Sylo")[0];

describe("what a task waiting on the person says", () => {
  test("a question reads Needs your answer, an approval Needs your OK, a take-over Needs you", () => {
    expect(stateWords(thing({ asks: true }), NOW)).toBe("Needs your answer");
    expect(needsWords(thing({ asks: true }))).toBe("Needs your answer");
    expect(stateWords(thing(), NOW)).toBe("Needs your OK");
    expect(stateWords(thing({ hand: true }), NOW)).toBe("Needs you");
    // the person's hand wins over a question asked on the same wait
    expect(stateWords(thing({ hand: true, asks: true }), NOW)).toBe("Needs you");
  });

  test("a waiting run that put a question is marked, so its row reads Needs your answer", () => {
    const asked = row(run({ question: "Which time?" }));
    expect(asked).toMatchObject({ state: "needs", asks: true });
    expect(stateWords(asked as Thing, NOW)).toBe("Needs your answer");
  });

  test("a waiting run with no question stays an approval, and a hand-over with a question stays Needs you", () => {
    const plain = row(run());
    expect(plain).not.toHaveProperty("asks");
    expect(stateWords(plain as Thing, NOW)).toBe("Needs your OK");
    const handed = row(run({ handover: true, question: "Tap Reserve" }));
    expect(handed).not.toHaveProperty("asks");
    expect(stateWords(handed as Thing, NOW)).toBe("Needs you");
  });

  test("a run that is not waiting is not marked", () => {
    expect(row(run({ state: "running" }))).not.toHaveProperty("asks");
  });
});
