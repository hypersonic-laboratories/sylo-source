// The Journal is written once a night (client protocol, rules 1046 and 1047; docs/architecture/journal.md): a conversation or a task only owes its day a pass,
// nothing is asked of the model while the person talks, the pass at the close writes the day's items with the person's life in them, and a pass that gives no
// answer is tried again on the next days. Each test here fails when the thing it guards is put back (the unit write, the owed set, the small-day shortcut for an
// owed day, the retry ladder).
import { DAY_INSTRUCTION, LAB_DAY_INSTRUCTION, UNIT_INSTRUCTION } from "@sylo/loop/journal-items";
import { describe, expect, it, vi } from "vitest";
import { MAX_OWED_DAYS } from "./journal-items-owed.ts";
import {
  type Asked,
  AT,
  afterClose,
  answerOf,
  DAY,
  forDay,
  HOUR,
  item,
  MIN,
  nightAnswer,
  owed,
  type Rig,
  SUMMARY,
  said,
  summaryAnswer,
  withRig,
} from "./journal-items-rig.ts";

// The object's own desks get no model here: only the desk a test makes writes.
vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const OWED = "journal.items.owed";
const NEXT = "2026-10-16";

/** The model of a night: a day pass answers `day`, any other call (a summary) its own. */
const night = (day: (call: Asked) => string | undefined) => (call: Asked) => (call.kind === "day" ? day(call) : summaryAnswer);

const owedDays = (rig: Rig): unknown => rig.kv.get(OWED);

describe("a day of talking asks the model for nothing (E is gone)", () => {
  it("makes no call and writes no item whatever the quiet and the keys: two conversations, a task, alarms every five minutes, keys held past 30 and 90 minutes", async () => {
    await withRig(
      "night-a-no-calls",
      night(() => nightAnswer("Never")),
      async (rig) => {
        rig.unfinished.push({ runId: "r9", kind: "task", status: "running", startedAt: AT, title: "Compare flights" } as never);
        await said(rig, "plan the weekend trip");
        await said(rig, "what is a good gift for my sister", "t1");
        rig.runs.set("r1", {
          runId: "r1",
          kind: "task",
          status: "done",
          startedAt: AT,
          endedAt: AT + MIN,
          title: "Flights",
          brief: "find flights",
          steps: [],
          summary: "found",
        } as never);
        rig.desk.runEnded("r1");
        await owed();
        for (let minutes = 5; minutes <= 6 * 60; minutes += 5) {
          rig.clock.at = AT + minutes * MIN;
          await rig.desk.alarm();
          // the idle check never holds the keys for the Journal
          expect(rig.desk.holdForItems()).toBe(false);
          if (minutes === 30 || minutes === 90) {
            // the quiet the old desk wrote a conversation at
            expect(rig.asked).toHaveLength(0);
          }
        }
        expect(rig.asked).toHaveLength(0);
        expect(rig.asked.some((call) => call.system === UNIT_INSTRUCTION)).toBe(false);
        expect(await forDay(rig)).toEqual([]);
        // the day is owed, as a date and nothing more
        expect(owedDays(rig)).toEqual([DAY]);
        expect(JSON.stringify(owedDays(rig))).not.toContain("trip");
      },
      { keysHeldMs: 5 * MIN },
    );
  });

  it("asks for the alarm at the day's close and not when a conversation goes quiet", async () => {
    await withRig(
      "night-wakes",
      night(() => nightAnswer("An errand")),
      async (rig) => {
        await said(rig, "an errand");
        // the next midnight and the quiet window (UTC here): 00:30 on the 16th
        expect(rig.wakes.at(-1)).toBeGreaterThanOrEqual(Date.UTC(2026, 9, 16, 0, 29));
        expect(rig.wakes.at(-1)).toBeLessThanOrEqual(Date.UTC(2026, 9, 16, 0, 31));
        expect(rig.wakes.some((at) => at === AT + 30 * MIN)).toBe(false);
      },
    );
  });
});

