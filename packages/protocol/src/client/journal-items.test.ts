// The Journal's items and period summaries (rules 1046 to 1050, from `JOURNAL_ITEMS_MINOR`): the keys of a period, the item and summary shapes, the five frames
// and their minor, and that the longest page fits a frame.
import { describe, expect, it } from "vitest";
import { utf8Length } from "../json.ts";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError } from "./codec.ts";
import { CODEC_MINOR, forMinor, frameMinor, MAX_FRAME_BYTES, type ServerFrame } from "./frames.ts";
import {
  clampLine,
  dayCountSchema,
  groupOf,
  ITEM_ID,
  isLine,
  isPeriodKey,
  JOURNAL_ITEMS_MINOR,
  type JournalItemWire,
  journalItemSchema,
  MAX_DAY_APPS,
  MAX_ITEM_ASK,
  MAX_ITEM_DONE,
  MAX_ITEM_LABEL,
  MAX_ITEMS_PAGE,
  MAX_LIVE_LINE,
  MAX_LIVE_LINES,
  MAX_PERIOD_BULLET,
  MAX_PERIOD_BULLETS,
  MAX_PERIOD_DAYS,
  MAX_PERIOD_HEADLINE,
  MAX_PERIOD_OPEN,
  type PeriodSummaryWire,
  periodPartSchema,
  periodSummarySchema,
} from "./journal-items.ts";

const DAY = "2026-11-04";
const item: JournalItemWire = { id: "i7", day: DAY, at: 1_793_000_000_000, updatedAt: 1_793_000_100_000, ask: "Book a dentist", state: "done", n: 1 };
const summary: PeriodSummaryWire = {
  kind: "day",
  key: DAY,
  headline: "Dentist booked",
  bullets: ["Booked Dr Lee for Friday"],
  stillOpen: [],
  at: 1_793_100_000_000,
};

describe("the Journal's items", () => {
  it("are minor 235, the codec's highest", () => {
    expect(JOURNAL_ITEMS_MINOR).toBe(235);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(JOURNAL_ITEMS_MINOR);
  });

  it("name a period by a day, a Monday, a month or a year", () => {
    expect(isPeriodKey("day", "2026-11-04")).toBe(true);
    expect(isPeriodKey("day", "2026-02-30")).toBe(false);
    expect(isPeriodKey("week", "2026-11-02")).toBe(true);
    expect(isPeriodKey("week", "2026-11-03")).toBe(false);
    expect(isPeriodKey("month", "2026-11")).toBe(true);
    expect(isPeriodKey("month", "2026-13")).toBe(false);
    expect(isPeriodKey("year", "2026")).toBe(true);
    expect(isPeriodKey("year", "26")).toBe(false);
  });

  it("have ids from i1 and lines of one line of words", () => {
    expect(ITEM_ID.test("i1")).toBe(true);
    expect(ITEM_ID.test("i0")).toBe(false);
    expect(ITEM_ID.test("j1")).toBe(false);
    expect(isLine("Booked it", 20)).toBe(true);
    expect(isLine("two\nlines", 20)).toBe(false);
    expect(isLine(" padded", 20)).toBe(false);
    expect(isLine("", 20)).toBe(false);
    expect(isLine("x".repeat(21), 20)).toBe(false);
    expect(clampLine("  a \n b\t c  ", 20)).toBe("a b c");
    expect(clampLine("x".repeat(30), 10)).toBe("x".repeat(10));
    expect(clampLine(" \n ", 10)).toBeUndefined();
  });

  it("read an item and refuse one made wrong", () => {
    expect(journalItemSchema.safeParse(item).success).toBe(true);
    expect(
      journalItemSchema.safeParse({ ...item, source: { app: "remote", by: "app", computer: "c-1", session: "s-1" }, label: "sylo-cloud", done: "Merged" })
        .success,
    ).toBe(true);
    expect(journalItemSchema.safeParse({ ...item, updatedAt: item.at - 1 }).success).toBe(false);
    expect(journalItemSchema.safeParse({ ...item, state: "started" }).success).toBe(false);
    expect(journalItemSchema.safeParse({ ...item, n: 0 }).success).toBe(false);
    expect(journalItemSchema.safeParse({ ...item, unit: "chat:main" }).success).toBe(false);
    expect(journalItemSchema.safeParse({ ...item, ask: "a\nb" }).success).toBe(false);
    expect(journalItemSchema.safeParse({ ...item, done: "" }).success).toBe(false);
  });

  it("read a summary of a period whose key fits its kind", () => {
    expect(periodSummarySchema.safeParse(summary).success).toBe(true);
    expect(periodSummarySchema.safeParse({ ...summary, stale: true }).success).toBe(true);
    expect(periodSummarySchema.safeParse({ ...summary, stale: false }).success).toBe(false);
    expect(periodSummarySchema.safeParse({ ...summary, kind: "week" }).success).toBe(false);
    expect(periodSummarySchema.safeParse({ ...summary, kind: "week", key: "2026-11-02" }).success).toBe(true);
    expect(periodSummarySchema.safeParse({ ...summary, bullets: Array.from({ length: MAX_PERIOD_BULLETS + 1 }, () => "x") }).success).toBe(false);
  });

  it("group a source for counting", () => {
    expect(groupOf(undefined)).toBe("chat");
    expect(groupOf("remote")).toBe("remote");
    expect(groupOf("a-notes")).toBe("app");
  });
});

