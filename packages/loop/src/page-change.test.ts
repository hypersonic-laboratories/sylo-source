// When a written page is written again: the material-change rule, without a model. Each case is one the nightly pass met in the month backtest.
import { describe, expect, it } from "vitest";
import { type ChangeNote, isMaterial, PAGE_GROWTH, PAGE_STALE_MS } from "./page-change.ts";

const DAY = 24 * 60 * 60_000;
const WRITTEN = 100 * DAY;

function note(id: number, over: Partial<ChangeNote> = {}): ChangeNote {
  return { id, at: WRITTEN - 10 * DAY, ...over };
}

/** A page citing notes 1..count, written at WRITTEN. */
function citing(count: number): { article: string; at: number; notes: ChangeNote[] } {
  const ids = Array.from({ length: count }, (_, at) => at + 1);
  return { article: ids.map((id) => `Fact ${id}.[^n${id}]`).join(" "), at: WRITTEN, notes: ids.map((id) => note(id)) };
}

function material(
  page: { article: string; at: number },
  notes: readonly ChangeNote[],
  now: number,
  kept: readonly ChangeNote[] = notes,
  linked = 0,
  since?: number,
  group: ReadonlySet<number> = new Set(kept.map((each) => each.id)),
): boolean {
  const by = new Map(kept.map((each) => [each.id, each]));
  return isMaterial({ page, notes, note: (id) => by.get(id), now, group, linked, ...(since === undefined ? {} : { since }) });
}

