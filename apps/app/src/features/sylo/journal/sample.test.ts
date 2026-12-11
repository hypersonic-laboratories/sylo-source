import { describe, expect, it } from "vitest";

import { dayKey, initial, nextCursor, withDayEntries, withPage } from "./model.ts";
import { PAGE_DAYS, SAMPLE_DAYS, sampleSource } from "./sample.ts";
import { JOURNAL_KINDS } from "./types.ts";
import { entryWords, TITLE_MAX } from "./words.ts";

const NOW = new Date(2026, 9, 16, 9, 41).getTime();
const source = sampleSource(() => NOW, { page: 0, day: 0 });

describe("the sample's long browser task", () => {
  it("pages back from the newest 50 steps to the first, 130 in all, with the second line of each", async () => {
    const latest = await source.run("r-sites");
    expect(latest.steps).toHaveLength(50);
    expect(latest.earlier).toBe(true);
    expect(latest.steps.at(-1)?.id).toBe("m130");
    const middle = await source.run("r-sites", latest.steps[0]?.id);
    expect(middle.steps).toHaveLength(50);
    expect(middle.earlier).toBe(true);
    const first = await source.run("r-sites", middle.steps[0]?.id);
    expect(first.steps.map((s) => s.id)).toEqual(Array.from({ length: 30 }, (_, i) => `m${i + 1}`));
    expect(first.earlier).toBeUndefined();
    expect(first.steps.every((s) => s.detail !== undefined)).toBe(true);
    expect(first.steps[0]).toMatchObject({ label: "Opened bbc.com", detail: "bbc.com/news" });
  });
});

describe("the sample journal", () => {
  it("opens on Today with its entries, and the rest as summaries and counts", async () => {
    const page = await source.list();
    expect(page.days).toHaveLength(PAGE_DAYS);
    expect(page.days[0].day).toBe(dayKey(NOW));
    expect(page.days[0].entries?.length).toBeGreaterThan(3);
    expect(page.days[0].entries?.every((e) => e.at <= NOW)).toBe(true);
    expect(page.days[1].entries).toBeUndefined();
    expect(page.more).toBe(true);
  });

  it("pages back seven days at a time to the end of the sample", async () => {
    let s = initial(dayKey(NOW));
    let pages = 0;
    for (let cursor = undefined as string | undefined; ; cursor = nextCursor(s)) {
      const page = await source.list(cursor);
      s = withPage(s, page.days, page.more);
      pages++;
      if (!page.more) break;
    }
    expect(pages).toBe(SAMPLE_DAYS / PAGE_DAYS);
    expect(s.days).toHaveLength(SAMPLE_DAYS);
    expect(new Set(s.days.map((d) => d.day)).size).toBe(SAMPLE_DAYS);
  });

  it("hands over a day's entries when asked, newest first, matching its count", async () => {
    const { days } = await source.list();
    const d = days[1];
    const { entries } = await source.day(d.day);
    expect(entries).toHaveLength(d.count);
    expect(entries.map((e) => e.at)).toEqual([...entries.map((e) => e.at)].sort((a, b) => b - a));
    const s = withDayEntries(withPage(initial(dayKey(NOW)), days, true), d.day, entries, false);
    expect(s.days[1].entries).toHaveLength(d.count);
  });

  it("names the day only in Today's summary", async () => {
    const all = [];
    for (let before: string | undefined; ; ) {
      const page = await source.list(before);
      all.push(...page.days);
      if (!page.more) break;
      before = page.days.at(-1)?.day;
    }
    const withWords = all.filter((d) => d.summary);
    expect(withWords.length).toBeGreaterThan(10);
    expect(all[0].summary?.startsWith("Today I ")).toBe(true);
    expect(all.slice(1).every((d) => !d.summary?.startsWith("Today"))).toBe(true);
    expect(all.every((d) => (d.summary ?? "").length <= 90)).toBe(true);
  });

  it("never tells of a thing the day's rows do not show", async () => {
    const told: [RegExp, string][] = [
      [/booked your flight/, "task.finished"],
      [/emailed their office/, "connector.sent"],
      [/ran your morning brief/, "routine.fired"],
      [/put dinner at Bar Alto/, "connector.event"],
      [/stopped watching/, "task.stopped"],
      [/shared the Lisbon plan/, "connector.shared"],
      [/couldn’t get the headphones/, "task.failed"],
    ];
    let checked = 0;
    for (let before: string | undefined; ; ) {
      const page = await source.list(before);
      for (const d of page.days) {
        if (!d.summary) continue;
        const kinds = new Set((d.entries ?? (await source.day(d.day)).entries).map((e) => e.kind));
        for (const [words, kind] of told) {
          if (words.test(d.summary)) {
            expect(kinds.has(kind as never), `${d.day}: ${d.summary} / ${kind}`).toBe(true);
            checked++;
          }
        }
      }
      if (!page.more) break;
      before = page.days.at(-1)?.day;
    }
    expect(checked).toBeGreaterThan(15);
  });

  it("lets a routine's row open its run, and a skipped one open nothing", async () => {
    const all = [];
    for (let ago = 0; ago < SAMPLE_DAYS; ago++) all.push(...(await source.day(dayKey(NOW - ago * 86_400_000))).entries);
    const fired = all.filter((e) => e.kind === "routine.fired");
    const skipped = all.filter((e) => e.kind === "routine.skipped");
    expect(fired.length).toBeGreaterThan(0);
    expect(skipped.length).toBeGreaterThan(0);
    for (const e of fired) expect((await source.run(e.ref?.run ?? "")).title).toBe("the morning brief");
    expect(skipped.every((e) => e.ref?.run === undefined)).toBe(true);
  });

  it("covers every kind, each with words that fit", async () => {
    const seen = new Set<string>();
    const all = [];
    for (let before: string | undefined; ; ) {
      const page = await source.list(before);
      for (const d of page.days) all.push(...(await source.day(d.day)).entries);
      if (!page.more) break;
      before = page.days.at(-1)?.day;
    }
    for (const e of all) {
      seen.add(e.kind);
      expect(entryWords(e).title.length).toBeLessThanOrEqual(TITLE_MAX);
    }
    expect([...seen].sort()).toEqual([...JOURNAL_KINDS].sort());
  });
});