describe("the night pass", () => {
  it("writes a day that has only conversations and no item, with exactly one day call, and keeps the person's life in it", async () => {
    await withRig(
      "night-b-chat-only-day",
      night(() =>
        JSON.stringify({
          pieces: ["life: the Tesla Model Y the person is weighing", "major: the login loop"],
          items: [
            { app: "", ask: "Weighing a Tesla Model Y", done: "Compared range and price; no decision yet", state: "in_progress", n: 1, turns: [1] },
            { app: "Web", ask: "Fix the login loop", done: "Fixed", state: "done", n: 1, turns: [2] },
          ],
          summary: SUMMARY,
        }),
      ),
      async (rig) => {
        await said(rig, "is a Tesla Model Y worth it for my commute");
        rig.clock.at += 10 * MIN;
        await said(rig, "fix the login loop", "t1");
        rig.clock.at = afterClose(DAY);
        await rig.desk.alarm();
        const passes = rig.asked.filter((call) => call.system === DAY_INSTRUCTION);
        expect(passes).toHaveLength(1);
        expect(passes[0]?.user).toContain("Tesla Model Y");
        expect((await forDay(rig)).map((each) => each.ask)).toEqual(["Weighing a Tesla Model Y", "Fix the login loop"]);
        expect(await rig.items.period("day", DAY)).toMatchObject({ headline: SUMMARY.headline });
        // settled: nothing is owed, nothing is asked again
        expect(owedDays(rig)).toEqual([]);
        rig.clock.at += HOUR;
        await rig.desk.alarm();
        expect(rig.asked.filter((call) => call.system === DAY_INSTRUCTION)).toHaveLength(1);
      },
    );
  });

  it("asks for the first-person words of the night", async () => {
    await withRig(
      "night-lab-true",
      night(() => nightAnswer("I saved your pool locker number")),
      async (rig) => {
        await said(rig, "Pool locker number A7239");
        rig.clock.at = afterClose(DAY);
        await rig.desk.alarm();
        expect(rig.asked.filter((call) => call.system === LAB_DAY_INSTRUCTION)).toHaveLength(1);
      },
    );
  });

  it("reads every day written under an older voice again, oldest first, however old, and each is stamped so the next night reads none", async () => {
    await withRig(
      "night-lab-reword",
      night(() => nightAnswer("Planned the trip")),
      async (rig) => {
        await said(rig, "plan the trip");
        rig.clock.at = afterClose(DAY);
        await rig.desk.alarm();
        await said(rig, "plan the second trip");
        rig.clock.at = afterClose(NEXT);
        await rig.desk.alarm();
        expect(rig.asked.filter((call) => call.system === LAB_DAY_INSTRUCTION)).toHaveLength(2);
        // a month later the voice has a new version (the stamps are of an older one): both days are well past a week, and both are read again, the older first
        rig.kv.put("journal.items.voice.stamps", { v: 0, keys: [] });
        rig.clock.at = afterClose("2026-11-20");
        await rig.desk.alarm();
        const again = rig.asked.filter((call) => call.system === LAB_DAY_INSTRUCTION).slice(2);
        expect(again).toHaveLength(2);
        expect(again[0]?.user).toContain(DAY);
        expect(again[1]?.user).toContain(NEXT);
        rig.clock.at += HOUR;
        await rig.desk.alarm();
        expect(rig.asked.filter((call) => call.system === LAB_DAY_INSTRUCTION)).toHaveLength(4);
        // a stamp from an older version of the words reads them again, on the next night
        rig.kv.put("journal.items.voice.stamps", { v: 0, keys: [`day:${DAY}`, `day:${NEXT}`] });
        rig.clock.at = afterClose("2026-11-21");
        await rig.desk.alarm();
        expect(rig.asked.filter((call) => call.system === LAB_DAY_INSTRUCTION)).toHaveLength(6);
      },
    );
  });

  it("stamps the day it writes with the voice, and re-rolls the week over a day that was read again", async () => {
    await withRig(
      "night-lab-roll",
      (call) => (call.kind === "day" ? nightAnswer("Planned the trip") : summaryAnswer),
      async (rig) => {
        await said(rig, "plan the trip");
        rig.clock.at = afterClose(DAY);
        await rig.desk.alarm();
        await rig.desk.alarm();
        expect(rig.kv.get("journal.items.voice.stamps")).toMatchObject({ keys: [`day:${DAY}`] });
        // the stamp of an older version of the voice: the day is read again, and the week over it is made from the day that was read again
        rig.kv.put("journal.items.voice.stamps", { v: 0, keys: [] });
        rig.clock.at = afterClose("2026-11-20");
        await rig.desk.alarm();
        expect(rig.kv.get("journal.items.voice.stamps")).toMatchObject({ keys: expect.arrayContaining([`day:${DAY}`]) });
        const weeks = rig.asked.filter((call) => call.kind === "week");
        // a week of one day takes its own words in lab too (asked, never the day's line reused), and is stamped
        expect(weeks.length).toBeGreaterThan(0);
        expect(await rig.items.period("week", "2026-10-12")).toBeDefined();
      },
    );
  });

  it("reads a span again that has no stamp while every day under it has one (the room ran out before it), and never a span before its days", async () => {
    await withRig(
      "night-lab-span",
      (call) => (call.kind === "day" ? nightAnswer("Planned the trip") : summaryAnswer),
      async (rig) => {
        await said(rig, "plan the trip");
        rig.clock.at = afterClose(DAY);
        await rig.desk.alarm();
        await rig.desk.alarm();
        const weekAsks = (): number => rig.asked.filter((call) => call.kind === "week").length;
        const stamps = rig.kv.get("journal.items.voice.stamps") as { v: number; keys: string[] };
        expect(stamps.keys).toContain(`day:${DAY}`);
        // the week's stamp is lost while its day's stays: the next night asks for the week again
        rig.clock.at = afterClose("2026-10-20");
        const before = weekAsks();
        rig.kv.put("journal.items.voice.stamps", { v: stamps.v, keys: stamps.keys.filter((key) => !key.startsWith("week:")) });
        await rig.desk.alarm();
        expect(weekAsks()).toBeGreaterThan(before);
        // a day's stamp lost: the day is read again before any span over it is
        const calls = rig.asked.length;
        rig.kv.put("journal.items.voice.stamps", { v: stamps.v, keys: [] });
        rig.clock.at = afterClose("2026-10-21");
        await rig.desk.alarm();
        const kinds = rig.asked.slice(calls).map((call) => call.kind);
        expect(kinds.indexOf("day")).toBeGreaterThanOrEqual(0);
        expect(kinds.indexOf("day")).toBeLessThan(kinds.indexOf("week") === -1 ? Number.POSITIVE_INFINITY : kinds.indexOf("week"));
      },
    );
  });

  it("lab says a day of one item in your Sylo's first person: a call for it, and a count when the call gives none, never the item's own words", async () => {
    for (const answers of [true, false]) {
      await withRig(
        `night-lab-small-${answers}`,
        (call) => {
          if (call.kind === "unit") {
            return answerOf(item("Refactor the parser"));
          }
          return call.kind === "daysum" && answers ? JSON.stringify({ headline: "I tidied up your parser.", bullets: [] }) : undefined;
        },
        async (rig) => {
          const provided = await rig.desk.provideWith({
            source: { app: "remote", by: "person", computer: "mac", session: "s1" },
            turns: [{ at: AT + 5 * MIN, person: "Refactor the parser", work: ["edited 4 files"], reply: "Done" }],
            label: "parser",
          });
          expect(provided?.seqs).toHaveLength(1);
          rig.clock.at = afterClose(DAY);
          await rig.desk.alarm();
          const headline = (await rig.items.period("day", DAY))?.headline;
          expect(headline).toBe(answers ? "I tidied up your parser." : "I did **1 thing** for you that day.");
          expect(headline).not.toContain("Refactor");
        },
      );
    }
  });

  it("reads a day of one conversation turn: an owed day is never taken for a small day whose items are its summary", async () => {
    await withRig(
      "night-c-one-turn",
      night(() => nightAnswer("Booked the vet")),
      async (rig) => {
        await said(rig, "book the vet for Friday");
        rig.clock.at = afterClose(DAY);
        await rig.desk.alarm();
        expect(rig.asked.filter((call) => call.system === DAY_INSTRUCTION)).toHaveLength(1);
        expect((await forDay(rig)).map((each) => each.ask)).toEqual(["Booked the vet"]);
      },
    );
  });

  it("reads an owed day whose only items are kept elsewhere, and leaves them as they were", async () => {
    const remoteReply = (call: Asked) => {
      if (call.kind === "unit") {
        return answerOf(item("Refactor the parser"));
      }
      return call.kind === "day" ? nightAnswer("Chat errand") : summaryAnswer;
    };
    await withRig(
      "night-f-remote",
      (call) => remoteReply(call),
      async (rig) => {
        // a Remote session is written as it ends, once, by its own call (the unit prompt), and kept
        const provided = await rig.desk.provideWith({
          source: { app: "remote", by: "person", computer: "mac", session: "s1" },
          turns: [{ at: AT + 5 * MIN, person: "Refactor the parser", work: ["edited 4 files"], reply: "Done" }],
          label: "parser",
        });
        expect(provided?.seqs).toHaveLength(1);
        expect(rig.asked.filter((call) => call.system === UNIT_INSTRUCTION)).toHaveLength(1);
        await said(rig, "alpha: plan my week");
        rig.clock.at = afterClose(DAY);
        await rig.desk.alarm();
        const pass = rig.asked.find((call) => call.system === DAY_INSTRUCTION);
        // the pass is shown the conversation, never the session's words
        expect(pass?.user).toContain("plan my week");
        expect(pass?.user).not.toContain("Refactor the parser");
        const items = await forDay(rig);
        expect(items.map((each) => each.ask).sort()).toEqual(["Chat errand", "Refactor the parser"]);
        expect(items.find((each) => each.ask === "Refactor the parser")).toMatchObject({ keep: true, source: { app: "remote" } });
        // and still exactly one unit call in the whole day
        expect(rig.asked.filter((call) => call.system === UNIT_INSTRUCTION)).toHaveLength(1);
      },
    );
  });
});

