// A restore brings messages back and the desk's own marks (the conversations of today, the days that owe a night pass) are not part of what the backend keeps
// (docs/architecture/journal.md): `restored` makes them again from the transcript, so a day whose pass had not run before the storage was lost is not left
// empty. Each test here fails when the thing it guards is put back (the owed days, the live lines, the pass reading a day that came back).
import { DAY_INSTRUCTION } from "@sylo/loop/journal-items";
import { describe, expect, it, vi } from "vitest";
import { MAX_OWED } from "./journal-items-owed.ts";
import { type Asked, AT, afterClose, DAY, forDay, HOUR, MIN, nightAnswer, owed, type Rig, summaryAnswer, withRig } from "./journal-items-rig.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const OWED = "journal.items.owed";
const UNITS = "journal.items.units";
// A call for a conversation's line gives no answer here, so the person's own words stand for it.
const night = (day: (call: Asked) => string | undefined) => (call: Asked) => {
  if (call.kind === "day") {
    return day(call);
  }
  return call.kind === "line" ? undefined : summaryAnswer;
};

/** Messages that came back from a restore: in the transcript, and the desk was never told (`said` is the seam of a live message). */
const came = async (rig: Rig, text: string, thread?: string): Promise<number> => rig.say(text, thread);

describe("a restore re-owes the night pass and rebuilds today's conversations", () => {
  it("owes today and shows its conversations as lines, with no pass run and no word kept in the marks", async () => {
    await withRig(
      "restore-today",
      night(() => nightAnswer("Never")),
      async (rig) => {
        await came(rig, "plan the weekend trip");
        await came(rig, "what is a good gift for my sister", "t1");
        expect(rig.kv.get(OWED)).toBeUndefined();
        expect(await rig.desk.liveLines()).toEqual([]);
        await rig.desk.restored();
        expect(rig.kv.get(OWED)).toEqual([DAY]);
        // each conversation's line is asked once, in your Sylo's words (no pass: it is no day call), and the lines are read again when the calls are back
        await rig.desk.liveLines();
        await rig.settled();
        const lines = await rig.desk.liveLines();
        expect(lines.map((line) => line.line).sort()).toEqual(["plan the weekend trip", "what is a good gift for my sister"].sort());
        expect(JSON.stringify(rig.kv.get(OWED))).not.toContain("trip");
        expect(JSON.stringify(rig.kv.get(UNITS))).not.toContain("trip");
        // the devices are told to read today again, and the alarm is asked for at the day's close
        expect(rig.changed().some((frame) => frame.days.includes(DAY))).toBe(true);
        expect(rig.wakes.at(-1)).toBeGreaterThanOrEqual(Date.UTC(2026, 9, 16, 0, 29));
        expect(rig.asked.filter((call) => call.kind !== "line")).toHaveLength(0);
      },
    );
  });

  it("the night pass then writes the day that came back", async () => {
    await withRig(
      "restore-night",
      night(() => nightAnswer("Planned the trip")),
      async (rig) => {
        await came(rig, "plan the weekend trip");
        await rig.desk.restored();
        rig.clock.at = afterClose(DAY);
        await rig.desk.alarm();
        expect(rig.asked.filter((call) => call.system === DAY_INSTRUCTION)).toHaveLength(1);
        expect((await forDay(rig)).map((each) => each.ask)).toEqual(["Planned the trip"]);
        expect(rig.kv.get(OWED) ?? []).toEqual([]);
      },
    );
  });

  it("owes an earlier day that has no item, leaves one that has an item, and bounds the days owed", async () => {
    await withRig(
      "restore-past",
      night(() => nightAnswer("Never")),
      async (rig) => {
        const start = rig.clock.at;
        // 70 days back, one message each; the day two days back already has an item (its night pass ran before the loss)
        for (let back = 70; back >= 1; back -= 1) {
          rig.clock.at = start - back * 24 * HOUR;
          await came(rig, `day ${back}`);
        }
        rig.clock.at = start;
        await came(rig, "today");
        const withItem = new Date(start - 2 * 24 * HOUR).toISOString().slice(0, 10);
        await rig.items.add({
          unit: "chat:before-the-loss",
          day: withItem,
          at: start - 2 * 24 * HOUR,
          scope: "unit",
          ask: "Booked the vet",
          state: "done",
          n: 1,
        });
        await rig.desk.restored();
        const kept = rig.kv.get(OWED) as string[];
        expect(kept).not.toContain(withItem);
        expect(kept).toHaveLength(MAX_OWED);
        expect(kept.at(-1)).toBe(DAY);
        expect(kept).toEqual([...kept].sort());
      },
    );
  });

  it("leaves nothing owed when nothing the person said came back, and writes nothing when no model is configured", async () => {
    await withRig(
      "restore-none",
      night(() => nightAnswer("Never")),
      async (rig) => {
        await rig.reply("a word of your Sylo's");
        await rig.desk.restored();
        expect(rig.kv.get(OWED)).toBeUndefined();
        expect(rig.changed()).toEqual([]);
        rig.flags.model = undefined;
        await came(rig, "plan the weekend trip");
        await rig.desk.restored();
        expect(rig.kv.get(OWED)).toBeUndefined();
        expect(MIN).toBeGreaterThan(0);
        expect(AT).toBeGreaterThan(0);
        await owed();
      },
    );
  });
});
