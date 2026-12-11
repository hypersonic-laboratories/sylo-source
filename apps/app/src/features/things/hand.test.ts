import { describe, expect, test } from "vitest";

import { needsWords, stateWords } from "./derive";
import { handLine, liveThings, waitingLine } from "./live-model";
import { isGenericTitle, runTitle } from "./run-title";
import { EMPTY_BOOK, heard } from "./runs";
import type { Thing } from "./types";

const NOW = 1_000_000;
const thing = (over: Partial<Thing> = {}): Thing => ({ id: "t", title: "Booking TBD for 7pm Thursday", state: "needs", ...over });
const run = (over: Record<string, unknown> = {}) => ({
  runId: "r1",
  title: "Booking TBD for 7pm Thursday",
  state: "waiting" as const,
  startedAt: NOW,
  kind: "browser" as const,
  site: "opentable.com",
  ...over,
});
const rows = (r: ReturnType<typeof run>) => liveThings(heard(EMPTY_BOOK, { kind: "run_start", run: r }, NOW), new Map(), "Sylo");

describe("a task row that needs your hand in a browser", () => {
  test("its state reads Needs you; an approval still reads Needs your OK", () => {
    expect(stateWords(thing({ hand: true }), NOW)).toBe("Needs you");
    expect(needsWords(thing({ hand: true }))).toBe("Needs you");
    expect(stateWords(thing(), NOW)).toBe("Needs your OK");
  });

  test("its line is what it asks, then its label, and says it needs you in the browser only when it said nothing", () => {
    expect(rows(run({ handover: true, question: "Tap Reserve to confirm 7:00 PM", label: "7:00 PM is open" }))[0]).toMatchObject({
      state: "needs",
      hand: true,
      title: "Booking TBD for 7pm Thursday",
      line: "Tap Reserve to confirm 7:00 PM",
    });
    expect(rows(run({ handover: true, label: "7:00 PM is open" }))[0]?.line).toBe("7:00 PM is open");
    expect(rows(run({ handover: true }))[0]?.line).toBe(handLine());
  });

  test("a waiting run that is no hand-over keeps its words and is not marked", () => {
    const row = rows(run({ kind: undefined, site: undefined }))[0];
    expect(row?.line).toBe(waitingLine());
    expect(row).not.toHaveProperty("hand");
  });

  test("a browser opened with no title is named by its site, never Your browser", () => {
    expect(rows(run({ handover: true, open: true, title: "Your browser" }))[0]?.title).toBe("Browsing opentable.com");
  });
});

describe("a task's title", () => {
  test("is its own, or the place it went, or the web", () => {
    expect(runTitle("Booking TBD for 7pm Thursday", "opentable.com")).toBe("Booking TBD for 7pm Thursday");
    expect(runTitle("Your browser", "opentable.com")).toBe("Browsing opentable.com");
    expect(runTitle("  your browser ", undefined)).toBe("Browsing the web");
    expect(runTitle(undefined, "")).toBe("Browsing the web");
    expect(isGenericTitle("Browser")).toBe(true);
    expect(isGenericTitle("Browser history cleanup")).toBe(false);
  });
});
