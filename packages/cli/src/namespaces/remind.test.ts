import { MAX_REMINDER_TEXT } from "@sylo/protocol/client/reminders";
import { describe, expect, test } from "vitest";
import type { FiredReminderLine, ReminderBook, ReminderDraft, ReminderLine } from "../context.ts";
import { NOW, session } from "./session.fixture.ts";

/** The person's reminders as the command line reaches them: each add answered as `answer` says, with the first time as the draft's. */
function reminders(
  answer: "set" | "full" | "limit" | "not_allowed" | "not_asked" | "unchecked" | "unavailable" = "set",
  lines: readonly ReminderLine[] = [],
  ended: "cancelled" | "unknown" | "not_allowed" | "not_asked" | "unchecked" | "unavailable" = "cancelled",
  twin = false,
): ReminderBook & { readonly added: ReminderDraft[]; readonly cancelled: string[] } {
  const added: ReminderDraft[] = [];
  const cancelled: string[] = [];
  return {
    added,
    cancelled,
    add: async (draft) => {
      if (answer !== "set") {
        return { ok: false, reason: answer };
      }
      added.push(draft);
      return { ok: true, id: "m-abcdefg234", at: draft.at, ...(twin ? { already: true as const } : {}) };
    },
    list: async () => lines,
    cancel: async (id) => {
      if (ended === "cancelled") {
        cancelled.push(id);
      }
      return ended;
    },
  };
}

describe("no dash in a reminder's words", () => {
  const Dashed = "Dentist checkup \u2014 routine cleaning, 12\u201318 Nov";

  test("an em dash and an en range the model wrote are made plain", async () => {
    const lab = reminders();
    const labRun = session({ reminders: lab });
    await labRun.run(`sylo remind add --text "${Dashed}" --at 2026-10-07T15:00 --zone Europe/Lisbon`);
    expect(lab.added.map((each) => each.text)).toEqual(["Dentist checkup - routine cleaning, 12 to 18 Nov"]);
  });
});

