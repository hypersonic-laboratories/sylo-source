// The reminders as Tasks rows (./reminders.ts, ./reminder-join.ts): when each fires in its zone, repeats, a reminder without words, the order
// in To Do, and a cancel taking effect at once.
import { type ListedReminder, remindersFrameSchema } from "@sylo/protocol/client/reminders";
import { describe, expect, test } from "vitest";

import { derive, stateWords } from "./derive";
import { moreItems } from "./more-items";
import { cancelAct, withReminders } from "./reminder-join";
import { REMINDER_SETS, sampleReminders } from "./reminder-mock";
import { placeOf, reminderThing, reminderThings, reminderWhen, soonest, wallIn } from "./reminders";
import type { ThingsSource } from "./shape";
import { taskSections } from "./tasks";
import type { Thing } from "./types";

const ID = (n: number) => `m-${"abcdefghij".slice(0, 9)}${"234567"[n]}`;
const UTC = "UTC";
// Tue 2026-10-27 12:00 UTC: a Tuesday, in no zone's daylight saving change (Europe ends Oct 25, the US Nov 1)
const NOW = Date.UTC(2026, 9, 27, 12, 0);
const hours = (h: number) => h * 3_600_000;
const reminder = (n: number, at: number, more: Partial<ListedReminder> = {}): ListedReminder => ({ id: ID(n), at, zone: UTC, text: `r${n}`, ...more });

describe("when a reminder fires", () => {
  test("today, tomorrow and a weekday read as words, with minutes", () => {
    expect(reminderWhen(reminder(0, NOW + hours(6)), NOW, UTC)).toBe("Today 6:00 PM");
    expect(reminderWhen(reminder(0, NOW + hours(21)), NOW, UTC)).toBe("Tomorrow 9:00 AM");
    expect(reminderWhen(reminder(0, NOW + hours(24 * 3 + 20.5)), NOW, UTC)).toBe("Sat 8:30 AM");
  });

  test("a schedule the three repeat words do not say reads as its own pattern: several times a day, some weekdays, days of the month", () => {
    const at = NOW + hours(6);
    expect(reminderWhen(reminder(0, at, { schedule: { at: [480, 600, 720, 840, 960, 1080, 1200] } }), NOW, UTC)).toBe(
      "Every day, every 2 hours, 8:00 AM to 8:00 PM",
    );
    expect(reminderWhen(reminder(0, at, { schedule: { at: [540], days: [1, 4] } }), NOW, UTC)).toBe("Monday and Thursday at 9:00 AM");
    expect(reminderWhen(reminder(0, at, { schedule: { at: [540], dates: [1, -1] } }), NOW, UTC)).toBe("Monthly on the 1st and the last day at 9:00 AM");
    // One the word says whole keeps its short reading, schedule or not.
    expect(reminderWhen(reminder(0, at, { repeat: "weekdays", schedule: { at: [1080], days: [1, 2, 3, 4, 5] } }), NOW, UTC)).toBe(
      reminderWhen(reminder(0, at, { repeat: "weekdays" }), NOW, UTC),
    );
  });

  test("a week or more out reads the date, month first, and the year only when it is not this one", () => {
    expect(reminderWhen(reminder(0, Date.UTC(2026, 10, 3, 9)), NOW, UTC)).toBe("Tue Nov 3 9:00 AM");
    expect(reminderWhen(reminder(0, Date.UTC(2027, 0, 5, 14, 15)), NOW, UTC)).toBe("Tue Jan 5, 2027 2:15 PM");
  });

  test("noon and midnight read 12, not 0", () => {
    expect(reminderWhen(reminder(0, Date.UTC(2026, 9, 27, 12, 5)), NOW, UTC)).toBe("Today 12:05 PM");
    expect(reminderWhen(reminder(0, Date.UTC(2026, 9, 28, 0, 0)), NOW, UTC)).toBe("Tomorrow 12:00 AM");
  });

  test("a repeat says how often instead of the day; a weekly one names the weekday of its next time", () => {
    const at = Date.UTC(2026, 9, 28, 9);
    expect(reminderWhen(reminder(0, at, { repeat: "daily" }), NOW, UTC)).toBe("Every day 9:00 AM");
    expect(reminderWhen(reminder(0, at, { repeat: "weekdays" }), NOW, UTC)).toBe("Weekdays 9:00 AM");
    expect(reminderWhen(reminder(0, Date.UTC(2026, 10, 2, 9), { repeat: "weekly" }), NOW, UTC)).toBe("Every Monday 9:00 AM");
  });

  test("the clock and the day are the reminder's zone's, not the device's", () => {
    // 23:30 on Tue in UTC is 08:30 Wed in Tokyo (UTC+9, no daylight saving) and 19:30 Tue in New York (UTC-4 until Nov 1)
    const at = Date.UTC(2026, 9, 27, 23, 30);
    expect(wallIn(at, "Asia/Tokyo")).toMatchObject({ day: 28, hour: 8, minute: 30, weekday: 3 });
    expect(wallIn(at, "America/New_York")).toMatchObject({ day: 27, hour: 19, minute: 30, weekday: 2 });
    // 12:00 UTC is 21:00 Tue in Tokyo: the reminder at 08:30 Wed is tomorrow there
    expect(reminderWhen(reminder(0, at, { zone: "Asia/Tokyo" }), NOW, "Asia/Tokyo")).toBe("Tomorrow 8:30 AM");
    expect(reminderWhen(reminder(0, at, { zone: "America/New_York" }), NOW, "America/New_York")).toBe("Today 7:30 PM");
  });

  test("a zone that is not this device's names its place; this device's own does not", () => {
    const at = NOW + hours(1);
    expect(reminderWhen(reminder(0, at, { zone: "Asia/Tokyo" }), NOW, "America/New_York")).toBe("Today 10:00 PM · Tokyo");
    expect(reminderWhen(reminder(0, at, { zone: "Asia/Tokyo" }), NOW, "Asia/Tokyo")).toBe("Today 10:00 PM");
    expect(reminderWhen(reminder(0, at, { zone: "Asia/Tokyo" }), NOW, undefined)).toBe("Today 10:00 PM");
    expect(placeOf("America/Argentina/Buenos_Aires")).toBe("Buenos Aires");
    expect(placeOf("UTC")).toBe("UTC");
  });

  test("a zone this engine does not know falls back to the device's clock instead of failing", () => {
    expect(() => reminderWhen(reminder(0, NOW, { zone: "Mars/Olympus_Mons" }), NOW, UTC)).not.toThrow();
  });

  test("a reminder fixed to a clock time keeps it across a change of the offset", () => {
    // 09:00 in New York on Sat Oct 31 (UTC-4) and on Sun Nov 1 (UTC-5, the clocks went back that night) are 13:00 and 14:00 UTC
    expect(wallIn(Date.UTC(2026, 9, 31, 13), "America/New_York").hour).toBe(9);
    expect(wallIn(Date.UTC(2026, 10, 1, 14), "America/New_York").hour).toBe(9);
  });
});

