import { describe, expect, test } from "vitest";
import { NOW, session } from "./session.fixture.ts";
import { describeTime } from "./time.ts";

describe("sylo time now", () => {
  test("tells the time in UTC by default", async () => {
    expect(await session().run("sylo time now")).toBe("2026-10-06T12:00:00Z (UTC)\nTuesday, 6 October 2026, 12:00");
  });

  test.for([
    ["Europe/Lisbon", NOW, "2026-10-06T13:00:00+01:00 (Europe/Lisbon)\nTuesday, 6 October 2026, 13:00"],
    ["America/New_York", NOW, "2026-10-06T08:00:00-04:00 (America/New_York)\nTuesday, 6 October 2026, 08:00"],
    ["Asia/Kolkata", NOW, "2026-10-06T17:30:00+05:30 (Asia/Kolkata)\nTuesday, 6 October 2026, 17:30"],
    ["Pacific/Kiritimati", NOW, "2026-10-07T02:00:00+14:00 (Pacific/Kiritimati)\nWednesday, 7 October 2026, 02:00"],
    ["Europe/London", Date.UTC(2026, 0, 1, 0, 0, 59, 999), "2026-01-01T00:00:59Z (Europe/London)\nThursday, 1 January 2026, 00:00"],
  ] as const)("in %s", ([zone, now, text]) => {
    expect(describeTime(now, zone)).toBe(text);
  });

  test("in a zone given by the flag", async () => {
    expect(await session().run("sylo time now --zone Europe/Lisbon")).toBe("2026-10-06T13:00:00+01:00 (Europe/Lisbon)\nTuesday, 6 October 2026, 13:00");
  });

  test("tells the time where the person is when a device has reported a zone, and in the zone asked for when one is given", async () => {
    const run = session({ zone: "America/Los_Angeles", now: Date.UTC(2026, 9, 22, 0, 57) });
    expect(await run.run("sylo time now")).toBe("2026-10-21T17:57:00-07:00 (America/Los_Angeles)\nWednesday, 21 October 2026, 17:57");
    expect(await run.run("sylo time now --zone UTC")).toBe("2026-10-22T00:57:00Z (UTC)\nThursday, 22 October 2026, 00:57");
  });

  test.for(["--tz", "--timezone", "--time-zone", "--zone=Europe/Lisbon"])("takes the zone as %s too, as `sylo schedule` does", async (flag) => {
    const command = flag.includes("=") ? `sylo time now ${flag}` : `sylo time now ${flag} Europe/Lisbon`;
    expect(await session().run(command)).toBe("2026-10-06T13:00:00+01:00 (Europe/Lisbon)\nTuesday, 6 October 2026, 13:00");
  });

  test("takes the zone without the action's name, as it is the only action", async () => {
    expect(await session().run("sylo time --zone Europe/Lisbon")).toBe("2026-10-06T13:00:00+01:00 (Europe/Lisbon)\nTuesday, 6 October 2026, 13:00");
  });

  test("still says --zone for a zone it can't read, whichever name it was given", async () => {
    expect(await session().run("sylo time now --timezone Mars/Olympus")).toBe(
      "error invalid_flag_value: --zone takes a time zone's IANA name.\nhint: Such as Europe/Lisbon, America/New_York or UTC.",
    );
  });

  test.for(["Mars/Olympus", "Lisbon", "+25:00"])("refuses the zone %s", async (zone) => {
    expect(await session().run(`sylo time now --zone '${zone}'`)).toBe(
      "error invalid_flag_value: --zone takes a time zone's IANA name.\nhint: Such as Europe/Lisbon, America/New_York or UTC.",
    );
  });
});

describe("sylo time set", () => {
  test("keeps the zone they say they live in, which the time is then told in", async () => {
    const run = session({ zone: "Europe/London" });
    expect(await run.run("sylo time set --zone America/Vancouver")).toBe(
      "Their time zone is America/Vancouver now. A routine they made keeps its own zone: change one with sylo schedule update --tz.",
    );
    expect(await run.run("sylo time now")).toBe("2026-10-06T05:00:00-07:00 (America/Vancouver)\nTuesday, 6 October 2026, 05:00");
  });

  test("refuses a zone the runtime doesn't know, as `time now` does, and keeps nothing", async () => {
    const run = session({ zone: "Europe/London" });
    expect(await run.run("sylo time set --zone Mars/Olympus")).toBe(
      "error invalid_flag_value: --zone takes a time zone's IANA name.\nhint: Such as Europe/Lisbon, America/New_York or UTC.",
    );
    expect(run.ctx.clock.zone?.()).toBe("Europe/London");
  });

  test("says so when the zone can't be kept now", async () => {
    const run = session();
    Object.assign(run.ctx, { clock: { now: () => NOW, keep: () => false } });
    expect(await run.run("sylo time set --zone Asia/Tokyo")).toBe("Their time zone can't be kept right now; it is unchanged.");
  });

  test("leaves the bare form to `time now`: the zone alone is the time there", async () => {
    expect(await session().run("sylo time --zone Asia/Tokyo")).toBe("2026-10-06T21:00:00+09:00 (Asia/Tokyo)\nTuesday, 6 October 2026, 21:00");
  });
});
