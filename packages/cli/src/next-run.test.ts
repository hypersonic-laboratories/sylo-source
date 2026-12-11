import { describe, expect, test } from "vitest";
import { endedWords, nextRunWords, routineOutcomeText } from "./output.ts";

// biome-ignore lint/security/noSecrets: a made-up routine id for the test
const ROUTINE = "cm91dGluZS1icmllZmluZw";
const at = (iso: string): number => Date.parse(iso);

describe("when a routine next runs, in words", () => {
  test("says today for a time later the same morning, the owner's 5:56 after 5:50", () => {
    // 05:50 and 05:56 in Lisbon (UTC+1 in October 2026 until the 25th)
    expect(nextRunWords({ at: at("2026-10-14T04:56:00Z"), tz: "Europe/Lisbon", now: at("2026-10-14T04:50:00Z") })).toBe("today at 5:56 AM");
  });

  test("says tomorrow once the day has passed, and the weekday and date beyond", () => {
    const now = at("2026-10-14T20:00:00Z");
    expect(nextRunWords({ at: at("2026-10-15T04:56:00Z"), tz: "Europe/Lisbon", now })).toBe("tomorrow at 5:56 AM");
    expect(nextRunWords({ at: at("2026-10-17T06:45:00Z"), tz: "Europe/Lisbon", now })).toBe("Saturday 17 October at 7:45 AM");
  });

  test("counts the days on the routine's clock, not on UTC's", () => {
    // 22:30 UTC on the 14th is already the 15th in Tokyo, where 08:00 on the 15th is still today
    expect(nextRunWords({ at: at("2026-10-14T23:00:00Z"), tz: "Asia/Tokyo", now: at("2026-10-14T22:30:00Z") })).toBe("today at 8:00 AM");
    // and 23:30 on the 14th in New York is the 15th in UTC: the 15th at 07:00 there is tomorrow
    expect(nextRunWords({ at: at("2026-10-15T11:00:00Z"), tz: "America/New_York", now: at("2026-10-15T03:30:00Z") })).toBe("tomorrow at 7:00 AM");
  });

  test("keeps noon and midnight on the 12-hour clock", () => {
    const now = at("2026-10-14T00:00:00Z");
    expect(nextRunWords({ at: at("2026-10-14T12:00:00Z"), tz: "UTC", now })).toBe("today at 12:00 PM");
    expect(nextRunWords({ at: at("2026-10-15T00:05:00Z"), tz: "UTC", now })).toBe("tomorrow at 12:05 AM");
  });
});

describe("when a run ended, in words", () => {
  // 15:44 UTC on 10 November 2026 is 4:44 AM on the 11th in Auckland (UTC+13) and 7:44 AM on the 10th in Los Angeles (UTC-8)
  const ended = at("2026-11-10T15:44:00Z");
  const now = at("2026-11-10T16:03:00Z");

  test("H7: counts the minutes from the host's clock and says the time on the routine's own clock, never UTC", () => {
    expect(endedWords({ at: ended, tz: "Pacific/Auckland", now })).toBe("19 minutes ago (4:44 AM)");
    expect(endedWords({ at: ended, tz: "America/Los_Angeles", now })).toBe("19 minutes ago (7:44 AM)");
    expect(endedWords({ at: ended, tz: "Pacific/Auckland", now })).not.toContain("3:44");
  });

  // B4: a record line gave "8:12" with no zone and the reply called it "your time" while the person was in Los Angeles and the routine's zone was Auckland.
  test("B4: names the routine's zone when it is not the person's own, in every form, and says nothing of a zone that is", () => {
    expect(endedWords({ at: ended, tz: "Pacific/Auckland", now, zone: "America/Los_Angeles" })).toBe("19 minutes ago (4:44 AM Auckland time)");
    expect(endedWords({ at: ended, tz: "America/Los_Angeles", now, zone: "America/Los_Angeles" })).toBe("19 minutes ago (7:44 AM)");
    expect(endedWords({ at: ended, tz: "America/Argentina/Buenos_Aires", now, zone: "UTC" })).toBe("19 minutes ago (12:44 PM Buenos Aires time)");
    expect(endedWords({ at: ended, tz: "UTC", now: at("2026-11-10T15:44:20Z"), zone: "Europe/Lisbon" })).toBe("less than a minute ago (3:44 PM UTC)");
    expect(endedWords({ at: ended, tz: "Pacific/Auckland", now: at("2026-11-10T18:50:00Z"), zone: "America/Los_Angeles" })).toBe(
      "3 hours ago (today at 4:44 AM Auckland time)",
    );
    expect(endedWords({ at: ended, tz: "Pacific/Auckland", now: at("2026-11-12T18:50:00Z"), zone: "America/Los_Angeles" })).toBe(
      "Wednesday 11 November at 4:44 AM Auckland time",
    );
    // the person's zone not being known names nothing: the line is as it was
    expect(endedWords({ at: ended, tz: "Pacific/Auckland", now })).toBe("19 minutes ago (4:44 AM)");
  });

  test("says one minute, less than a minute (also for a clock that moved back), hours within the day and the day beyond", () => {
    expect(endedWords({ at: ended, tz: "UTC", now: at("2026-11-10T15:45:30Z") })).toBe("1 minute ago (3:44 PM)");
    expect(endedWords({ at: ended, tz: "UTC", now: at("2026-11-10T15:44:20Z") })).toBe("less than a minute ago (3:44 PM)");
    expect(endedWords({ at: ended, tz: "UTC", now: at("2026-11-10T15:40:00Z") })).toBe("less than a minute ago (3:44 PM)");
    expect(endedWords({ at: ended, tz: "UTC", now: at("2026-11-10T18:50:00Z") })).toBe("3 hours ago (today at 3:44 PM)");
    expect(endedWords({ at: ended, tz: "UTC", now: at("2026-11-12T18:50:00Z") })).toBe("Tuesday 10 November at 3:44 PM");
  });
});