describe("a reminder as a row", () => {
  test("its title is the person's words; its line is when it fires; it is a task still to come with the bell", () => {
    const thing = reminderThing(reminder(1, NOW + hours(6), { text: "Call mom" }), NOW, UTC);
    expect(thing).toMatchObject({ id: ID(1), title: "Call mom", line: "Today 6:00 PM", state: "watching", emoji: "🔔", nextAt: NOW + hours(6) });
    expect(thing.todo).toBeUndefined();
    expect(thing.reminder).toEqual({ at: NOW + hours(6), zone: UTC });
  });

  test("with no words (the server holds no keys) the title is the fixed word, never an empty row", () => {
    const { text: _text, ...wordless } = reminder(1, NOW + hours(6));
    expect(reminderThing(wordless, NOW, UTC)).toMatchObject({ title: "Reminder", line: "Today 6:00 PM" });
  });

  test("a repeat is kept on the row", () => {
    expect(reminderThing(reminder(1, NOW + hours(21), { repeat: "daily" }), NOW, UTC).reminder?.repeat).toBe("daily");
  });

  test("they are soonest first, a tie by id, and the ones cancelled here are gone", () => {
    const list = [reminder(2, NOW + hours(30)), reminder(1, NOW + hours(2)), reminder(3, NOW + hours(2))];
    expect(soonest(list).map((each) => each.id)).toEqual([ID(1), ID(3), ID(2)]);
    expect(reminderThings(list, new Set([ID(1)]), NOW, UTC).map((each) => each.id)).toEqual([ID(3), ID(2)]);
  });
});

const todo = (id: string): Thing => ({ id, title: id, state: "watching", todo: { addedAt: 1, description: "", cta: null } });

describe("reminders among the to-dos", () => {
  test("they lead To Do, soonest first, and the person's own order of the to-dos is untouched", () => {
    const reminders = reminderThings([reminder(2, NOW + hours(30)), reminder(1, NOW + hours(2))], new Set(), NOW, UTC);
    const [section] = taskSections([todo("t-b"), ...reminders, todo("t-a")], { order: ["t:t-a", "t:t-b"] });
    expect(section.things.map((each) => each.id)).toEqual([ID(1), ID(2), "t-a", "t-b"]);
    const [moved] = taskSections([todo("t-b"), ...reminders, todo("t-a")], { order: ["t:t-b", "t:t-a"] });
    expect(moved.things.map((each) => each.id)).toEqual([ID(1), ID(2), "t-b", "t-a"]);
  });

  test("with no to-do order they still lead", () => {
    const reminders = reminderThings([reminder(1, NOW + hours(2))], new Set(), NOW, UTC);
    const [section] = taskSections([todo("t-a"), ...reminders]);
    expect(section.things.map((each) => each.id)).toEqual([ID(1), "t-a"]);
  });

  test("one fired or cancelled leaves no reminder, and a list of only reminders is not an empty To Do", () => {
    const [section] = taskSections(reminderThings([reminder(1, NOW + hours(2))], new Set(), NOW, UTC));
    expect(section.things).toHaveLength(1);
    expect(taskSections([])[0].things).toEqual([]);
  });
});