describe("a pass that gives no answer", () => {
  it("is tried three times in a local day and not a fourth, tried again the next local day, and then writes the day", async () => {
    const state: { answering: boolean } = { answering: false };
    await withRig(
      "night-d-retry",
      // a failed call is not asked again in its own try, so a try is a call here
      night(() => (state.answering ? nightAnswer("Planned the trip") : undefined)),
      async (rig) => {
        await said(rig, "plan the trip");
        rig.clock.at = afterClose(DAY);
        for (let n = 0; n < 6; n += 1) {
          await rig.desk.alarm();
          rig.clock.at += 11 * MIN;
        }
        const calls = (): number => rig.asked.filter((call) => call.kind === "day").length;
        expect(calls()).toBe(3);
        expect(owedDays(rig)).toEqual([DAY]);
        expect(await forDay(rig)).toEqual([]);
        // the next local day tries again, and now the model answers
        state.answering = true;
        rig.clock.at = afterClose(NEXT);
        await rig.desk.alarm();
        expect(calls()).toBe(4);
        expect((await forDay(rig)).map((each) => each.ask)).toEqual(["Planned the trip"]);
        expect(owedDays(rig)).toEqual([]);
      },
    );
  });

  it("is given up after the third local day it failed on: owed cleared, a log line, and no call on a fourth day", async () => {
    await withRig(
      "night-d-given-up",
      night(() => undefined),
      async (rig) => {
        await said(rig, "plan the trip");
        const days = [DAY, NEXT, "2026-10-17", "2026-10-18"];
        for (const [index, day] of days.entries()) {
          rig.clock.at = afterClose(day);
          for (let n = 0; n < 4; n += 1) {
            await rig.desk.alarm();
            rig.clock.at += 11 * MIN;
          }
          const calls = rig.asked.filter((call) => call.kind === "day").length;
          if (index < MAX_OWED_DAYS) {
            expect(calls).toBe(3 * (index + 1));
          }
        }
        // three local days of three tries each, then nothing: the fourth day made no call
        expect(rig.asked.filter((call) => call.kind === "day")).toHaveLength(3 * MAX_OWED_DAYS);
        expect(owedDays(rig)).toEqual([]);
        expect(rig.logs.filter((line) => line.includes('"given_up"'))).toHaveLength(1);
        expect(await forDay(rig)).toEqual([]);
        // the log holds a count and a fixed word, never what the day was about
        expect(rig.logs.join("\n")).not.toContain("trip");
      },
    );
  });

  it("is no failure when the model honestly finds nothing: the day is settled after one try, with no item and no summary", async () => {
    await withRig(
      "night-e-honest-empty",
      night(() => JSON.stringify({ pieces: [], items: [] })),
      async (rig) => {
        await said(rig, "hello");
        rig.clock.at = afterClose(DAY);
        await rig.desk.alarm();
        expect(rig.asked.filter((call) => call.kind === "day")).toHaveLength(1);
        expect(owedDays(rig)).toEqual([]);
        expect(await forDay(rig)).toEqual([]);
        expect(await rig.items.period("day", DAY)).toBeUndefined();
        // no try was spent
        expect(((rig.kv.get("journal.items.day") ?? {}) as { tries?: Record<string, number> }).tries?.[`day:${DAY}`] ?? 0).toBe(0);
        rig.clock.at += HOUR;
        await rig.desk.alarm();
        expect(rig.asked.filter((call) => call.kind === "day")).toHaveLength(1);
      },
    );
  });

  it("stays owed, with no try spent, while the day's room is too small for its pass, and is read in order when the room is back", async () => {
    await withRig(
      "night-room",
      night(() => nightAnswer("Planned the trip")),
      async (rig) => {
        await said(rig, "plan the trip");
        rig.clock.at = afterClose(DAY);
        // today's roll room is spent
        rig.kv.put("journal.items.day", { day: NEXT, itemCalls: 0, itemUsd: 0, rollCalls: 24, rollUsd: 0.1, tries: {} });
        await rig.desk.alarm();
        expect(rig.asked).toHaveLength(0);
        expect(owedDays(rig)).toEqual([DAY]);
        rig.clock.at = afterClose(NEXT);
        await rig.desk.alarm();
        expect((await forDay(rig)).map((each) => each.ask)).toEqual(["Planned the trip"]);
      },
    );
  });
});

