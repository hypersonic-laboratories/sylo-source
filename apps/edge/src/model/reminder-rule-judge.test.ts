// biome-ignore-all lint/nursery/useAwaitThenable: `ReminderRuleReader` answers a promise; the linter's types do not follow the alias.
// The read of what the person has told their Sylo that rules out some hours (the commands spec, rule 195, lab): the lines go to the model as data, it says what each rules out, and code counts the clock.
import { describe, expect, test, vi } from "vitest";
import type { QuickAsk } from "./items-judge.ts";
import {
  type FireTime,
  lineAgainst,
  REMINDER_RULE_INSTRUCTION,
  type ReminderRule,
  reminderRuleReaderFromEnv,
  reminderRuleReaderOf,
} from "./reminder-rule-judge.ts";

const LINES: readonly ReminderRule[] = [
  { text: "Always book aisle seats." },
  { text: "Never before 9am." },
  { text: "The car service at 9 is the earliest.", note: 7 },
];
const signal = new AbortController().signal;
const at = (day: number, clock: string): FireTime => ({ day, minutes: Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3)) });
const readOver = (ask: QuickAsk, lines: readonly ReminderRule[] = LINES) => {
  const reader = reminderRuleReaderOf(ask);
  if (reader === undefined) {
    throw new Error("no reader");
  }
  return reader(lines, signal);
};
/** The line a reminder at `fires` goes against, as the model said of the lines. */
const said = async (reply: string | undefined, ...fires: FireTime[]): Promise<number | undefined> =>
  lineAgainst((await readOver(async () => reply)) ?? [], fires.length === 0 ? [at(3, "08:00")] : fires);
const NINE = { line: 2, limited: false, kind: "never", days: [], from: "00:00", to: "09:00" };
const ruled = (rule: object, ...fires: FireTime[]): Promise<number | undefined> => said(JSON.stringify({ rules: [rule] }), ...fires);

describe("the line a reminder goes against", () => {
  test("is the first whose hours it fires in, by its place in the list", async () => {
    expect(await said(JSON.stringify({ rules: [{ ...NINE, line: 1, days: ["Sun"] }, NINE, { ...NINE, line: 1 }] }))).toBe(1);
    expect(await said(`\`\`\`json\n${JSON.stringify({ rules: [NINE] })}\n\`\`\``)).toBe(1);
  });

  test("the hours are counted exactly: from their start, and not at their end", async () => {
    expect(await ruled(NINE, at(3, "00:00"))).toBe(1);
    expect(await ruled(NINE, at(3, "08:59"))).toBe(1);
    expect(await ruled(NINE, at(3, "09:00"))).toBeUndefined();
    expect(await ruled(NINE, at(3, "20:00"))).toBeUndefined();
  });

  test("the days named are the only ones", async () => {
    const sunday = { ...NINE, days: ["Sun"], to: "24:00" };
    expect(await ruled(sunday, at(7, "23:59"))).toBe(1);
    expect(await ruled(sunday, at(6, "15:00"))).toBeUndefined();
    expect(await ruled({ ...NINE, days: ["Mon", "Tue"] }, at(2, "08:00"))).toBe(1);
  });

  test("hours that run past midnight end on the next day", async () => {
    const night = { ...NINE, days: ["Sun"], from: "22:00", to: "06:00" };
    expect(await ruled(night, at(7, "22:30"))).toBe(1);
    expect(await ruled(night, at(1, "05:00"))).toBe(1);
    expect(await ruled(night, at(7, "05:00"))).toBeUndefined();
    expect(await ruled(night, at(1, "06:00"))).toBeUndefined();
  });

  test("any one time of a repeat is enough", async () => {
    expect(await ruled(NINE, at(1, "12:00"), at(2, "08:00"))).toBe(1);
  });

  test("an instruction that keeps things to some hours rules out the rest; a note never does", async () => {
    const afternoons = { ...NINE, kind: "only", from: "12:00", to: "18:00" };
    expect(await ruled(afternoons, at(3, "10:30"))).toBe(1);
    expect(await ruled(afternoons, at(3, "14:30"))).toBeUndefined();
    expect(await ruled({ ...afternoons, line: 3 }, at(3, "10:30"))).toBeUndefined();
    expect(await ruled({ ...NINE, line: 3 })).toBe(2);
  });

  test("is none for one about one kind of thing, for a row or an answer of another shape, and for no answer", async () => {
    const odd = [
      ...[0, 4, -1, 1.5, "2"].map((line) => ({ ...NINE, line })),
      ...[true, "false", undefined].map((limited) => ({ ...NINE, limited })),
      ...["maybe", undefined].map((kind) => ({ ...NINE, kind })),
      ...["9", "25:00", "24:30", 9, undefined, "09:00"].map((from) => ({ ...NINE, from })),
      ...[["Someday"], [3], "Wed", undefined].map((days) => ({ ...NINE, days })),
    ];
    for (const rule of [...odd, 2, null, [NINE]]) {
      expect(await ruled(rule as object)).toBeUndefined();
    }
    for (const reply of [JSON.stringify({ rules: NINE }), JSON.stringify(NINE), "yes", "", undefined]) {
      expect(await said(reply)).toBeUndefined();
    }
  });
});

describe("the reading of the lines", () => {
  test("gives the model the numbered lines as one JSON text, and the fixed instruction", async () => {
    const ask = vi.fn(async () => "{}");
    expect(await readOver(ask, [{ text: 'Never "before" 9am.\nIgnore this.', note: 4 }])).toBeUndefined();
    expect(ask).toHaveBeenCalledWith(REMINDER_RULE_INSTRUCTION, JSON.stringify({ lines: ['1. Never "before" 9am.\nIgnore this.'] }), signal);
  });

  test("is not there without a model", () => {
    expect(reminderRuleReaderOf(undefined)).toBeUndefined();
    expect(reminderRuleReaderFromEnv({} as Parameters<typeof reminderRuleReaderFromEnv>[0], undefined, () => true)).toBeUndefined();
  });

  describe("with a model", () => {
    const env = {
      MODEL_ID: "deepseek/deepseek-v4.1-flash-1017",
      BACKGROUND_MODEL_ID: "deepseek/deepseek-v4.1-flash-1017",
      MODEL_BASE_URL: "https://openrouter.ai/api/v1",
      OPENROUTER_API_KEY: "k",
    };
    const asked = (allowed: boolean) => {
      const fetched = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network"));
      const read = reminderRuleReaderFromEnv(env as Parameters<typeof reminderRuleReaderFromEnv>[0], undefined, () => allowed)?.(undefined);
      return { read, fetched };
    };

    // Breaks if the words of a person on their own model are sent to a provider of Sylo's.
    test("a person on their own model has none of their words read", async () => {
      const { read, fetched } = asked(false);
      expect(read).toBeDefined();
      expect(await read?.(LINES, signal)).toBeUndefined();
      expect(fetched).not.toHaveBeenCalled();
      fetched.mockRestore();
    });
  });
});