describe("sylo remind", () => {
  test("sets a reminder at once and says what the person gets, with no card to sign", async () => {
    const book = reminders();
    const out = await session({ reminders: book }).run('sylo remind add --text "  Call mom  " --at 2026-10-06T18:00 --zone Europe/Lisbon');
    expect(out).toBe(
      'Reminder set for Tuesday 6 October 2026 at 6 pm (Europe/Lisbon): "Call mom". A notification and a message with these words come then; nothing needs a tap. It reads and writes nothing; work done once then (a summary, a check) is sylo ledger hold --in or --at, which waits while every device is away, and work that repeats is a routine: sylo schedule. Name the day as written here. id m-abcdefg234.',
    );
    expect(book.added).toEqual([{ text: "Call mom", at: Date.UTC(2026, 9, 6, 17, 0), zone: "Europe/Lisbon" }]);
  });

  // Breaks if the work that set a reminder against something they told their Sylo is not told of it, or the line is cut off the end of a long answer.
  test("one that goes against something they said is set, and the answer holds that line and the id", async () => {
    const book: ReminderBook = { ...reminders(), add: async (draft) => ({ ok: true, id: "m-abcdefg234", at: draft.at, against: 'Never "before" 9am.' }) };
    const out = await session({ reminders: book }).run(`sylo remind add --text "${"y".repeat(MAX_REMINDER_TEXT)}" --at 2026-10-07T08:00 --zone Europe/Lisbon`);
    expect(out).toContain("Reminder set for Wednesday 7 October 2026 at 8 am");
    expect(out).toContain('It goes against something said earlier: "Never \\"before\\" 9am.".');
    expect(out).toContain("id m-abcdefg234");
  });

  test("reads the time on the person's own clock when no zone is given, and repeats when asked", async () => {
    const book = reminders();
    const run = session({ reminders: book, zone: "America/New_York" });
    const out = await run.run("sylo remind add --text 'Take vitamins' --at 2026-10-07T08:30 --repeat weekdays");
    expect(out).toContain("(America/New_York), every weekday:");
    expect(book.added).toEqual([
      { text: "Take vitamins", at: Date.UTC(2026, 9, 7, 12, 30), zone: "America/New_York", schedule: { at: [510], days: [1, 2, 3, 4, 5] } },
    ]);
  });

  // A bench person in San Francisco asked for 8am on weekdays and 3pm on Thursday: set on a UTC clock they came out 7 hours early (01:00 and 08:00).
  test("lands a time the person gave on their own clock in their zone, daylight time included, not on the UTC clock", async () => {
    const book = reminders();
    const run = session({ reminders: book, zone: "America/Los_Angeles" });
    await run.run("sylo remind add --text 'Take your vitamins' --at 2026-10-28T08:00 --repeat weekdays");
    await run.run("sylo remind add --text 'Call the dentist' --at 2026-10-29T15:00");
    // Standard time starts on 1 November: a first time after it is eight hours behind UTC, not seven.
    await run.run("sylo remind add --text 'Stretch' --at 2026-11-02T08:00");
    expect(book.added.map((each) => [new Date(each.at).toISOString(), each.zone])).toEqual([
      ["2026-10-28T15:00:00.000Z", "America/Los_Angeles"],
      ["2026-10-29T22:00:00.000Z", "America/Los_Angeles"],
      ["2026-11-02T16:00:00.000Z", "America/Los_Angeles"],
    ]);
    // The same wall time said to be on UTC's clock is a different moment: the zone decides, which is why the prompt names the person's.
    await run.run("sylo remind add --text 'Call the dentist' --at 2026-10-29T15:00 --zone UTC");
    expect(new Date(book.added[3]?.at ?? 0).toISOString()).toBe("2026-10-29T15:00:00.000Z");
  });

  const EveryTwoHours = ["08:00", "10:00", "12:00", "14:00", "16:00", "18:00", "20:00"].map((each) => `--at ${each}`).join(" ");

  test("every 2 hours is one reminder with a time for each, not seven reminders", async () => {
    const book = reminders();
    const out = await session({ reminders: book }).run(`sylo remind add --text "Drink water" ${EveryTwoHours} --days daily --zone UTC`);
    expect(out).toContain('Reminder set for Tuesday 6 October 2026 at 2 pm (UTC), every 2 hours from 8:00 AM to 8:00 PM: "Drink water".');
    expect(book.added).toEqual([
      { text: "Drink water", at: Date.UTC(2026, 9, 6, 14, 0), zone: "UTC", schedule: { at: [480, 600, 720, 840, 960, 1080, 1200] } },
    ]);
  });

  // owner-asks-8: "tomorrow at 8 to call the dentist" was 8 am twice and 8 pm once. A bare hour is settled here, in code, so the same words give the same time.
  describe("an hour with no am or pm", () => {
    const at =
      (hours: number, minutes = 0) =>
      (day: number) =>
        Date.UTC(2026, 9, day, hours, minutes);
    const set = async (now: number, args: string): Promise<{ at: number; out: string; schedule?: unknown }> => {
      const book = reminders();
      const out = await session({ reminders: book, zone: "UTC", now }).run(`sylo remind add --text "Call" ${args}`);
      return { at: book.added[0]?.at ?? 0, out, schedule: book.added[0]?.schedule };
    };

    test("with a day named, an hour that is valid in the morning is the morning: tomorrow at 8 is 8 am at every hour of today", async () => {
      for (const now of [at(7, 30)(6), at(12)(6), at(15)(6), at(21, 59)(6)]) {
        expect((await set(now, "--at 2026-10-07T8")).at).toBe(at(8)(7));
      }
      expect((await set(at(15)(6), "--at 2026-10-07T9")).at).toBe(at(9)(7));
      expect((await set(at(15)(6), "--at 2026-10-07T10")).at).toBe(at(10)(7));
      expect((await set(at(15)(6), "--at 2026-10-07T11")).at).toBe(at(11)(7));
      expect((await set(at(15)(6), "--at 2026-10-07T12")).at).toBe(at(12)(7));
      // an hour that is not valid in the morning is the evening
      for (const hour of [1, 2, 3, 4, 5, 6, 7]) {
        expect((await set(at(15)(6), `--at 2026-10-07T${hour}`)).at).toBe(at(hour + 12)(7));
      }
      // and the answer says which, as written, and that the reading was made
      const out = (await set(at(15)(6), "--at 2026-10-07T8")).out;
      expect(out).toContain("Wednesday 7 October 2026 at 8 am (UTC)");
      expect(out).toContain("No am or pm was given, so the time is read inside waking hours: say it as written here.");
    });

    test("with no day, a bare hour is the next one inside waking hours: 7 is 7 pm, 8 is the next 8, 11 is 11 am, 12 is noon", async () => {
      // 12:00 on Tuesday: 8 is tonight, 9 and 10 too
      expect((await set(at(12)(6), "--at 8")).at).toBe(at(20)(6));
      expect((await set(at(12)(6), "--at 10")).at).toBe(at(22)(6));
      // 07:30: 8 is 8 am this morning, and a bare 7 is 7 pm
      expect((await set(at(7, 30)(6), "--at 8")).at).toBe(at(8)(6));
      expect((await set(at(7, 30)(6), "--at 7")).at).toBe(at(19)(6));
      expect((await set(at(15)(6), "--at 7")).at).toBe(at(19)(6));
      // at 23:00 the next waking 8 is tomorrow's 8 am, and 11 is tomorrow's 11 am
      expect((await set(at(23)(6), "--at 8")).at).toBe(at(8)(7));
      expect((await set(at(23)(6), "--at 11")).at).toBe(at(11)(7));
      expect((await set(at(7)(6), "--at 12")).at).toBe(at(12)(6));
      // a 24-hour hour is what it says
      expect((await set(at(7)(6), "--at 15")).at).toBe(at(15)(6));
    });

    test("in a repeat there is no day to be ahead of, so an hour that is valid in the morning is the morning", async () => {
      expect((await set(at(15)(6), "--at 8 --days weekdays")).schedule).toEqual({ at: [480], days: [1, 2, 3, 4, 5] });
      expect((await set(at(15)(6), "--at 7 --at 9 --days daily")).schedule).toEqual({ at: [540, 1140] });
    });

    test("a time the person gave in full is never read again, and what is not an hour is refused as before", async () => {
      expect((await set(at(15)(6), "--at 2026-10-07T20:00")).at).toBe(at(20)(7));
      expect((await set(at(15)(6), "--at 20:00")).at).toBe(at(20)(6));
      const refused = await set(at(15)(6), "--at 2026-10-07T25");
      expect(refused.out).toContain("--at takes a date and time or a time of day");
      expect((await set(at(15)(6), "--at 99")).out).toContain("--at takes a date and time or a time of day");
      // a day named whose every reading has passed says so
      expect((await set(at(23)(6), "--at 2026-10-06T8")).out).toContain("That time has already passed");
      // today's own bare hour, asked in the afternoon, is tonight's
      expect((await set(at(15)(6), "--at 2026-10-06T8")).at).toBe(at(20)(6));
    });
  });

  describe("an hour with no am or pm, on a clock that is not UTC", () => {
    const inZone = async (now: number, args: string): Promise<{ at: number; out: string }> => {
      const book = reminders();
      const out = await session({ reminders: book, zone: "America/New_York", now }).run(`sylo remind add --text "Call" ${args}`);
      return { at: book.added[0]?.at ?? 0, out };
    };

    test("the hour is on the clock of the zone, on the day the clocks go back too", async () => {
      // 2026-11-01 04:00 UTC is midnight in New York (EDT); the clocks go back at 2 am, so 8 am that day is EST, 13:00 UTC
      expect((await inZone(Date.UTC(2026, 10, 1, 4), "--at 2026-11-01T8")).at).toBe(Date.UTC(2026, 10, 1, 13));
      expect((await inZone(Date.UTC(2026, 10, 1, 4), "--at 2026-11-02T8")).at).toBe(Date.UTC(2026, 10, 2, 13));
      // with no day, from 3 pm EDT the next 8 is tonight's, 8 pm EDT
      expect((await inZone(Date.UTC(2026, 9, 6, 19), "--at 8")).at).toBe(Date.UTC(2026, 9, 7, 0));
    });
  });

  describe("an hour with no am or pm, where it is not an hour", () => {
    const run = async (args: string): Promise<{ added: number; out: string }> => {
      const book = reminders();
      const out = await session({ reminders: book, zone: "UTC", now: Date.UTC(2026, 9, 6, 15) }).run(`sylo remind add --text "Call" ${args}`);
      return { added: book.added.length, out };
    };

    test("a zero-padded hour is 24-hour notation and is refused as it always was, never read as the evening", async () => {
      for (const args of ["--at 07", "--at 2026-10-07T07", "--at 08"]) {
        const result = await run(args);
        expect(result.added).toBe(0);
        expect(result.out).toContain("--at takes a date and time or a time of day");
      }
    });

    test("several bare hours with no days say what several times a day need, not that they were dates", async () => {
      for (const args of ["--at 8 --at 9", "--at 8 --at 14:00"]) {
        const result = await run(args);
        expect(result.added).toBe(0);
        expect(result.out).toContain("Several times a day are one repeating reminder");
      }
    });
  });

  test("--repeat with several times of day keeps every one of them", async () => {
    const book = reminders();
    const out = await session({ reminders: book, zone: "UTC" }).run("sylo remind add --text 'Twice a day' --at 08:00 --at 20:00 --repeat daily");
    expect(out).toContain("8:00 AM");
    expect(book.added[0]?.schedule).toEqual({ at: [480, 1200] });
    await session({ reminders: book, zone: "UTC" }).run("sylo remind add --text 'Weekdays twice' --at 08:00 --at 12:00 --repeat weekdays");
    expect(book.added[1]?.schedule).toEqual({ at: [480, 720], days: [1, 2, 3, 4, 5] });
  });

  test("several times a day need the days they repeat on, and say so", async () => {
    const book = reminders();
    const out = await session({ reminders: book }).run(`sylo remind add --text "Water" ${EveryTwoHours} --zone UTC`);
    expect(out).toContain("Several times a day are one repeating reminder");
    expect(book.added).toEqual([]);
  });

  test("a weekday reminder is the next weekday at that time of day, with the weekdays kept", async () => {
    const book = reminders();
    const run = session({ reminders: book });
    const out = await run.run('sylo remind add --text "Stand-up" --at 09:00 --days weekdays --zone UTC');
    expect(out).toContain("Wednesday 7 October 2026 at 9 am (UTC), every weekday:");
    await run.run('sylo remind add --text "Gym" --at 07:30 --days mon --days thu --zone UTC');
    expect(book.added).toEqual([
      { text: "Stand-up", at: Date.UTC(2026, 9, 7, 9, 0), zone: "UTC", schedule: { at: [540], days: [1, 2, 3, 4, 5] } },
      { text: "Gym", at: Date.UTC(2026, 9, 8, 7, 30), zone: "UTC", schedule: { at: [450], days: [1, 4] } },
    ]);
  });

  test("a monthly reminder keeps the days of the month, and last is the last day", async () => {
    const book = reminders();
    const run = session({ reminders: book });
    const out = await run.run('sylo remind add --text "Pay rent" --at 09:00 --dates 1 --zone UTC');
    expect(out).toContain("Sunday 1 November 2026 at 9 am (UTC), on the 1st of every month:");
    await run.run('sylo remind add --text "Invoices" --at 17:00 --dates 15 --dates last --zone UTC');
    expect(book.added.map((each) => [each.at, each.schedule])).toEqual([
      [Date.UTC(2026, 10, 1, 9, 0), { at: [540], dates: [1] }],
      [Date.UTC(2026, 9, 15, 17, 0), { at: [1020], dates: [15, -1] }],
    ]);
  });

  test("hands the model the first time as a resolved day, its weekday in full: it copies a fact and never works one out", async () => {
    // 30 November 2026 is a Monday; a model asked to name it from "Mon 30 Nov" said Saturday and Friday (owner-asks-5)
    const run = session({ reminders: reminders(), now: Date.UTC(2026, 10, 2, 11, 0) });
    const last = await run.run('sylo remind add --text "Send invoices" --at 18:00 --dates last --zone Europe/Lisbon');
    expect(last).toContain("Monday 30 November 2026 at 6 pm (Europe/Lisbon), on the last day of every month:");
    expect(last).not.toMatch(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d/);
    const hours = await run.run(
      'sylo remind add --text "Drink water" --at 08:00 --at 10:00 --at 12:00 --at 14:00 --at 16:00 --at 18:00 --days daily --zone Europe/Lisbon',
    );
    expect(hours).toContain("Monday 2 November 2026 at noon (Europe/Lisbon)");
    const weekdays = await run.run('sylo remind add --text "Check the build" --at 09:00 --days weekdays --zone Europe/Lisbon');
    expect(weekdays).toContain("Tuesday 3 November 2026 at 9 am (Europe/Lisbon), every weekday:");
    // a day across the year's end is read on the reminder's own clock, in its own year
    const newYear = await run.run('sylo remind add --text "Party" --at 2026-12-31T23:30 --zone Pacific/Auckland');
    expect(newYear).toContain("Thursday 31 December 2026 at 11:30 pm (Pacific/Auckland)");
  });

  test("a date and time with --days or --dates is the first of a repeat, and --repeat keeps working", async () => {
    const book = reminders();
    const run = session({ reminders: book });
    await run.run('sylo remind add --text "Water plants" --at 2026-10-10T09:00 --repeat weekly --zone UTC');
    await run.run('sylo remind add --text "Rent" --at 2026-11-01T09:00 --dates 1 --zone UTC');
    expect(book.added.map((each) => each.schedule)).toEqual([
      { at: [540], days: [6] },
      { at: [540], dates: [1] },
    ]);
  });

  test("refuses a recurrence written as text, days with dates, and a schedule it cannot keep, writing nothing", async () => {
    const book = reminders();
    const run = session({ reminders: book });
    for (const line of [
      'sylo remind add --text "x" --at "FREQ=DAILY;BYHOUR=9" --zone UTC',
      'sylo remind add --text "x" --at "0 9 * * *" --zone UTC',
      'sylo remind add --text "x" --at 09:00 --days mon --dates 1 --zone UTC',
      'sylo remind add --text "x" --at 09:00 --dates 32 --zone UTC',
      'sylo remind add --text "x" --at 09:00 --dates 0 --zone UTC',
      'sylo remind add --text "x" --at 2026-10-07T09:00 --at 10:00 --days daily --zone UTC',
      'sylo remind add --text "x" --at 2026-10-07T09:00 --repeat daily --days mon --zone UTC',
    ]) {
      expect(await run.run(line), line).toContain("error");
    }
    expect(book.added).toEqual([]);
  });

  test("says a reminder the person already has is set, and sets nothing", async () => {
    const out = await session({ reminders: reminders("set", [], "cancelled", true) }).run(
      'sylo remind add --text "Drink water" --at 08:00 --at 10:00 --days daily --zone UTC',
    );
    expect(out).toContain("Already set, so nothing was added");
    expect(out).toContain("m-abcdefg234");
  });

  test("lists a reminder with several times or days of the month in words", async () => {
    const lines: ReminderLine[] = [
      { id: "m-abcdefg234", at: Date.UTC(2026, 9, 6, 14, 0), zone: "UTC", text: "Drink water", schedule: { at: [480, 600, 720, 840, 960, 1080, 1200] } },
      { id: "m-hijklmn567", at: Date.UTC(2026, 10, 1, 9, 0), zone: "UTC", text: "Pay rent", schedule: { at: [540], dates: [1, -1] } },
      { id: "m-opqrstu234", at: Date.UTC(2026, 9, 7, 9, 0), zone: "UTC", text: "Gym", schedule: { at: [540, 1080], days: [1, 4] } },
    ];
    expect(await session({ reminders: reminders("set", lines) }).run("sylo remind list")).toBe(
      [
        'm-abcdefg234: Tuesday 6 October 2026 at 2 pm (UTC), every 2 hours from 8:00 AM to 8:00 PM: "Drink water"',
        'm-hijklmn567: Sunday 1 November 2026 at 9 am (UTC), on the 1st and the last day of every month: "Pay rent"',
        'm-opqrstu234: Wednesday 7 October 2026 at 9 am (UTC), every Monday and Thursday at 9:00 AM and 6:00 PM: "Gym"',
      ].join("\n"),
    );
  });

  test("refuses a time that has passed, is too far, or is not a time, and a zone it cannot place, writing nothing", async () => {
    const book = reminders();
    const run = session({ reminders: book });
    expect(await run.run('sylo remind add --text "x" --at 2026-10-06T11:00 --zone UTC')).toContain("already passed");
    expect(await run.run('sylo remind add --text "x" --at 2028-10-06T11:00 --zone UTC')).toContain("at most a year");
    expect(await run.run('sylo remind add --text "x" --at tomorrow --zone UTC')).toContain("YYYY-MM-DDTHH:MM");
    expect(await run.run('sylo remind add --text "x" --at 2026-10-07T11:00')).toContain("time zone isn't known");
    expect(await run.run('sylo remind add --text "x" --at 2026-10-07T11:00 --zone Nowhere/Land')).toContain("error");
    expect(book.added).toEqual([]);
  });

  test("refuses a zone given as an offset, which the wire cannot carry, and words with a line separator", async () => {
    const book = reminders();
    const run = session({ reminders: book });
    for (const zone of ["+05:00", "-0300", "+05"]) {
      expect(await run.run(`sylo remind add --text "x" --at 2026-10-07T11:00 --zone ${zone}`)).toContain("error");
    }
    expect(await run.run('sylo remind add --text "one\u2028two" --at 2026-10-07T11:00 --zone UTC')).toContain("one line");
    expect(book.added).toEqual([]);
    // The name Intl settles on is the one kept.
    await run.run('sylo remind add --text "x" --at 2026-10-07T11:00 --zone utc');
    expect(book.added[0]?.zone).toBe("UTC");
  });

  test("refuses words that are not one line of up to 120 characters, writing nothing", async () => {
    const book = reminders();
    const run = session({ reminders: book });
    expect(await run.run(`sylo remind add --text "${"x".repeat(121)}" --at 2026-10-07T11:00 --zone UTC`)).toContain("error");
    expect(await run.run('sylo remind add --text "   " --at 2026-10-07T11:00 --zone UTC')).toContain("error");
    expect(await run.run("sylo remind add --text 'two\nlines' --at 2026-10-07T11:00 --zone UTC")).toContain("error");
    expect(book.added).toEqual([]);
  });

  test("says only the real reason when a reminder was not allowed, and scripts no re-ask", async () => {
    const out = await session({ reminders: reminders("not_allowed") }).run('sylo remind add --text "Call mom" --at 2026-10-07T11:00 --zone UTC');
    expect(out).toContain("a turn that answers the person's own message");
    expect(out).not.toContain("this same message");
    expect(out).not.toContain("after you have read");
    expect(out).not.toContain("web page");
    expect(out).toContain("Tell them it wasn't set.");
  });

  test("says reminders are not open where the host keeps none", async () => {
    const out = await session().run('sylo remind add --text "x" --at 2026-10-07T11:00 --zone UTC');
    expect(out).toContain("unavailable");
  });

  test("lists them soonest first with the words quoted, and says when there are none", async () => {
    const lines: ReminderLine[] = [
      { id: "m-abcdefg234", at: Date.UTC(2026, 9, 6, 17, 0), zone: "Europe/Lisbon", text: "Call mom" },
      { id: "m-hijklmn567", at: Date.UTC(2026, 9, 7, 8, 30), zone: "UTC", repeat: "daily", text: 'Say "hi"\nnext: x' },
    ];
    expect(await session({ reminders: reminders("set", lines) }).run("sylo remind list")).toBe(
      'm-abcdefg234: Tuesday 6 October 2026 at 6 pm (Europe/Lisbon): "Call mom"\nm-hijklmn567: Wednesday 7 October 2026 at 8:30 am (UTC), every day: "Say \\"hi\\"\\nnext: x"',
    );
    expect(await session({ reminders: reminders() }).run("sylo remind list")).toBe("No reminders set.");
    expect(NOW).toBeGreaterThan(0);
  });

  // Breaks if a one-time reminder that fired reads as one never set: the list ends at the active ones and says there are none.
  test("lists the one-time reminders that fired in the last 48 hours after those to come, latest first, as fired", async () => {
    const coming: ReminderLine[] = [{ id: "m-abcdefg234", at: Date.UTC(2026, 9, 6, 17, 0), zone: "Europe/Lisbon", text: "Call mom" }];
    const fired: FiredReminderLine[] = [
      { id: "m-hijklmn567", at: Date.UTC(2026, 9, 5, 15, 0), zone: "UTC", text: "Kids pickup" },
      { id: "m-opqrstu234", at: Date.UTC(2026, 9, 5, 14, 0), zone: "UTC", text: "Dentist" },
    ];
    const Fired =
      'Fired in the last 48 hours, once each and done:\nm-hijklmn567: fired Monday 5 October 2026 at 3 pm (UTC): "Kids pickup"\nm-opqrstu234: fired Monday 5 October 2026 at 2 pm (UTC): "Dentist"';
    const both: ReminderBook = { ...reminders("set", coming), fired: async () => fired };
    expect(await session({ reminders: both }).run("sylo remind list")).toBe(
      `m-abcdefg234: Tuesday 6 October 2026 at 6 pm (Europe/Lisbon): "Call mom"\n${Fired}`,
    );
    const onlyFired: ReminderBook = { ...reminders(), fired: async () => fired };
    expect(await session({ reminders: onlyFired }).run("sylo remind list")).toBe(`None still to come.\n${Fired}`);
    const unread: ReminderBook = { ...reminders("set", coming), fired: async () => "unavailable" };
    expect(await session({ reminders: unread }).run("sylo remind list")).toBe('m-abcdefg234: Tuesday 6 October 2026 at 6 pm (Europe/Lisbon): "Call mom"');
  });

  test("cancels by id, and says why when it cannot", async () => {
    const book = reminders();
    expect(await session({ reminders: book }).run("sylo remind cancel --id m-abcdefg234")).toBe("Reminder cancelled; it won't fire.");
    expect(book.cancelled).toEqual(["m-abcdefg234"]);
    expect(await session({ reminders: reminders("set", [], "unknown") }).run("sylo remind cancel --id m-abcdefg234")).toContain("not_found");
    expect(await session({ reminders: reminders("set", [], "not_allowed") }).run("sylo remind cancel --id m-abcdefg234")).toContain("not_allowed");
    expect(await session({ reminders: reminders("set", [], "unavailable") }).run("sylo remind cancel --id m-abcdefg234")).toContain("unavailable");
    expect(await session({ reminders: book }).run("sylo remind cancel --id nope")).toContain("invalid_flag_value");
  });

  // A reply carried a refusal's own word ("The reminder command won't take it from me"); in lab, where only code takes a reminder off, the refusal holds none of Sylo's banned words
  test("lab: the refusal of a removal that is code's alone holds no word a reply must not say", async () => {
    const lab = session({ reminders: reminders("set", [], "not_allowed") });
    const out = await lab.run("sylo remind cancel --id m-abcdefg234");
    expect(out).toContain("not_allowed");
    expect(out).toContain("Nothing was cancelled");
    expect(out).not.toMatch(/\b(command|agent|assistant|bot|worker|turn)s?\b/iu);
  });
});

