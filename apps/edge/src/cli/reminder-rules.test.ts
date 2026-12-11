// What a reminder goes against of what the person has told their Sylo, beside the write (the commands spec, rule 195, lab): the write is made first and never waits on, or is undone by, the check.
import type { ReminderAdded, ReminderBook, ReminderChanged, ReminderDraft, ReminderLine } from "@sylo/cli/context";
import type { Note } from "@sylo/loop/store";
import { describe, expect, test, vi } from "vitest";
import type { ReminderRule, RuledHours } from "../model/reminder-rule-judge.ts";
import type { SpendGuard } from "../model/spend.ts";
import { fireTimes } from "../reminders.ts";
import {
  MAX_RULE_POINTS,
  REMINDER_RULES_LOOKED_FOR,
  type ReadRules,
  type ReminderRuleParts,
  ReminderRules,
  type ReminderRulesHost,
  RULES_READ_MS,
  readRules,
  remindersAgainst,
  ruleOfNote,
  withReminderRules,
} from "./reminder-rules.ts";

const AT = Date.UTC(2026, 11, 2, 8, 0);
const draft: ReminderDraft = { text: "call the dentist", at: AT, zone: "UTC" };
const held: ReminderLine = { id: "m-abcdefg234", ...draft };
const NINE: ReminderRule = { text: "Never before 9am." };
const BEFORE_NINE: RuledHours = { line: 1, kind: "never", days: [1, 2, 3, 4, 5, 6, 7], from: 0, to: 540 };
const READ: ReadRules = { lines: [{ text: "Always book aisle seats." }, NINE], hours: [BEFORE_NINE] };
const bookOf = (
  over: { added?: ReminderAdded; changed?: ReminderChanged; lines?: readonly ReminderLine[] | "unavailable"; order?: string[] } = {},
): ReminderBook => ({
  add: async () => {
    over.order?.push("write");
    return over.added ?? { ok: true, id: held.id, at: AT };
  },
  list: async () => over.lines ?? [held],
  cancel: async () => "cancelled",
  change: async () => over.changed ?? { ok: true, at: AT },
});
const parts = (over: Partial<ReminderRuleParts> = {}): ReminderRuleParts => ({ read: async () => READ, ...over });
const down = async (): Promise<never> => {
  throw new Error("down");
};
const never = (): Promise<never> => new Promise(() => undefined);

describe("a reminder set", () => {
  test("is set first, then says the line it goes against", async () => {
    const order: string[] = [];
    const read = async (): Promise<ReadRules> => {
      order.push("check");
      return READ;
    };
    expect(await withReminderRules(bookOf({ order }), parts({ read })).add(draft)).toEqual({ ok: true, id: held.id, at: AT, against: "Never before 9am." });
    expect(order).toEqual(["write", "check"]);
  });

  test("says nothing where it goes against no line, or no line could be read", async () => {
    const set = { ok: true, id: held.id, at: AT };
    expect(await withReminderRules(bookOf(), parts({ read: async () => ({ ...READ, hours: [] }) })).add(draft)).toEqual(set);
    expect(await withReminderRules(bookOf(), parts({ read: async () => undefined })).add(draft)).toEqual(set);
    expect(await withReminderRules(bookOf(), parts()).add({ ...draft, at: AT + 3_600_000 })).toEqual(set);
  });

  test("one already set, or refused, is not looked at", async () => {
    const read = vi.fn(async () => READ);
    const already = { ok: true, id: held.id, at: AT, already: true } as const;
    expect(await withReminderRules(bookOf({ added: already }), parts({ read })).add(draft)).toEqual(already);
    expect(await withReminderRules(bookOf({ added: { ok: false, reason: "not_asked" } }), parts({ read })).add(draft)).toEqual({
      ok: false,
      reason: "not_asked",
    });
    expect(read).not.toHaveBeenCalled();
  });

  test("stands with no word when the check fails or takes too long", async () => {
    const set = { ok: true, id: held.id, at: AT };
    expect(await withReminderRules(bookOf(), parts({ read: down })).add(draft)).toEqual(set);
    expect(await withReminderRules(bookOf(), parts({ ms: 20, read: never })).add(draft)).toEqual(set);
    expect(await withReminderRules(bookOf(), parts({ ms: 20, told: never })).add(draft)).toEqual(set);
  });

  test("a check that comes too late marks and tells of nothing", async () => {
    const told = vi.fn(async () => undefined);
    const late = Promise.withResolvers<ReadRules>();
    expect(await withReminderRules(bookOf(), parts({ ms: 20, read: () => late.promise, told })).add(draft)).toEqual({ ok: true, id: held.id, at: AT });
    late.resolve(READ);
    await new Promise((done) => setTimeout(done, 20));
    expect(told).not.toHaveBeenCalled();
  });

  test("a host that could not note the line it is about to say says none of it", async () => {
    expect(await withReminderRules(bookOf(), parts({ told: down })).add(draft)).toEqual({ ok: true, id: held.id, at: AT });
  });
});