describe("a signed routine's outcome", () => {
  test("says when it next runs in the routine's zone, so the reply never guesses the day", () => {
    const next = { at: at("2026-10-14T04:56:00Z"), tz: "Europe/Lisbon", now: at("2026-10-14T04:50:00Z") };
    expect(routineOutcomeText("signed", ROUTINE, undefined, next)).toBe(
      `signed: The person signed the routine on their device. Routine ${ROUTINE} next runs today at 5:56 AM (Europe/Lisbon).`,
    );
    expect(routineOutcomeText("signed", ROUTINE, "kept", next)).toBe(
      `signed: The person signed the routine on their device, with its allowances. Routine ${ROUTINE} next runs today at 5:56 AM (Europe/Lisbon).`,
    );
    expect(routineOutcomeText("signed", ROUTINE, "dropped", next)).toBe(
      `signed: The person signed the routine on their device, without its allowances, so each action it takes asks them first. Routine ${ROUTINE} next runs today at 5:56 AM (Europe/Lisbon).`,
    );
  });

  test("keeps the spec's own line where the routine has no next time", () => {
    expect(routineOutcomeText("signed", ROUTINE)).toBe(`signed: The person signed the routine on their device. Routine ${ROUTINE} runs from its next time.`);
  });

  // a day is 23 or 25 hours long where the clocks change: "tomorrow" is the next calendar day, not 24 hours on
  describe("where the clocks change", () => {
    test("spring forward, Lisbon: Saturday 23:30, Monday 7:45 is not tomorrow", () => {
      expect(nextRunWords({ at: at("2026-03-30T06:45:00Z"), tz: "Europe/Lisbon", now: at("2026-03-28T23:30:00Z") })).toBe("Monday 30 March at 7:45 AM");
    });
    test("spring forward, New York: Saturday 23:30, Monday 7:00 is not tomorrow", () => {
      expect(nextRunWords({ at: at("2026-03-09T11:00:00Z"), tz: "America/New_York", now: at("2026-03-08T04:30:00Z") })).toBe("Monday 9 March at 7:00 AM");
    });
    test("fall back, Lisbon: 00:30 on the change day, the next morning is tomorrow", () => {
      expect(nextRunWords({ at: at("2026-10-26T07:45:00Z"), tz: "Europe/Lisbon", now: at("2026-10-24T23:30:00Z") })).toBe("tomorrow at 7:45 AM");
    });
    test("an ordinary night still says tomorrow", () => {
      expect(nextRunWords({ at: at("2026-06-11T06:45:00Z"), tz: "Europe/Lisbon", now: at("2026-06-10T22:00:00Z") })).toBe("tomorrow at 7:45 AM");
    });
  });
});
