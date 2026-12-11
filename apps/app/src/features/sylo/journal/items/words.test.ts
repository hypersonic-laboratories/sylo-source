// The words a span says while it waits for its summary, and the apps a legend names.

import type { LiveLine } from "@sylo/protocol/client/journal-items";
import { describe, expect, it } from "vitest";

import { appWords, headlineWords, liveLabel, liveWhenWords, noSummaryWords } from "./words";
import { fixedClock } from "./zone";

describe("what a span says without a summary", () => {
  it("says nothing is there when nothing is", () => {
    expect(noSummaryWords({ range: "week", count: 0, closed: true, state: "none" })).toBe("Nothing here.");
  });

  it("promises a summary for a span still going, once it ends", () => {
    expect(noSummaryWords({ range: "day", count: 3, closed: false, state: undefined })).toBe("I'll sum this day up once it ends.");
    expect(noSummaryWords({ range: "month", count: 9, closed: false, state: "making" })).toBe("I'll sum this month up once it ends.");
  });

  it("says what a closed span's summary is doing, only as the wire's state says it", () => {
    expect(noSummaryWords({ range: "week", count: 9, closed: true, state: "making" })).toBe("Writing this week up now.");
    expect(noSummaryWords({ range: "month", count: 9, closed: true, state: "capped" })).toBe("I'll write this month up tomorrow.");
    expect(noSummaryWords({ range: "year", count: 9, closed: true, state: "none" })).toBe("Not summed up yet.");
    expect(noSummaryWords({ range: "day", count: 2, closed: true, state: undefined })).toBe("Not summed up yet.");
  });
});

describe("the apps a legend names", () => {
  const names = (id: string) => ({ "a-expenses": "Expenses", "a-trips": "Trips" })[id];
  it("names them busiest first and counts the rest", () => {
    expect(appWords({ "a-trips": 2, "a-expenses": 4 }, 8, names)).toBe("Expenses 4, Trips 2, and 2 more");
    expect(appWords({ "a-trips": 2 }, 2, names)).toBe("Trips 2");
    expect(appWords({ "a-unknown": 1 }, 1, names)).toBe("An app 1");
  });
});

// A live line says "Working now" only when it is going; a conversation whose turn is over says when it last spoke.
describe("what a live line says beside its group", () => {
  const clock = fixedClock(0);
  const names = () => undefined;
  const since = Date.UTC(2026, 10, 4, 16, 20);
  const going: LiveLine = { group: "chat", line: "Planning the trip", since, source: { app: "chat", by: "person" } };
  const over: LiveLine = { ...going, over: true };

  it("is Working now for a line that is going and the last message's time for one that is over", () => {
    expect(liveWhenWords(going, clock)).toBe("Working now");
    expect(liveWhenWords(over, clock)).toBe("4:20 PM");
  });

  it("never tells a screen reader that a conversation which is over is working now", () => {
    expect(liveLabel(going, names, clock)).toBe("Planning the trip. Chat, working now");
    expect(liveLabel(over, names, clock)).toBe("Planning the trip. Chat, 4:20 PM");
    expect(liveLabel(over, names, clock).toLowerCase()).not.toContain("working");
  });
});

describe("the sentence under the header", () => {
  const base = { range: "day" as const, running: undefined, count: 0, going: 0, today: false, closed: true, state: undefined };
  const summary = {
    kind: "day" as const,
    key: "2026-11-10",
    at: 0,
    headline: "A day of fixes for you, mostly around sign-ins and the desktop app.",
    bullets: ["Fixed a popup", "Swept sign-ins"],
    stillOpen: [],
    stale: true as const,
  };

  it("is the summary's headline alone, its marked key phrases emphasised and no marker left: its bullets and the stale note are not part of it", () => {
    const marked = { ...summary, headline: "I helped you with **a trip to Tokyo** and **a few sign-ins**." };
    expect(headlineWords({ ...base, summary: marked })).toEqual({
      text: "I helped you with a trip to Tokyo and a few sign-ins.",
      parts: [
        { text: "I helped you with " },
        { text: "a trip to Tokyo", strong: true },
        { text: " and " },
        { text: "a few sign-ins", strong: true },
        { text: "." },
      ],
      placeholder: false,
    });
    expect(headlineWords({ ...base, summary }).parts).toEqual([{ text: summary.headline }]);
    // a third mark, or one left open, is never drawn raw
    const raw = headlineWords({ ...base, summary: { ...summary, headline: "**a** and **b** and **c** and **open" } });
    expect(raw.parts.filter((part) => part.strong)).toHaveLength(2);
    expect(raw.parts.map((part) => part.text).join("")).not.toContain("*");
  });

  it("bolds the count of Today's running line, and says what a span lacks in a placeholder", () => {
    expect(headlineWords({ ...base, summary: undefined, today: true, closed: false, count: 5, running: "5 things so far." })).toEqual({
      text: "5 things so far.",
      parts: [{ text: "5 things", strong: true }, { text: " so far." }],
      placeholder: false,
    });
    expect(headlineWords({ ...base, summary: undefined, today: true, closed: false, count: 0, going: 2 })).toEqual({
      text: "2 going.",
      parts: [{ text: "2 going." }],
      placeholder: true,
    });
    expect(headlineWords({ ...base, range: "week", summary: undefined, closed: false, count: 4 })).toEqual({
      text: "I'll sum this week up once it ends.",
      parts: [{ text: "I'll sum this week up once it ends." }],
      placeholder: true,
    });
  });
});