describe("a reminder changed", () => {
  test("says the line its new time goes against", async () => {
    expect(await withReminderRules(bookOf(), parts()).change?.(held.id, { ...draft, at: AT - 3_600_000 })).toEqual({
      ok: true,
      at: AT,
      against: "Never before 9am.",
    });
  });

  test("new words alone, a change that changed nothing and a refused one are not looked at", async () => {
    const read = vi.fn(async () => READ);
    const book = (changed: ReminderChanged) => withReminderRules(bookOf({ changed }), parts({ read }));
    expect(await book({ ok: true, at: AT }).change?.(held.id, { ...draft, text: "ask about the night guard" })).toEqual({ ok: true, at: AT });
    expect(await book({ ok: true, at: AT, already: true }).change?.(held.id, { ...draft, at: AT + 1 })).toEqual({ ok: true, at: AT, already: true });
    expect(await book({ ok: false, reason: "unknown" }).change?.(held.id, { ...draft, at: AT + 1 })).toEqual({ ok: false, reason: "unknown" });
    expect(read).not.toHaveBeenCalled();
  });

  test("a book that changes none still changes none", () => {
    const { change: _, ...fixed } = bookOf();
    expect(withReminderRules(fixed, parts()).change).toBeUndefined();
  });
});

describe("several reminders at once", () => {
  test("are read for once, each has its own line, and the host hears of a line once", async () => {
    const read = vi.fn(async () => READ);
    const told = vi.fn(async () => undefined);
    expect(await remindersAgainst([draft, { ...draft, at: AT + 3_600_000 }, { ...draft, at: AT - 60_000 }], parts({ read, told }))).toEqual([
      "Never before 9am.",
      undefined,
      "Never before 9am.",
    ]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(told.mock.calls).toEqual([[NINE]]);
  });

  test("a long line is cut, and the cut shows", async () => {
    const long: ReminderRule = { text: `Never ${"x".repeat(400)}`, note: 22 };
    const [line] = await remindersAgainst([draft], parts({ read: async () => ({ lines: [long], hours: [{ ...BEFORE_NINE, line: 0 }] }) }));
    expect(Array.from(line ?? "")).toHaveLength(MAX_RULE_POINTS);
    expect(line?.endsWith("x…")).toBe(true);
  });
});

describe("the lines as they were read", () => {
  test("no lines, no reader and no answer are none, and nobody is asked of no lines", async () => {
    const reader = vi.fn(async () => [BEFORE_NINE]);
    const { signal } = new AbortController();
    expect(await readRules([], reader, signal)).toBeUndefined();
    expect(reader).not.toHaveBeenCalled();
    expect(await readRules(READ.lines, undefined, signal)).toBeUndefined();
    expect(await readRules(READ.lines, async () => undefined, signal)).toBeUndefined();
    expect(await readRules(READ.lines, reader, signal)).toEqual(READ);
  });
});

describe("a note as a line of the person's", () => {
  const note = (over: Partial<Note> = {}): Note =>
    ({ id: 5, at: AT, by: "sylo", text: "{user} wants nothing before 9.", version: 1, sources: [{ source: "s", quote: "never before 9am" }], ...over }) as Note;
  const clean = async (): Promise<boolean> => false;
  const outside = async (): Promise<boolean> => true;

  test("is in their own words: what they wrote, the words it was kept from, or the line they brought in", async () => {
    expect(await ruleOfNote(note(), clean)).toEqual({ text: "never before 9am", note: 5 });
    expect(await ruleOfNote(note({ by: "import" }), clean)).toEqual({ text: "never before 9am", note: 5 });
    expect(await ruleOfNote(note({ by: "import", text: "Nothing before 9.", sources: [{ source: "a" }] }), clean)).toEqual({
      text: "Nothing before 9.",
      note: 5,
    });
    expect(await ruleOfNote(note({ by: "import", sources: [{ source: "a" }] }), clean)).toBeUndefined();
    // A later saying of the same may be weaker ("same as always"): the first is the one it was kept from.
    const said = [{ source: "a" }, { source: "b", quote: "never before 9am" }, { source: "c", quote: "same as always" }];
    expect(await ruleOfNote(note({ sources: said }), clean)).toEqual({ text: "never before 9am", note: 5 });
    expect(await ruleOfNote(note({ by: "you", text: "Nothing before 9.", changed: AT }), clean)).toEqual({ text: "Nothing before 9.", note: 5 });
  });

  // Breaks if a rule they took back is said to them in the words it had.
  test("is none for one reworded since it was kept, and one joined from several", async () => {
    expect(await ruleOfNote(note({ changed: AT }), clean)).toBeUndefined();
    expect(await ruleOfNote(note({ by: "import", changed: AT }), clean)).toBeUndefined();
    expect(await ruleOfNote(note({ combined: true }), clean)).toBeUndefined();
  });

  test("is none for a private or past one, and one that holds no words of theirs", async () => {
    expect(await ruleOfNote(note({ sensitive: true }), clean)).toBeUndefined();
    expect(await ruleOfNote(note({ faded: true }), clean)).toBeUndefined();
    expect(await ruleOfNote(note({ sources: [{ source: "a" }] }), clean)).toBeUndefined();
    const { sources: _, ...bare } = note();
    expect(await ruleOfNote(bare as Note, clean)).toBeUndefined();
  });

  // Breaks if a page's or a mail's words, or an imported note reworded after one was read, are said to the person as their own.
  test("is none where its words may be somebody else's, unless they wrote them", async () => {
    expect(await ruleOfNote(note(), outside)).toBeUndefined();
    expect(await ruleOfNote(note({ by: "import" }), outside)).toBeUndefined();
    expect(await ruleOfNote(note({ by: "you", text: "Nothing before 9." }), outside)).toEqual({ text: "Nothing before 9.", note: 5 });
  });
});

describe("when a reminder fires in a week", () => {
  test("is on its own clock, not UTC's", () => {
    // Wednesday 08:00 UTC is Wednesday 17:00 in Tokyo and midnight, still Wednesday, in Los Angeles.
    expect(fireTimes(draft)).toEqual([{ day: 3, minutes: 480 }]);
    expect(fireTimes({ ...draft, zone: "Asia/Tokyo" })).toEqual([{ day: 3, minutes: 1020 }]);
    expect(fireTimes({ ...draft, at: AT - 3_600_000, zone: "America/Los_Angeles" })).toEqual([{ day: 2, minutes: 1380 }]);
  });

  test("is every time of a repeat, and for days of the month the weekday it first falls on", () => {
    expect(fireTimes({ ...draft, schedule: { at: [480, 720], days: [1, 5] } })).toEqual([
      { day: 1, minutes: 480 },
      { day: 1, minutes: 720 },
      { day: 5, minutes: 480 },
      { day: 5, minutes: 720 },
    ]);
    expect(fireTimes({ ...draft, schedule: { at: [480] } }).map((fire) => fire.day)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(fireTimes({ ...draft, schedule: { at: [480], dates: [1, 15] } })).toEqual([{ day: 3, minutes: 480 }]);
    expect(fireTimes({ ...draft, repeat: "weekdays" }).map((fire) => fire.day)).toEqual([1, 2, 3, 4, 5]);
    expect(fireTimes({ ...draft, repeat: "weekly" })).toEqual([{ day: 3, minutes: 480 }]);
  });

  test("is none on a clock the runtime does not know", () => {
    expect(fireTimes({ ...draft, zone: "Nowhere/Here" })).toEqual([]);
  });
});

describe("what is read for the work that sets a reminder", () => {
  const guard = {} as SpendGuard;
  const noted = (id: number, over: Partial<Note> = {}): Note =>
    ({ id, at: AT, by: "sylo", text: "x", version: 1, sources: [{ source: "s", quote: `words ${id}` }], ...over }) as Note;
  const rulesOf = (over: Partial<ReminderRulesHost> = {}) => {
    const shown = vi.fn(async () => undefined);
    const log = vi.fn();
    const reader = vi.fn(async (lines: readonly ReminderRule[]): Promise<readonly RuledHours[]> => lines.map((_line, at) => ({ ...BEFORE_NINE, line: at })));
    const host = {
      on: () => true,
      allowed: () => true,
      reader: () => () => reader,
      standing: vi.fn(async () => [NINE]),
      near: vi.fn(async () => [noted(1), noted(2)]),
      outside: async () => false,
      kept: async (rules: ReminderRule[]) => rules,
      shown,
      log,
      now: () => 0,
      ...over,
    };
    return { rules: new ReminderRules(host as unknown as ReminderRulesHost), reader, host, shown, log };
  };

  test("is their instructions first, then their own notes near a fixed sentence, booked to the work's own guard", async () => {
    const booked: unknown[] = [];
    const { rules, reader, host } = rulesOf();
    const own = rulesOf({
      reader: () => (given) => {
        booked.push(given);
        return reader;
      },
    });
    expect((await own.rules.parts("t1", guard)?.read())?.lines).toEqual([
      { text: "Never before 9am." },
      { text: "words 1", note: 1 },
      { text: "words 2", note: 2 },
    ]);
    expect(own.host.near).toHaveBeenCalledWith(REMINDER_RULES_LOOKED_FOR);
    expect(booked).toEqual([guard]);
    expect(await rules.parts("t1", guard)?.read()).toBeDefined();
    expect(host.near).toHaveBeenCalledTimes(1);
  });

  test("is nothing outside the mode", () => {
    expect(rulesOf({ on: () => false }).rules.parts("t1", guard)).toBeUndefined();
  });

  // Breaks if the words of a person on their own model are looked for or sent to a provider of Sylo's.
  test("is nothing for a person on their own model, whose notes are not even looked for", async () => {
    const { rules, reader, host } = rulesOf({ allowed: () => false });
    expect(await rules.parts("t1", guard)?.read()).toBeUndefined();
    expect(reader).not.toHaveBeenCalled();
    expect(host.near).not.toHaveBeenCalled();
    expect(host.standing).not.toHaveBeenCalled();
  });

  test("is nothing without a model, and holds no note that is somebody else's words or holds a value they took out", async () => {
    expect(
      await rulesOf({ reader: () => undefined })
        .rules.parts("t1", guard)
        ?.read(),
    ).toBeUndefined();
    const other = rulesOf({ outside: async (each) => each.id === 1 });
    expect((await other.rules.parts("t1", guard)?.read())?.lines).toEqual([NINE, { text: "words 2", note: 2 }]);
    const removed = rulesOf({ kept: async (found) => found.filter((rule) => rule.text !== "words 2") });
    expect((await removed.rules.parts("t1", guard)?.read())?.lines).toEqual([NINE, { text: "words 1", note: 1 }]);
  });

  test("is read once a minute for one work, and again for another", async () => {
    let now = 0;
    const { rules, reader } = rulesOf({ now: () => now });
    await rules.parts("t1", guard)?.read();
    await rules.parts("t1", guard)?.read();
    expect(reader).toHaveBeenCalledTimes(1);
    await rules.parts("t2", guard)?.read();
    expect(reader).toHaveBeenCalledTimes(2);
    now = RULES_READ_MS;
    await rules.parts("t2", guard)?.read();
    expect(reader).toHaveBeenCalledTimes(3);
  });

  // Breaks if what was read of them outlives the keys, or a note they forgot is still said.
  test("is read again once what was read is dropped", async () => {
    const { rules, reader } = rulesOf();
    await rules.parts("t1", guard)?.read();
    rules.forget();
    await rules.parts("t1", guard)?.read();
    expect(reader).toHaveBeenCalledTimes(2);
  });

  // Breaks if a note that holds outside words is said without the mark a recall of it leaves on the work.
  test("a note about to be said is told of for its work, and an instruction is not; the log holds no word of either", async () => {
    const { rules, shown, log } = rulesOf();
    const told = rules.parts("t1", guard)?.told;
    await told?.(NINE);
    expect(shown).not.toHaveBeenCalled();
    await told?.({ text: "words 1", note: 1 });
    expect(shown.mock.calls).toEqual([["t1", 1]]);
    expect(log.mock.calls).toEqual([
      ["reminder.against", { note: false }],
      ["reminder.against", { note: true }],
    ]);
  });
});