describe("days that passed while the keys were away", () => {
  it("are all read, oldest first, once the keys come back: every active day gets its pass and none is skipped", async () => {
    await withRig(
      "night-away",
      night(() => nightAnswer("Planned a day")),
      async (rig) => {
        rig.flags.ready = false;
        const days: string[] = [];
        for (let back = 0; back < 3; back += 1) {
          rig.clock.at = AT + back * 24 * HOUR;
          days.push(DAY.slice(0, 8) + String(Number(DAY.slice(8)) + back).padStart(2, "0"));
          await said(rig, `plan day ${back}`);
          await rig.desk.alarm();
        }
        // no key, no call: the days stay owed
        expect(rig.asked).toHaveLength(0);
        expect(owedDays(rig)).toEqual(days);
        rig.clock.at = afterClose(days[2] ?? DAY);
        rig.flags.ready = true;
        await rig.desk.alarm();
        for (const day of days) {
          expect((await forDay(rig, day)).length, day).toBeGreaterThan(0);
        }
        expect(owedDays(rig)).toEqual([]);
      },
    );
  });
});

describe("a day owed before the night pass came", () => {
  it("is read by the first pass: a stored unit that was waiting to be written owes yesterday", async () => {
    await withRig(
      "night-g-migration",
      night(() => nightAnswer("Fixed the gate")),
      async (rig) => {
        // what the old desk left: a conversation of yesterday waiting for its item, in the shape it was stored, and no owed set
        await rig.say("fix the gate");
        rig.kv.put("journal.items.units", {
          "chat:main": { kind: "chat", flushed: 0, seq: 1, activeAt: AT, pending: true, due: AT + 30 * MIN, tries: 0 },
          "run:old": { kind: "run", run: "old", flushed: 0, seq: 0, activeAt: AT, pending: false, due: AT, tries: 0 },
        });
        expect(owedDays(rig)).toBeUndefined();
        rig.clock.at = afterClose(DAY);
        await rig.desk.alarm();
        expect(rig.asked.filter((call) => call.system === DAY_INSTRUCTION)).toHaveLength(1);
        expect((await forDay(rig)).map((each) => each.ask)).toEqual(["Fixed the gate"]);
        // the old fields are gone, and the task's entry too
        expect(rig.kv.get("journal.items.units")).toEqual({ "chat:main": { kind: "chat", seq: 1, activeAt: AT } });
        expect(owedDays(rig)).toEqual([]);
      },
    );
  });
});

describe("the owed days", () => {
  it("hold dates only, at most sixty, and drop the oldest with a counted log line", async () => {
    await withRig(
      "night-owed-cap",
      night(() => nightAnswer("An errand")),
      async (rig) => {
        for (let n = 0; n < 62; n += 1) {
          rig.clock.at = AT + n * 24 * HOUR;
          await said(rig, `an errand ${n}`);
        }
        const kept = owedDays(rig) as string[];
        expect(kept).toHaveLength(60);
        expect([...kept].sort()).toEqual(kept);
        expect(kept.every((day) => /^\d{4}-\d{2}-\d{2}$/u.test(day))).toBe(true);
        expect(kept).not.toContain(DAY);
        expect(rig.logs.filter((line) => line.includes('"owed_dropped"')).length).toBe(2);
      },
    );
  });
});