describe("a page written again only when what it says would change", () => {
  it("leaves a page whose facts only moved by a repeat", () => {
    const page = citing(40);
    // a repeat moves seen and lastSeen, never `changed`: the notes are as the page was written from
    expect(material(page, page.notes, WRITTEN + DAY)).toBe(false);
  });

  it("waits for the growth bar: one new fact on forty cited is not enough, ten are", () => {
    const page = citing(40);
    const fresh = (count: number): ChangeNote[] => Array.from({ length: count }, (_, at) => note(1000 + at, { at: WRITTEN + DAY }));
    expect(PAGE_GROWTH).toBe(0.25);
    expect(material(page, [...page.notes, ...fresh(1)], WRITTEN + 2 * DAY)).toBe(false);
    expect(material(page, [...page.notes, ...fresh(9)], WRITTEN + 2 * DAY)).toBe(false);
    expect(material(page, [...page.notes, ...fresh(10)], WRITTEN + 2 * DAY)).toBe(true);
  });

  it("writes a small page for a single new fact", () => {
    const page = citing(2);
    expect(material(page, [...page.notes, note(50, { at: WRITTEN + 1 })], WRITTEN + 2)).toBe(true);
  });

  it("writes a page again once a cited fact is reworded after the page", () => {
    const page = citing(40);
    const reworded = page.notes.map((each) => (each.id === 7 ? { ...each, changed: WRITTEN + DAY } : each));
    expect(material(page, reworded, WRITTEN + DAY)).toBe(true);
    // a rewording before the page was written is already in the page
    const earlier = page.notes.map((each) => (each.id === 7 ? { ...each, changed: WRITTEN - DAY } : each));
    expect(material(page, earlier, WRITTEN + DAY)).toBe(false);
  });

  it("writes a page again once a fact it would be written from, though no sentence cites it now, is reworded", () => {
    const page = citing(3);
    const extra = note(9, { changed: WRITTEN + DAY });
    expect(material(page, [...page.notes, extra], WRITTEN + DAY, [...page.notes, extra], 0, 9)).toBe(true);
    expect(material(page, [...page.notes, { ...extra, changed: WRITTEN - DAY }], WRITTEN + DAY, undefined, 0, 9)).toBe(false);
  });

  it("writes a page again the same night a cited fact is outdated, forgotten or hidden", () => {
    const page = citing(40);
    const kept = (swap: ChangeNote | undefined): ChangeNote[] => {
      const others = page.notes.filter((each) => each.id !== 7);
      return swap === undefined ? others : [...others, swap];
    };
    expect(material(page, kept(note(7, { faded: true, merged: "newer" })), WRITTEN + DAY)).toBe(true);
    expect(material(page, kept(note(7, { faded: true })), WRITTEN + DAY)).toBe(true);
    expect(material(page, kept(undefined), WRITTEN + DAY)).toBe(true);
    expect(material(page, kept(note(7, { sensitive: true })), WRITTEN + DAY)).toBe(true);
  });

  it("leaves a page whose cited fact was folded into one that is kept", () => {
    const page = citing(40);
    const folded = page.notes.map((each) => (each.id === 7 ? { ...each, faded: true as const, merged: "same" } : each));
    const into = page.notes.map((each) => (each.id === 7 ? { ...each, faded: true as const, merged: "into" } : each));
    const combined = note(900, { at: WRITTEN + DAY, combined: true });
    expect(material(page, [...folded, combined], WRITTEN + DAY, [...folded, combined])).toBe(false);
    expect(material(page, [...into, combined], WRITTEN + DAY, [...into, combined])).toBe(false);
  });

  it("writes a page once the oldest new fact is a week old, however few", () => {
    const page = citing(40);
    const one = [...page.notes, note(1000, { at: WRITTEN + DAY })];
    expect(material(page, one, WRITTEN + DAY + PAGE_STALE_MS - 1)).toBe(false);
    expect(material(page, one, WRITTEN + DAY + PAGE_STALE_MS)).toBe(true);
    // 8 days
    expect(material(page, one, WRITTEN + 9 * DAY)).toBe(true);
  });

  it("counts a link a page would carry as one new fact, not as a reason to write it all again", () => {
    const page = citing(40);
    expect(material(page, page.notes, WRITTEN + DAY, page.notes, 1)).toBe(false);
    expect(material(page, page.notes, WRITTEN + DAY, page.notes, 10)).toBe(true);
    // facts and links add up
    const fresh = Array.from({ length: 6 }, (_, at) => note(1000 + at, { at: WRITTEN + DAY }));
    expect(material(page, [...page.notes, ...fresh], WRITTEN + 2 * DAY, [...page.notes, ...fresh], 4)).toBe(true);
    // and a link alone waits at most a week from the write
    expect(material(page, page.notes, WRITTEN + PAGE_STALE_MS - 1, page.notes, 1)).toBe(false);
    expect(material(page, page.notes, WRITTEN + PAGE_STALE_MS, page.notes, 1)).toBe(true);
  });

  it("counts a fact kept after the highest the page was written from, whatever its clock says", () => {
    const page = citing(2);
    // kept while the page was being written: its time is before the write, its number after the facts the page read
    const during = note(3, { at: WRITTEN - 5 });
    expect(material(page, [...page.notes, during], WRITTEN + DAY)).toBe(false);
    expect(material(page, [...page.notes, during], WRITTEN + DAY, [...page.notes, during], 0, 2)).toBe(true);
    // and a fact the page read but did not cite is no news
    expect(material(page, [...page.notes, note(2, { at: WRITTEN - 5 })], WRITTEN + DAY, undefined, 0, 2)).toBe(false);
  });

  it("does not count a fact that only combines others, or one already archived, as news", () => {
    const page = citing(40);
    const news = [...page.notes, note(1000, { at: WRITTEN + DAY, combined: true }), note(1001, { at: WRITTEN + DAY, faded: true })];
    expect(material(page, news, WRITTEN + 30 * DAY)).toBe(false);
  });

  it("writes a page again once a fact it cites is no longer one of its subject's (left out, kept apart, re-weighed, re-filed), and not for one folded into another", () => {
    const page = citing(40);
    const group = (without: number): ReadonlySet<number> => new Set(page.notes.map((each) => each.id).filter((id) => id !== without));
    // still stored, no longer the subject's: election no longer hands it to any writer, so the page must stop saying it
    expect(material(page, page.notes, WRITTEN + DAY, page.notes, 0, undefined, group(7))).toBe(true);
    // the whole group, not the writer's ranked subset, decides: a fact outside the writer's budget but still the subject's changes nothing
    expect(material(page, page.notes.slice(0, 20), WRITTEN + DAY, page.notes)).toBe(false);
    // folded into a kept fact (`same`): the content is held, nothing to cut
    const folded: ChangeNote[] = page.notes.map((each) => (each.id === 7 ? { ...each, faded: true as const, merged: "same" } : each));
    expect(material(page, folded, WRITTEN + DAY, folded, 0, undefined, group(7))).toBe(false);
  });
});