const baseSource = (): ThingsSource => ({
  things: [todo("t-a")],
  loading: false,
  unavailable: null,
  words: { on: "On it", doneNote: null, emptyTitle: "", emptyLede: "", activityNote: null, footnote: () => null, pageNote: null },
  answer: () => null,
  openChat: () => null,
  acts: () => [],
  said: () => null,
  undo: null,
});

describe("a reminder in the source", () => {
  test("a build with no reminders is returned as it came", () => {
    const base = baseSource();
    expect(withReminders(base, null, new Set(), NOW, UTC, { cancel: () => {}, canCancel: true })).toBe(base);
    expect(withReminders(base, [], new Set(), NOW, UTC, { cancel: () => {}, canCancel: true })).toBe(base);
  });

  test("the reminders are added after the to-dos, and their one act is Cancel reminder, which asks nothing first", () => {
    const cancelled: string[] = [];
    const source = withReminders(baseSource(), [reminder(1, NOW + hours(2))], new Set(), NOW, UTC, { cancel: (id) => cancelled.push(id), canCancel: true });
    expect(source.things.map((each) => each.id)).toEqual(["t-a", ID(1)]);
    const row = source.things[1];
    const [act, ...rest] = source.acts(row);
    expect(rest).toEqual([]);
    expect(act).toMatchObject({ id: "cancel", label: "Cancel reminder", final: true, quiet: true });
    act.run();
    expect(cancelled).toEqual([ID(1)]);
    expect(source.openChat(row)).toBeNull();
    expect(source.answer(row)).toBeNull();
    expect(source.said(row)).toBeNull();
    expect(source.acts(source.things[0])).toEqual([]);
  });

  test("a cancel made here removes the row at once", () => {
    const list = [reminder(1, NOW + hours(2)), reminder(2, NOW + hours(5))];
    const source = withReminders(baseSource(), list, new Set([ID(1)]), NOW, UTC, { cancel: () => {}, canCancel: true });
    expect(source.things.map((each) => each.id)).toEqual(["t-a", ID(2)]);
    expect(withReminders(baseSource(), list, new Set([ID(1), ID(2)]), NOW, UTC, { cancel: () => {}, canCancel: true }).things.map((each) => each.id)).toEqual([
      "t-a",
    ]);
  });

  test("with no connection that takes a cancel, the row stays and offers none", () => {
    const source = withReminders(baseSource(), [reminder(1, NOW + hours(2))], new Set(), NOW, UTC, { cancel: () => {}, canCancel: false });
    expect(source.acts(source.things[1])).toEqual([]);
    expect(cancelAct(source.things[1], { cancel: () => {}, canCancel: false }).label).toBe("Cancel reminder");
  });
});

describe("a reminder made from a contact's request", () => {
  test("is the fixed words with the card's id, and one of the person's own has none", () => {
    const thing = reminderThing(reminder(1, NOW + hours(1), { text: "A contact's request", request: "A".repeat(22) }), NOW, UTC);
    expect(thing).toMatchObject({ title: "A contact’s request", request: "A".repeat(22) });
    expect(reminderThing(reminder(1, NOW + hours(1)), NOW, UTC)).not.toHaveProperty("request");
  });
});

describe("a reminder's row and menu", () => {
  const row = () => reminderThing(reminder(1, Date.UTC(2026, 9, 27, 15, 30), { text: "Call mom" }), NOW, UTC);

  test("its state is the fixed word, it has no small print of its own, and its dial's hand points at the hour it fires", () => {
    expect(stateWords(row(), NOW)).toBe("Reminder");
    const derived = derive(row(), NOW);
    expect(derived.meta).toBe("");
    expect(derived.metaSpoken).toBe("");
    // 15:30 is half past three on a twelve-hour dial: 3.5 / 12 of the way round
    expect(derived.dial).toBeCloseTo(3.5 / 12, 5);
  });

  test('its "..." offers Cancel reminder alone, which runs it and closes the menu', () => {
    const calls: string[] = [];
    const thing = row();
    const items = moreItems({
      thing,
      open: () => calls.push("open"),
      acts: [cancelAct(thing, { cancel: (id) => calls.push(`cancel ${id}`), canCancel: true })],
      rename: () => calls.push("rename"),
      close: () => calls.push("close"),
    });
    expect(items.map((item) => [item.key, item.label])).toEqual([["cancel", "Cancel reminder"]]);
    items[0]?.run();
    expect(calls).toEqual([`cancel ${ID(1)}`, "close"]);
  });
});

describe("the sample build's reminders", () => {
  test("every dev state is a list the protocol takes, and a clock time the sample names is the one it reads back", () => {
    for (const set of REMINDER_SETS) {
      const list = sampleReminders(set, NOW);
      expect(remindersFrameSchema.safeParse({ type: "reminders", reminders: list }).success, set).toBe(true);
    }
    const [mom] = sampleReminders("one", NOW);
    expect(mom && reminderWhen(mom, NOW, mom.zone)).toMatch(/^Today \d{1,2}:00 [AP]M$/);
    expect(sampleReminders("several", NOW)).toHaveLength(5);
    expect(sampleReminders("many", NOW)).toHaveLength(12);
  });
});