describe("the five frames", () => {
  const frames: { readonly from: "client" | "server"; readonly frame: Record<string, unknown> }[] = [
    { from: "client", frame: { type: "journal_items_get", opId: "o1", day: DAY } },
    { from: "client", frame: { type: "journal_items_get", opId: "o1", day: DAY, after: 7 } },
    { from: "client", frame: { type: "journal_period_get", opId: "o2", kind: "week", key: "2026-11-02" } },
    { from: "server", frame: { type: "journal_items", opId: "o1", day: DAY, items: [item], more: false } },
    {
      from: "server",
      frame: {
        type: "journal_items",
        opId: "o1",
        day: DAY,
        items: [item],
        more: false,
        summary,
        live: [{ group: "tasks", line: "Looking for hotels", since: 1_793_000_000_000, source: { app: "tasks", by: "person", run: "run-1" } }],
      },
    },
    {
      from: "server",
      frame: {
        type: "journal_period",
        opId: "o2",
        kind: "week",
        key: "2026-11-02",
        state: "ready",
        summary: { ...summary, kind: "week", key: "2026-11-02" },
        days: [{ day: DAY, count: 3, groups: { chat: 1, app: 2 }, apps: { "a-recipes": 1, "a-notes": 1 } }],
        parts: [{ kind: "day", key: DAY, headline: "Dentist booked", count: 3 }],
      },
    },
    { from: "server", frame: { type: "journal_period", opId: "o2", kind: "month", key: "2026-11", state: "none", days: [], parts: [] } },
    { from: "server", frame: { type: "journal_changed", days: [DAY], periods: [{ kind: "week", key: "2026-11-02" }] } },
  ];

  for (const { from, frame } of frames) {
    it(`round-trips ${from} ${String(frame.type)}${"summary" in frame ? " with a summary" : ""}`, () => {
      if (from === "client") {
        expect(decodeClientFrame(encodeClientFrame(frame as never))).toEqual({ ok: true, frame });
      } else {
        expect(decodeServerFrame(encodeServerFrame(frame as ServerFrame, JOURNAL_ITEMS_MINOR))).toEqual({ ok: true, frame });
      }
    });
  }

  it("are told from minor 235 and no lower", () => {
    for (const type of ["journal_items_get", "journal_period_get", "journal_items", "journal_period", "journal_changed"]) {
      expect(frameMinor({ type })).toBe(JOURNAL_ITEMS_MINOR);
    }
    const changed: ServerFrame = { type: "journal_changed", days: [DAY], periods: [] };
    expect(forMinor(changed, JOURNAL_ITEMS_MINOR)).toEqual(changed);
    expect(() => encodeServerFrame(changed, JOURNAL_ITEMS_MINOR - 1)).toThrow(FrameError);
  });

  it("are refused when a day or a period is not one", () => {
    expect(decodeClientFrame(JSON.stringify({ type: "journal_items_get", opId: "o1", day: "2026-02-30" })).ok).toBe(false);
    expect(decodeClientFrame(JSON.stringify({ type: "journal_period_get", opId: "o1", kind: "day", key: DAY })).ok).toBe(false);
    expect(decodeClientFrame(JSON.stringify({ type: "journal_period_get", opId: "o1", kind: "week", key: "2026-11-03" })).ok).toBe(false);
    expect(decodeServerFrame(JSON.stringify({ type: "journal_items", opId: "o1", day: DAY, items: [{ ...item, day: "2026-11-03" }], more: false })).ok).toBe(
      false,
    );
    expect(
      decodeServerFrame(JSON.stringify({ type: "journal_period", opId: "o1", kind: "week", key: "2026-11-02", state: "ready", days: [], parts: [] })).ok,
    ).toBe(false);
    expect(
      decodeServerFrame(
        JSON.stringify({
          type: "journal_period",
          opId: "o1",
          kind: "week",
          key: "2026-11-02",
          state: "none",
          summary: { ...summary, kind: "week", key: "2026-11-02" },
          days: [],
          parts: [],
        }),
      ).ok,
    ).toBe(false);
  });

  it("count a day by hub app, within the app group, and refuse an app that is not a hub app's", () => {
    const period = ([each]: readonly unknown[]) => dayCountSchema.safeParse(each).success;
    const day = { day: DAY, count: 3, groups: { chat: 1, app: 2 } };
    expect(period([{ ...day, apps: { "a-notes": 2 } }])).toBe(true);
    expect(period([{ ...day, apps: { "a-notes": 1, "a-recipes": 1 } }])).toBe(true);
    expect(period([day])).toBe(true);
    expect(period([{ ...day, apps: { notes: 2 } }])).toBe(false);
    expect(period([{ ...day, apps: { remote: 2 } }])).toBe(false);
    expect(period([{ ...day, apps: { "a-notes": 3 } }])).toBe(false);
    expect(period([{ ...day, apps: { "a-notes": 0 } }])).toBe(false);
    const part = { kind: "day", key: DAY, count: 3 };
    expect(periodPartSchema.safeParse({ ...part, groups: day.groups, apps: { "a-notes": 2 } }).success).toBe(true);
    expect(periodPartSchema.safeParse({ ...part, groups: day.groups, apps: { "a-notes": 3 } }).success).toBe(false);
    const many = Object.fromEntries(Array.from({ length: MAX_DAY_APPS + 1 }, (_, app) => [`a-app${app}`, 1]));
    expect(period([{ day: DAY, count: 9, groups: { app: 9 }, apps: many }])).toBe(false);
  });

  it("fit a frame at their longest: a page of the longest items, the longest summary and every live line, in four-byte characters", () => {
    const wide = (cp: number): string => "\u{1F600}".repeat(cp);
    const longest: JournalItemWire = {
      id: "i999999999999999",
      day: DAY,
      at: 9_999_999_999_999,
      updatedAt: 9_999_999_999_999,
      label: wide(MAX_ITEM_LABEL),
      ask: wide(MAX_ITEM_ASK),
      done: wide(MAX_ITEM_DONE),
      state: "in_progress",
      n: 1_000_000,
      source: { app: "remote", by: "app", thread: "t".repeat(64), run: "r".repeat(64), computer: "c".repeat(64), session: "s".repeat(64) },
    };
    const day: PeriodSummaryWire = {
      kind: "day",
      key: DAY,
      headline: wide(MAX_PERIOD_HEADLINE),
      bullets: Array.from({ length: MAX_PERIOD_BULLETS }, () => wide(MAX_PERIOD_BULLET)),
      stillOpen: Array.from({ length: MAX_PERIOD_OPEN }, () => wide(MAX_PERIOD_BULLET)),
      at: 9_999_999_999_999,
      stale: true,
    };
    const frame: ServerFrame = {
      type: "journal_items",
      opId: "o".repeat(64),
      day: DAY,
      items: Array.from({ length: MAX_ITEMS_PAGE }, () => longest),
      more: true,
      summary: day,
      live: Array.from({ length: MAX_LIVE_LINES }, () => ({
        group: "app" as const,
        line: wide(MAX_LIVE_LINE),
        since: 9_999_999_999_999,
        source: { app: "a-notes" as const, by: "app" as const, session: "s".repeat(64), action: "a".repeat(48) },
      })),
    };
    const text = encodeServerFrame(frame, JOURNAL_ITEMS_MINOR);
    expect(utf8Length(text)).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    expect(decodeServerFrame(text)).toEqual({ ok: true, frame });
  });

  it("fit a frame when a year lists every day and month, in the longest words", () => {
    const frame: ServerFrame = {
      type: "journal_period",
      opId: "o".repeat(64),
      kind: "year",
      key: "2026",
      state: "ready",
      summary: {
        kind: "year",
        key: "2026",
        headline: "\u{1F600}".repeat(MAX_PERIOD_HEADLINE),
        bullets: Array.from({ length: MAX_PERIOD_BULLETS }, () => "\u{1F600}".repeat(MAX_PERIOD_BULLET)),
        stillOpen: Array.from({ length: MAX_PERIOD_OPEN }, () => "\u{1F600}".repeat(MAX_PERIOD_BULLET)),
        at: 9_999_999_999_999,
        stale: true,
      },
      days: Array.from({ length: MAX_PERIOD_DAYS }, (_, index) => ({
        day: new Date(Date.UTC(2026, 0, 1 + (index % 365))).toISOString().slice(0, 10),
        count: 120,
        groups: { chat: 120, tasks: 120, routine: 120, remote: 120, import: 120, call: 120, app: 120 },
      })),
      parts: Array.from({ length: 12 }, (_, index) => ({
        kind: "month" as const,
        key: `2026-${String(index + 1).padStart(2, "0")}`,
        headline: "\u{1F600}".repeat(MAX_PERIOD_HEADLINE),
        count: 9999,
        groups: { chat: 1000, tasks: 1000, routine: 1000, remote: 1000, import: 1000, call: 1000, app: 3999 },
        apps: Object.fromEntries(Array.from({ length: MAX_DAY_APPS }, (_unused, slot) => [`a-${String(slot).repeat(46)}`, 999])),
      })),
    };
    expect(utf8Length(encodeServerFrame(frame, JOURNAL_ITEMS_MINOR))).toBeLessThanOrEqual(MAX_FRAME_BYTES);
  });
});