describe("the time a reminder is set for, in the words it is told in", () => {
  // "Set: call my mum, Tuesday 3 November at 10:" ended at a colon in an owner's chat (owner-asks-6): a clock shape the reply can cut short is no way to hand a time over
  test.each([
    ["10:00", "10 am"],
    ["09:30", "9:30 am"],
    ["18:05", "6:05 pm"],
    ["00:00", "12 am"],
    ["00:30", "12:30 am"],
    ["12:00", "noon"],
    ["12:45", "12:45 pm"],
    ["23:59", "11:59 pm"],
  ])("says %s as %s, with no clock shape in it to stop at", async (clock, spoken) => {
    const out = await session({ reminders: reminders(), now: Date.UTC(2026, 10, 2, 11, 0) }).run(
      `sylo remind add --text "Call my mum" --at 2026-11-03T${clock} --zone UTC`,
    );
    expect(out).toContain(`Tuesday 3 November 2026 at ${spoken} (UTC)`);
    expect(out).not.toMatch(/\d:\d\d(?! [ap]m)/u);
  });

  test("a repeat they gave no time of day for is set for 9 am, and the answer says so: the model never asks", async () => {
    // "Remind me on the 5th of every month to pay the phone bill" asked "what time?" (owner-asks-6); the skill's "ask once" is for a reminder with no time at all
    const book = reminders();
    const run = session({ reminders: book, now: Date.UTC(2026, 10, 2, 11, 0) });
    const monthly = await run.run('sylo remind add --text "Pay the phone bill" --dates 5 --zone UTC');
    expect(monthly).toContain("Reminder set for Thursday 5 November 2026 at 9 am (UTC), on the 5th of every month:");
    expect(monthly).toContain("No time of day was given, so it is 9 am: say so.");
    const weekly = await run.run('sylo remind add --text "Water the plants" --days fri --zone UTC');
    expect(weekly).toContain("Friday 6 November 2026 at 9 am (UTC), every Friday:");
    const daily = await run.run('sylo remind add --text "Stretch" --repeat daily --zone UTC');
    expect(daily).toContain("at 9 am (UTC)");
    expect(book.added.map((each) => each.schedule)).toEqual([{ at: [540], dates: [5] }, { at: [540], days: [5] }, { at: [540] }]);
    // a time they did say is theirs
    expect(await run.run('sylo remind add --text "Gym" --at 07:30 --days mon --zone UTC')).not.toContain("gave no time of day");
  });

  test("a reminder that fires once still needs its time: only a repeat may leave it out", async () => {
    const book = reminders();
    const run = session({ reminders: book, now: Date.UTC(2026, 10, 2, 11, 0) });
    expect(await run.run('sylo remind add --text "Call mum" --zone UTC')).toContain("--at is missing");
    expect(await run.run('sylo remind add --text "Call mum" --repeat weekly --zone UTC')).toContain("--at is missing");
    expect(book.added).toEqual([]);
  });

  test("the help says what no time of day means, so the model reads it there before it asks", async () => {
    const page = await session({ reminders: reminders() }).run("sylo help remind add");
    expect(page).toContain("A repeat with no time of day");
    expect(page).toContain("never ask for a time");
    expect(page).toContain("[--at <text>...]");
    // hours a person names are --at times, since --every keeps the one window
    expect(page).toContain("Hours they named: give --at times instead.");
  });

  describe("every N hours", () => {
    // "Remind me every 2 hours to drink water" ran 8 am to 10 pm on the web and midnight to 10 pm on an Android phone (owner-asks-9): the window was the
    // model's to choose each time. It is now the command's: --every lays the times out, from 8 am to 10 pm; hours the person named are --at times.
    const run = async (flags: string) => {
      const book = reminders();
      const out = await session({ reminders: book, now: Date.UTC(2026, 10, 3, 14, 0) }).run(`sylo remind add --text "Drink water" ${flags} --zone UTC`);
      return { out, draft: book.added[0] };
    };

    test("is 8 am to 10 pm when no hours were named, the same on every device", async () => {
      const { out, draft } = await run("--every 2h");
      expect(draft?.schedule).toEqual({ at: [480, 600, 720, 840, 960, 1080, 1200, 1320] });
      expect(out).toContain("every 2 hours from 8:00 AM to 10:00 PM");
      expect(out).toContain("It runs 8 am to 10 pm (waking hours): say so.");
      // the first is the next one ahead (2 pm now, so 4 pm)
      expect(draft?.at).toBe(Date.UTC(2026, 10, 3, 16, 0));
      // the same words, any wording of the gap
      for (const gap of ["2", "2 hours", "120m", "2h"]) {
        expect((await run(`--every "${gap}"`)).draft?.schedule).toEqual({ at: [480, 600, 720, 840, 960, 1080, 1200, 1320] });
      }
    });

    test("runs only on the days given", async () => {
      const { draft } = await run("--every 3h --days weekdays");
      expect(draft?.schedule).toEqual({ at: [480, 660, 840, 1020, 1200], days: [1, 2, 3, 4, 5] });
    });

    test("refuses what cannot be laid out, writing nothing", async () => {
      for (const flags of ["--every 2h --at 09:00", "--every 2h --repeat daily", "--every 5m", "--every 13h", "--every soon", "--every 17m"]) {
        const { out, draft } = await run(flags);
        expect(out, flags).toContain("invalid_flag_value");
        expect(draft, flags).toBeUndefined();
      }
    });
  });
});

