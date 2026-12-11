import { describe, expect, it } from "vitest";
import { routineWords, zoneLabel, zoneName } from "./words.ts";

describe("a routine card's words", () => {
  it("says when it runs, how it tells, and what it may read, from the schedule and the scopes alone", () => {
    expect(routineWords({ tz: "Europe/Lisbon", at: [420], days: [1, 2, 3, 4, 5] }, ["connectors", "core"], "Europe/Lisbon", "en-US")).toEqual({
      when: "Weekdays at 7:00 AM",
      brief: "Weekdays at 7:00 AM",
      rest: "at 7:00 AM",
      days: "Weekdays",
      times: ["7:00 AM"],
      zone: "Europe/Lisbon",
      zoneName: zoneLabel("Europe/Lisbon", "en-US"),
      isDeviceZone: true,
      reads: ["Your connected accounts, such as your email", "Your notes, and what it should look for"],
      tells: "Writes to you here, in this chat, when it has something for you.",
      lasts: "Runs on its own, even while your devices sleep, until you stop it. At most 400 days.",
    });
  });

  it("says a schedule of many times as its pattern in a list, and a few times as they are", () => {
    const every = (gap: number, count: number, first = 607) => Array.from({ length: count }, (_, index) => first + index * gap);
    const brief = (at: number[], days?: number[]) => routineWords({ tz: "UTC", at, ...(days === undefined ? {} : { days }) }, ["core"], "UTC", "en-US").brief;
    // Heads-up: every two hours, ten to eight
    expect(brief(every(120, 6))).toBe("Every day, every 2 hours, 10:07 AM to 8:07 PM");
    expect(brief(every(60, 4, 540), [1, 2, 3, 4, 5])).toBe("Weekdays, every hour, 9:00 AM to 12:00 PM");
    expect(brief(every(45, 4, 540))).toBe("Every day, every 45 minutes, 9:00 AM to 11:15 AM");
    // not evenly spaced: how many, between when
    expect(brief([480, 500, 700, 1000])).toBe("Every day, 4 times, 8:00 AM to 4:40 PM");
    // up to three are listed, as the page says them
    expect(brief([480, 720, 1080])).toBe("Every day at 8:00 AM, 12:00 PM and 6:00 PM");
    expect(brief([450])).toBe("Every day at 7:30 AM");
  });

  it("says the days of the month a routine runs on", () => {
    const when = (dates: number[]) => routineWords({ tz: "UTC", at: [540], dates }, ["core"], "UTC", "en-US").when;
    expect(when([1])).toBe("Monthly on the 1st at 9:00 AM");
    expect(when([1, 15])).toBe("Monthly on the 1st and the 15th at 9:00 AM");
    expect(when([2, 3, 11, 22])).toBe("Monthly on the 2nd, the 3rd, the 11th and the 22nd at 9:00 AM");
    expect(when([-1])).toBe("Monthly on the last day at 9:00 AM");
    expect(when([1, 15, -1])).toBe("Monthly on the 1st, the 15th and the last day at 9:00 AM");
  });

  it("names the days and every time, and says when the zone isn't this device's", () => {
    const words = routineWords({ tz: "America/New_York", at: [0, 545, 1439], days: [1, 4, 7] }, ["core"], "Europe/Lisbon", "en-US");
    expect([words.when, words.isDeviceZone, words.zoneName]).toEqual([
      "Monday, Thursday and Sunday at 12:00 AM, 9:05 AM and 11:59 PM",
      false,
      zoneLabel("America/New_York", "en-US"),
    ]);
    expect(routineWords({ tz: "UTC", at: [60] }, ["core"], undefined, "en-US").when).toBe("Every day at 1:00 AM");
    expect(routineWords({ tz: "UTC", at: [60], days: [6, 7] }, ["core"], "UTC", "en-US").when).toBe("Weekends at 1:00 AM");
  });

  it("says a weekly routine by its day, whatever the width of the screen or the zone: a Friday card never reads Every day (owner-asks-8)", () => {
    // the card and the list draw from this one formatter; the only schedule it calls every day is one with no days, or all seven
    const friday = (days?: number[]) => routineWords({ tz: "Etc/GMT", at: [1020], ...(days === undefined ? {} : { days }) }, ["core"], "UTC", "en-US");
    expect(friday([5]).when).toBe("Friday at 5:00 PM");
    expect(friday([5]).brief).toBe("Friday at 5:00 PM");
    expect(friday([5]).days).toBe("Friday");
    expect(friday([1, 5]).when).toBe("Monday and Friday at 5:00 PM");
    expect(friday([1, 2, 3, 4, 5, 6, 7]).when).toBe("Every day at 5:00 PM");
    expect(friday().when).toBe("Every day at 5:00 PM");
    // with this device's own language when none is given
    expect(routineWords({ tz: "UTC", at: [1020], days: [5] }, ["core"], "UTC").when).toMatch(/^.+ at .+$/);
    expect(routineWords({ tz: "UTC", at: [1020], days: [5] }, ["core"], "UTC").when).not.toMatch(/^Every day/);
  });

  it("writes the times and the days the way this device's language does, in no zone but the card's", () => {
    expect(routineWords({ tz: "Asia/Tokyo", at: [540, 1080], days: [1, 3] }, ["core"], "Asia/Tokyo", "ja-JP").when).toBe("月曜日 and 水曜日 at 9:00 and 18:00");
    expect(routineWords({ tz: "Europe/Madrid", at: [540] }, ["core"], "Europe/Madrid", "es-ES").times).toEqual(["9:00"]);
    expect(routineWords({ tz: "Asia/Seoul", at: [540] }, ["core"], "Asia/Seoul", "ko-KR").times).toEqual(["오전 9:00"]);
  });

  it("names a zone as a clock does, in the person's language, and by its city when the runtime can't", () => {
    const july = Date.UTC(2026, 6, 1);
    expect(zoneLabel("Asia/Tokyo", "en-US", july)).toBe("Japan Standard Time");
    expect(zoneLabel("America/Los_Angeles", "en-US", july)).toBe("Pacific Daylight Time");
    expect(zoneLabel("Asia/Tokyo", "ja-JP", july)).toBe("日本標準時");
    expect(zoneLabel("Not/AZone", "en-US", july)).toBe("AZone");
  });

  it("says a zone as its city", () => {
    expect([zoneName("America/Argentina/Buenos_Aires"), zoneName("Asia/Tokyo"), zoneName("UTC"), zoneName("Etc/GMT+5")]).toEqual([
      "Buenos Aires",
      "Tokyo",
      "UTC",
      "GMT+5",
    ]);
  });
});
