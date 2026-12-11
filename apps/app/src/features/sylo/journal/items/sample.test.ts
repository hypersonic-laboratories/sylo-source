// The sample build's Journal speaks the wire's own shapes, so every screen that draws it draws what your Sylo sends.
import { journalItemSchema, journalPeriodFrameSchema, liveLineSchema, periodSummarySchema } from "@sylo/protocol/client/journal-items";
import { describe, expect, it } from "vitest";

import { totalOf } from "./groups";
import { sampleItems } from "./sample";
import { countsByDay } from "./view";

const NOW = new Date(2026, 10, 4, 9, 41).getTime();
const source = sampleItems(() => NOW);

describe("the sample Journal", () => {
  it("is the same day every time, and every item is one the wire accepts", async () => {
    const a = await source.day("2026-11-02");
    const b = await sampleItems(() => NOW).day("2026-11-02");
    expect(a).toEqual(b);
    expect(a.items.length).toBeGreaterThan(2);
    for (const item of a.items) expect(journalItemSchema.safeParse(item).success).toBe(true);
    expect(a.items.map((i) => i.at)).toEqual([...a.items.map((i) => i.at)].sort((x, y) => x - y));
  });

  it("has a summary for a closed day, and a running line's worth of live work only for Today", async () => {
    const closed = await source.day("2026-11-02");
    expect(closed.summary && periodSummarySchema.safeParse(closed.summary).success).toBe(true);
    expect(closed.live).toEqual([]);
    const today = await source.day("2026-11-04");
    expect(today.summary).toBeUndefined();
    // later in the day there are lines: the wire's own, and a conversation that is over is not one of the going lines
    const later = await sampleItems(() => new Date(2026, 10, 4, 15, 0).getTime()).day("2026-11-04");
    for (const line of later.live) expect(liveLineSchema.safeParse(line).success).toBe(true);
    expect(later.live.filter((line) => line.over === true).map((line) => line.group)).toEqual(["chat"]);
    expect(later.live.filter((line) => line.over !== true).length).toBeGreaterThan(0);
  });

  it("makes weeks, months and years that agree with their days and with the wire's own rules", async () => {
    for (const [kind, key] of [
      ["week", "2026-10-26"],
      ["month", "2026-10"],
      ["year", "2026"],
    ] as const) {
      const period = await source.period(kind, key);
      const frame = {
        type: "journal_period",
        opId: "o",
        kind,
        key,
        state: period.state,
        days: period.days,
        parts: period.parts,
        ...(period.summary ? { summary: period.summary } : {}),
      };
      expect(journalPeriodFrameSchema.safeParse(frame).success, `${kind} ${key}`).toBe(true);
    }
    const week = await source.period("week", "2026-10-26");
    const total = [...countsByDay({ ...week, at: 0 }).values()].reduce((sum, c) => sum + totalOf(c), 0);
    expect(total).toBe(week.parts.reduce((sum, p) => sum + p.count, 0));
  });

  it("is empty when asked to be, and refuses as a Sylo would", async () => {
    const empty = sampleItems(() => NOW, "empty");
    expect((await empty.day("2026-11-02")).items).toEqual([]);
    expect((await empty.period("year", "2026")).days).toEqual([]);
    await expect(sampleItems(() => NOW, "offline").day("2026-11-02")).rejects.toMatchObject({ why: "offline" });
    await expect(sampleItems(() => NOW, "locked").period("year", "2026")).rejects.toMatchObject({ why: "locked" });
  });

  it("counts the Apps group by app in its days and parts, and a year's days carry none (its months do)", async () => {
    const week = await source.period("week", "2026-10-26");
    const dayApps = week.days.flatMap((d) => (d.apps === undefined ? [] : [d.apps]));
    expect(dayApps.length).toBeGreaterThan(0);
    for (const d of week.days) expect(Object.values(d.apps ?? {}).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(d.groups.app ?? 0);
    for (const part of week.parts) expect(part.count === 0 ? part.groups : totalOf(part.groups ?? {})).toBe(part.count === 0 ? undefined : part.count);
    const year = await source.period("year", "2026");
    expect(year.days.every((d) => d.apps === undefined)).toBe(true);
    expect(year.parts.some((p) => p.apps !== undefined)).toBe(true);
    const month = await source.period("month", "2026-10");
    const sum = (list: readonly { count: number }[]) => list.reduce((a, b) => a + b.count, 0);
    expect(sum(month.parts)).toBe(sum(month.days));
  });

  it("can be asked for the summary being made, the day's room used, and a summary written before newer things came in", async () => {
    const making = await sampleItems(() => NOW, "making").period("month", "2026-10");
    expect(making.state).toBe("making");
    expect(making.summary).toBeUndefined();
    expect((await sampleItems(() => NOW, "capped").period("week", "2026-10-26")).state).toBe("capped");
    expect((await sampleItems(() => NOW, "making").day("2026-11-02")).summary).toBeUndefined();
    const stale = sampleItems(() => NOW, "stale");
    expect((await stale.period("week", "2026-10-26")).summary?.stale).toBe(true);
    expect((await stale.day("2026-11-02")).summary?.stale).toBe(true);
    // a period still going has none to make
    expect((await sampleItems(() => NOW, "making").period("week", "2026-11-02")).state).toBe("none");
    for (const [kind, key] of [
      ["month", "2026-10"],
      ["week", "2026-10-26"],
    ] as const) {
      for (const state of ["making", "capped", "stale"] as const) {
        const p = await sampleItems(() => NOW, state).period(kind, key);
        const frame = {
          type: "journal_period",
          opId: "o",
          kind,
          key,
          state: p.state,
          days: p.days,
          parts: p.parts,
          ...(p.summary ? { summary: p.summary } : {}),
        };
        expect(journalPeriodFrameSchema.safeParse(frame).success, `${state} ${kind}`).toBe(true);
      }
    }
  });
});