describe("lab: code already set this turn's reminder", () => {
  test("P2-d: the model's own add is refused not_asked and the book is not written", async () => {
    const book = reminders();
    const run = session({ reminders: book });
    Object.assign(run.ctx, { codeWrote: (kind: string) => kind === "remind" });
    const text = await run.run('sylo remind add --text "Call mom" --at 2026-10-07T11:00 --zone UTC');
    expect(text).toContain("already set");
    expect(book.added).toEqual([]);
    // a kind code did not write is added as before
    Object.assign(run.ctx, { codeWrote: (kind: string) => kind === "todo" });
    expect(await run.run('sylo remind add --text "Call mom" --at 2026-10-07T11:00 --zone UTC')).toContain("Call mom");
    expect(book.added).toHaveLength(1);
  });
});

describe("sylo remind change", () => {
  const once: ReminderLine = { id: "m-abcdefg234", at: Date.UTC(2026, 9, 7, 7, 0), zone: "Europe/Lisbon", text: "call the dentist" };
  const water: ReminderLine = {
    id: "m-hijklmn567",
    at: Date.UTC(2026, 9, 7, 8, 0),
    zone: "UTC",
    schedule: { at: [480, 720], days: [1, 2, 3, 4, 5] },
    text: "Drink water",
  };
  type Ended = Awaited<ReturnType<NonNullable<ReminderBook["change"]>>>;

  /** A book that holds `once` and `water` and answers each change as `ended`, else done. */
  function changing(ended?: Ended, lines: readonly ReminderLine[] = [once, water]) {
    const changed: { id: string; draft: ReminderDraft }[] = [];
    const book: ReminderBook = {
      ...reminders("set", lines),
      change: async (id, draft) => {
        changed.push({ id, draft });
        return ended ?? { ok: true, at: draft.at };
      },
    };
    return { changed, run: (line: string) => session({ reminders: book }).run(line) };
  }

  test("a time of day alone keeps the reminder's day, words and zone", async () => {
    const { changed, run } = changing();
    const out = await run(`sylo remind change --id ${once.id} --at 9:15`);
    expect(changed).toEqual([{ id: once.id, draft: { text: "call the dentist", at: Date.UTC(2026, 9, 7, 8, 15), zone: "Europe/Lisbon" } }]);
    expect(out).toContain('Reminder changed. It is now Wednesday 7 October 2026 at 9:15 am (Europe/Lisbon): "call the dentist".');
    expect(out).toContain(`id ${once.id}`);
  });

  describe("a reminder made from a contact's card", () => {
    const Card = "AAAAAAAAAAAAAAAAAAAAAA";
    const card: ReminderLine = { id: "m-opqrstu234", at: Date.UTC(2026, 9, 7, 7, 0), zone: "UTC", text: "A contact's request", request: Card };

    test("keeps the card's id through a change of its time", async () => {
      const { changed, run } = changing(undefined, [card]);
      const out = await run(`sylo remind change --id ${card.id} --at 9:15`);
      expect(changed.map((each) => each.draft)).toEqual([{ text: card.text, at: Date.UTC(2026, 9, 7, 9, 15), zone: "UTC", request: Card }]);
      expect(out).not.toContain(Card);
    });

    test("takes the person's new words and lets the card go, with a new time or without one", async () => {
      const { changed, run } = changing(undefined, [card]);
      await run(`sylo remind change --id ${card.id} --text "Call back"`);
      await run(`sylo remind change --id ${card.id} --text "Call back" --at 9:15`);
      expect(changed.map((each) => each.draft)).toEqual([
        { text: "Call back", at: card.at, zone: "UTC" },
        { text: "Call back", at: Date.UTC(2026, 9, 7, 9, 15), zone: "UTC" },
      ]);
    });

    test("is listed as the fixed words from a contact's card, coming or fired, and never with the card's id", async () => {
      const { request: _request, ...own } = { ...card, id: "m-vwxyzab234" };
      const book: ReminderBook = {
        ...reminders("set", [card, own]),
        fired: async () => [{ id: "m-cdefghi234", at: Date.UTC(2026, 9, 6, 8, 0), zone: "UTC", text: card.text, request: Card }],
      };
      const out = await session({ reminders: book }).run("sylo remind list");
      expect(out).toContain("m-opqrstu234: Wednesday 7 October 2026 at 7 am (UTC): \"A contact's request\", from a contact's card\n");
      expect(out).toContain('m-vwxyzab234: Wednesday 7 October 2026 at 7 am (UTC): "A contact\'s request"\n');
      expect(out).toMatch(/m-cdefghi234: fired .*: "A contact's request", from a contact's card/);
      expect(out).not.toContain(Card);
    });
  });

  test("one moved against something they said is moved, and the answer holds that line", async () => {
    const { run } = changing({ ok: true, at: Date.UTC(2026, 9, 7, 6, 0), against: "Never before 9am." });
    const out = await run(`sylo remind change --id ${once.id} --at 07:00`);
    expect(out).toContain("Reminder changed");
    expect(out).toContain('It goes against something said earlier: "Never before 9am.".');
  });

  test("a day alone keeps its time of day, a date and time sets both, and a bare hour is read inside waking hours on its day", async () => {
    const { changed, run } = changing();
    await run(`sylo remind change --id ${once.id} --at 2026-10-08`);
    await run(`sylo remind change --id ${once.id} --at 2026-10-09T18:30`);
    await run(`sylo remind change --id ${once.id} --at 7`);
    expect(changed.map((each) => each.draft.at)).toEqual([Date.UTC(2026, 9, 8, 7, 0), Date.UTC(2026, 9, 9, 17, 30), Date.UTC(2026, 9, 7, 18, 0)]);
  });

  test("new words alone keep when it fires, a repeat too", async () => {
    const { changed, run } = changing();
    await run(`sylo remind change --id ${once.id} --text "  ask about the night guard "`);
    await run(`sylo remind change --id ${water.id} --text "Drink tea"`);
    expect(changed.map((each) => each.draft)).toEqual([
      { text: "ask about the night guard", at: once.at, zone: "Europe/Lisbon" },
      { text: "Drink tea", at: water.at, zone: "UTC", schedule: water.schedule },
    ]);
  });

  test("a repeating one keeps its days when its times move and its times when its days move", async () => {
    const { changed, run } = changing();
    const out = await run(`sylo remind change --id ${water.id} --at 09:30`);
    await run(`sylo remind change --id ${water.id} --days sat --days sun`);
    expect(changed.map((each) => each.draft.schedule)).toEqual([
      { at: [570], days: [1, 2, 3, 4, 5] },
      { at: [480, 720], days: [6, 7] },
    ]);
    expect(out).toContain("every weekday");
  });

  test("one that fires once becomes a repeat only when days, dates or --repeat say so, at its own time of day unless one is given", async () => {
    const { changed, run } = changing();
    await run(`sylo remind change --id ${once.id} --days daily`);
    await run(`sylo remind change --id ${once.id} --dates 1 --at 10:00`);
    expect(changed.map((each) => each.draft.schedule)).toEqual([{ at: [480] }, { at: [600], dates: [1] }]);
  });

  // Review H1: "9:15 PM" and "9am" are times of day too, so a reminder weeks ahead keeps its day and never jumps to the next such time from now.
  test.each([
    ["9:15PM", 21, 15],
    ["9am", 9, 0],
    ['"9 pm"', 21, 0],
    ["21:15", 21, 15],
    ["9:15", 9, 15],
  ])("a time of day said as %s keeps its day", async (said, hour, minute) => {
    const far: ReminderLine = { id: "m-farfarf234", at: Date.UTC(2026, 11, 10, 8, 0), zone: "UTC", text: "far" };
    const { changed, run } = changing(undefined, [far]);
    await run(`sylo remind change --id ${far.id} --at ${said}`);
    expect(changed.map((each) => each.draft.at)).toEqual([Date.UTC(2026, 11, 10, hour, minute)]);
  });

  test("a date with a short clock is read, and a time that is none is refused in the words of a change", async () => {
    const { changed, run } = changing();
    await run(`sylo remind change --id ${once.id} --at 2026-10-09T9:15`);
    expect(changed.map((each) => each.draft.at)).toEqual([Date.UTC(2026, 9, 9, 8, 15)]);
    expect(await run(`sylo remind change --id ${once.id} --at later`)).toContain("YYYY-MM-DD for another day at its time");
  });

  test("a zone given with a day alone keeps the time as it read on its own clock", async () => {
    const { changed, run } = changing();
    await run(`sylo remind change --id ${once.id} --at 2026-12-03 --zone America/New_York`);
    expect(changed.map((each) => each.draft)).toEqual([{ text: once.text, at: Date.UTC(2026, 11, 3, 13, 0), zone: "America/New_York" }]);
  });

  // Review M4: what starts later starts later still.
  test("a repeat that starts later, and one that fires once made to repeat, do not start before their day", async () => {
    const later: ReminderLine = { id: "m-laterla234", at: Date.UTC(2026, 9, 20, 9, 0), zone: "UTC", schedule: { at: [540] }, text: "Vitamins" };
    const single: ReminderLine = { id: "m-singleo234", at: Date.UTC(2026, 9, 21, 9, 0), zone: "UTC", text: "Stretch" };
    const { changed, run } = changing(undefined, [later, single]);
    await run(`sylo remind change --id ${later.id} --at 09:15`);
    await run(`sylo remind change --id ${later.id} --days weekdays`);
    await run(`sylo remind change --id ${later.id} --every 2h`);
    await run(`sylo remind change --id ${single.id} --repeat daily`);
    await run(`sylo remind change --id ${single.id} --repeat weekly --at 10:00`);
    await run(`sylo remind change --id ${single.id} --repeat weekdays`);
    expect(changed.map((each) => [new Date(each.draft.at).toISOString().slice(0, 16), each.draft.schedule])).toEqual([
      ["2026-10-20T09:15", { at: [555] }],
      ["2026-10-20T09:00", { at: [540], days: [1, 2, 3, 4, 5] }],
      ["2026-10-20T08:00", { at: [480, 600, 720, 840, 960, 1080, 1200, 1320] }],
      ["2026-10-21T09:00", { at: [540] }],
      ["2026-10-21T10:00", { at: [600], days: [3] }],
      ["2026-10-21T09:00", { at: [540], days: [1, 2, 3, 4, 5] }],
    ]);
  });

  test("a running repeat that is changed starts from now, not from its next time", async () => {
    const { changed, run } = changing();
    // NOW is 6 October 2026, noon UTC; it next fires on the 7th at 8, and evenings start this evening.
    await run(`sylo remind change --id ${water.id} --at 20:00`);
    expect(changed[0]?.draft.at).toBe(Date.UTC(2026, 9, 6, 20, 0));
  });

  // Review M5: the days left out are kept, whatever says the times.
  test("--every keeps its days, and days of the month refuse it rather than be lost", async () => {
    const rent: ReminderLine = { id: "m-rentren234", at: Date.UTC(2026, 10, 1, 9, 0), zone: "UTC", schedule: { at: [540], dates: [1] }, text: "Pay rent" };
    const { changed, run } = changing(undefined, [water, rent]);
    const out = await run(`sylo remind change --id ${water.id} --every 4h`);
    expect(changed.map((each) => each.draft.schedule)).toEqual([{ at: [480, 720, 960, 1200], days: [1, 2, 3, 4, 5] }]);
    expect(out).toContain("8 am to 10 pm (waking hours): say so.");
    expect(await run(`sylo remind change --id ${rent.id} --every 4h`)).toContain("invalid_flag_value");
    expect(changed).toHaveLength(1);
    await run(`sylo remind change --id ${rent.id} --at 10:00`);
    expect(changed[1]?.draft.schedule).toEqual({ at: [600], dates: [1] });
  });

  // Review L3.
  test("--repeat weekly keeps every one of its times, on its weekday", async () => {
    const { changed, run } = changing();
    await run(`sylo remind change --id ${water.id} --repeat weekly`);
    expect(changed.map((each) => each.draft.schedule)).toEqual([{ at: [480, 720], days: [3] }]);
  });

  test("--repeat or --days with a date alone starts on that date at its time of day", async () => {
    const { changed, run } = changing();
    await run(`sylo remind change --id ${once.id} --repeat weekly --at 2026-10-15`);
    await run(`sylo remind change --id ${once.id} --days daily --at 2026-10-16T07:30`);
    expect(changed.map((each) => [each.draft.at, each.draft.schedule])).toEqual([
      [Date.UTC(2026, 9, 15, 7, 0), { at: [480], days: [4] }],
      [Date.UTC(2026, 9, 16, 6, 30), { at: [450] }],
    ]);
  });

  // Second review, R1: a day alone says where it starts, and its times stay, every one.
  test.each([
    ["--days mon", "2026-10-12T08:00", { at: [480, 720], days: [1] }],
    ["--repeat daily", "2026-10-12T08:00", { at: [480, 720] }],
    ["--repeat weekly", "2026-10-12T08:00", { at: [480, 720], days: [1] }],
    ["--dates 15", "2026-10-15T08:00", { at: [480, 720], dates: [15] }],
  ])("a day alone with %s keeps all the times of a repeat", async (flags, first, schedule) => {
    const { changed, run } = changing();
    await run(`sylo remind change --id ${water.id} ${flags} --at 2026-10-12`);
    expect(changed.map((each) => [new Date(each.draft.at).toISOString().slice(0, 16), each.draft.schedule])).toEqual([[first, schedule]]);
  });

  test("a day alone that is today starts with its next time today, and one that is past is refused", async () => {
    const tea: ReminderLine = { ...water, schedule: { at: [480, 1200] } };
    const { changed, run } = changing(undefined, [tea]);
    await run(`sylo remind change --id ${tea.id} --repeat daily --at 2026-10-06`);
    expect(changed[0]?.draft.at).toBe(Date.UTC(2026, 9, 6, 20, 0));
    expect(await run(`sylo remind change --id ${tea.id} --repeat daily --at 2026-10-01`)).toContain("already passed");
    expect(changed).toHaveLength(1);
  });

  // Second review, R2.
  test("a repeat that starts later keeps its first time of that day when its times stay, on its own zone's day", async () => {
    const late: ReminderLine = { id: "m-laterla234", at: Date.UTC(2026, 9, 20, 11, 0), zone: "Asia/Seoul", schedule: { at: [480, 1200] }, text: "Vitamins" };
    const { changed, run } = changing(undefined, [late]);
    await run(`sylo remind change --id ${late.id} --days daily`);
    await run(`sylo remind change --id ${late.id} --at 06:00`);
    await run(`sylo remind change --id ${late.id} --every 6h --days sat`);
    expect(changed.map((each) => [new Date(each.draft.at).toISOString().slice(0, 16), each.draft.zone, each.draft.schedule?.days])).toEqual([
      ["2026-10-20T11:00", "Asia/Seoul", undefined],
      ["2026-10-19T21:00", "Asia/Seoul", undefined],
      ["2026-10-23T23:00", "Asia/Seoul", [6]],
    ]);
  });

  test("a bare hour on a repeat is read inside waking hours, and the answer says so", async () => {
    const { changed, run } = changing();
    const out = await run(`sylo remind change --id ${water.id} --at 9`);
    expect(changed[0]?.draft.schedule).toEqual({ at: [540], days: [1, 2, 3, 4, 5] });
    expect(out).toContain("No am or pm was given");
  });

  test("two flags that say two things are refused", async () => {
    const { changed, run } = changing();
    for (const flags of ["--repeat daily --days mon", "--days mon --dates 1", "--every 2h --at 09:00", "--at 09:00 --at 10:00"]) {
      expect(await run(`sylo remind change --id ${once.id} ${flags}`), flags).toContain("invalid_flag_value");
    }
    expect(changed).toEqual([]);
  });

  test("the answer says the time the desk kept, and a list line with a repeat word alone keeps it", async () => {
    const legacy: ReminderLine = { id: "m-legacyl234", at: Date.UTC(2026, 9, 7, 8, 0), zone: "UTC", repeat: "weekdays", text: "Old" };
    const { changed, run } = changing({ ok: true, at: Date.UTC(2026, 9, 12, 8, 0) }, [legacy]);
    const out = await run(`sylo remind change --id ${legacy.id} --text New`);
    expect(changed[0]?.draft).toEqual({ text: "New", at: legacy.at, zone: "UTC", repeat: "weekdays" });
    expect(out).toContain("Monday 12 October 2026 at 8 am (UTC), every weekday");
    await run(`sylo remind change --id ${legacy.id} --at 09:00`);
    expect(changed[1]?.draft.schedule).toEqual({ at: [540], days: [1, 2, 3, 4, 5] });
  });

  test("reminders that cannot be read change nothing, in words that say so", async () => {
    const book: ReminderBook = { ...reminders(), list: async () => "unavailable", change: async () => ({ ok: true, at: 0 }) };
    expect(await session({ reminders: book }).run(`sylo remind change --id ${once.id} --at 9:15`)).toContain("can't be changed just now");
  });

  // Review L4: the id and what to say are never cut off.
  test("the longest answer is whole", async () => {
    const long: ReminderLine = {
      ...water,
      text: '"'.repeat(120),
      schedule: { at: [480, 501, 561], days: [1, 2, 3, 5, 6] },
      zone: "America/Argentina/Buenos_Aires",
    };
    const { run } = changing(undefined, [long]);
    const out = await run(`sylo remind change --id ${long.id} --at 8 --at 9 --at 10`);
    expect(out).toContain("say it as written here.");
    expect(out).toContain(`id ${long.id}.`);
  });

  test("a date for a repeating one is refused: one of its times cannot be moved alone", async () => {
    const { changed, run } = changing();
    expect(await run(`sylo remind change --id ${water.id} --at 2026-10-08T09:00`)).toContain("invalid_flag_value");
    expect(await run(`sylo remind change --id ${water.id} --at 2026-10-08`)).toContain("invalid_flag_value");
    expect(changed).toEqual([]);
  });

  test("nothing to change, an id that is no reminder's and one it does not hold, and a time that has passed change nothing", async () => {
    const { changed, run } = changing();
    expect(await run(`sylo remind change --id ${once.id}`)).toContain("invalid_flag_value");
    expect(await run(`sylo remind change --id ${once.id} --zone UTC`)).toContain("invalid_flag_value");
    expect(await run("sylo remind change --id nope --at 9:15")).toContain("invalid_flag_value");
    expect(await run("sylo remind change --id m-zzzzzzz234 --at 9:15")).toContain("not_found");
    expect(await run(`sylo remind change --id ${once.id} --at 2026-10-01T09:00`)).toContain("already passed");
    expect(await run(`sylo remind change --id ${once.id} --text "two\nlines"`)).toContain("invalid_flag_value");
    expect(changed).toEqual([]);
  });

  test("says why nothing was changed, in words it can pass on and never the person's words", async () => {
    for (const [ended, code] of [
      [{ ok: false, reason: "unknown" }, "not_found"],
      [{ ok: false, reason: "present" }, "invalid_flag_value"],
      [{ ok: false, reason: "not_allowed" }, "not_allowed"],
      [{ ok: false, reason: "not_asked" }, "not_asked"],
      [{ ok: false, reason: "unchecked" }, "unavailable"],
      [{ ok: false, reason: "unavailable" }, "unavailable"],
    ] as const) {
      const out = await changing(ended).run(`sylo remind change --id ${once.id} --text "secret plan"`);
      expect(out, ended.reason).toContain(`error ${code}`);
      expect(out).not.toContain("secret plan");
      expect(out).not.toMatch(/\b(agent|assistant|bot|worker)s?\b/iu);
    }
  });

  test("a change that leaves it as it was says so", async () => {
    expect(await changing({ ok: true, at: once.at, already: true }).run(`sylo remind change --id ${once.id} --at 08:00`)).toContain(
      "Already so, so nothing changed",
    );
  });

  test("is not open where the host changes none", async () => {
    expect(await session({ reminders: reminders("set", [once]) }).run(`sylo remind change --id ${once.id} --at 9:15`)).toContain("can't be changed here");
  });

  test("lab: a cancel and an add that are refused point at it, so a move is never a dead end", async () => {
    for (const line of ["sylo remind cancel --id m-abcdefg234", 'sylo remind add --text "x" --at 2026-10-07T15:00 --zone UTC']) {
      const lab = session({ reminders: reminders("not_asked", [], "not_allowed") });
      expect(await lab.run(line)).toContain("sylo remind change");
    }
  });
});

// A yearly reminder (Mom's birthday) failed four times in a row: every shape the model tried was refused, and no refusal said how a date each year is set.
describe("sylo remind add: a date each year", () => {
  const Yearly = /Nothing repeats by the year: set a birthday or another yearly date for its next date, once/u;

  test("each yearly shape it is refused for says how: its next date, once, with no --repeat", async () => {
    for (const line of [
      'sylo remind add --text "Mom\'s birthday" --at 2027-06-03T09:00 --repeat yearly',
      'sylo remind add --text "Mom\'s birthday" --dates 3 --at 09:00 --repeat annually',
      'sylo remind add --text "Mom\'s birthday" --every 1y',
      'sylo remind add --text "Mom\'s birthday" --at 06-03',
    ]) {
      const book = reminders();
      const out = await session({ reminders: book, zone: "America/Toronto" }).run(line);
      expect(out, line).toMatch(/^error invalid_flag_value: /u);
      expect(out, line).toMatch(Yearly);
      expect(book.added, line).toEqual([]);
    }
  });

  test("the call the hint names succeeds, and the manual's --repeat says it too", async () => {
    const book = reminders();
    const run = session({ reminders: book, zone: "America/Toronto" });
    expect(await run.run('sylo remind add --text "Mom\'s birthday" --at 2027-06-03T09:00')).toContain("Reminder set for Thursday 3 June 2027 at 9 am");
    expect(book.added).toEqual([{ text: "Mom's birthday", at: Date.UTC(2027, 5, 3, 13, 0), zone: "America/Toronto" }]);
    expect(await run.run("sylo help remind add")).toContain("Never yearly: set a birthday once.");
    // the repeats it keeps still run
    expect(await run.run("sylo remind add --text 'Take vitamins' --at 2026-10-07T08:30 --repeat weekdays")).toContain("every weekday");
  });
});
