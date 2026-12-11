// The Journal's reads on the wire, in workerd, over a plaintext store: each question gets exactly one answer on its own connection, in the order of rule
// 324 (no keys, the minute's ops, whether there is such a day), a past day with nothing is unknown while today always answers, the first page of today
// carries what is going now, a page is bounded and continues from its last item, and a period that was never made is asked for and says so.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { LiveLine, PeriodState } from "@sylo/protocol/client/journal-items";
import { MAX_ITEMS_PAGE } from "@sylo/protocol/client/journal-items";
import { describe, expect, it } from "vitest";
import { JournalItemsWire } from "./journal-items-wire.ts";
import { Allowance } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

const NOW = Date.UTC(2026, 9, 15, 12, 0);
const TODAY = "2026-10-15";

interface Rig {
  readonly wire: JournalItemsWire;
  readonly store: PlainStore;
  readonly sent: ServerFrame[];
  readonly flags: {
    ready: boolean;
    opened: number;
    rekeys: number;
    state: PeriodState;
    live: LiveLine[];
    ops: Allowance;
    asked: string[];
    failures: unknown[];
    logged: string[];
  };
  readonly day: (day: string, after?: number) => Promise<ServerFrame>;
  readonly period: (kind: "week" | "month" | "year", key: string) => Promise<ServerFrame>;
}

async function withWire<T>(name: string, run: (rig: Rig) => Promise<T>, limit = 100): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const sent: ServerFrame[] = [];
    const flags: Rig["flags"] = { ready: true, opened: 0, rekeys: 0, state: "none", live: [], ops: new Allowance(limit), asked: [], failures: [], logged: [] };
    const wire = new JournalItemsWire({
      items: store.journalItems,
      desk: {
        liveLines: async () => flags.live,
        opened: () => {
          flags.opened += 1;
        },
        request: async (ref) => {
          flags.asked.push(`${ref.kind}:${ref.key}`);
          return flags.state;
        },
      },
      dayOf: async (at) => new Date(at).toISOString().slice(0, 10),
      now: () => NOW,
      ready: () => flags.ready,
      get ops() {
        return flags.ops;
      },
      sendTo: (_socket, frame) => sent.push(frame),
      rekey: () => {
        flags.rekeys += 1;
      },
      failed: (error) => flags.failures.push(error),
      log: (event, fields) => flags.logged.push(JSON.stringify({ event, ...fields })),
    });
    const last = () => {
      const frame = sent.at(-1);
      if (frame === undefined) {
        throw new Error("nothing was sent");
      }
      return frame;
    };
    const rig: Rig = {
      wire,
      store,
      sent,
      flags,
      day: async (day, after) => {
        await wire.day({} as WebSocket, { type: "journal_items_get", opId: "o1", day, ...(after === undefined ? {} : { after }) });
        return last();
      },
      period: async (kind, key) => {
        await wire.period({} as WebSocket, { type: "journal_period_get", opId: "o2", kind, key });
        return last();
      },
    };
    return run(rig);
  });
}

async function add(rig: Rig, day: string, count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await rig.store.journalItems.add({
      unit: `chat:u-${day}-${index}`,
      day,
      at: Date.parse(`${day}T10:00:00Z`) + index * 60_000,
      scope: "unit",
      ask: `Errand ${index}`,
      done: "Done",
      state: "done",
      n: 1,
      source: { app: "chat", by: "person" },
      // what a unit's item keeps beside its words (sealed with it, never sent): the wire's strict item refuses a page that carries any of it
      from: [`chat:u-${day}-${index}`],
      reads: [{ unit: `chat:u-${day}-${index}`, lo: index + 1, hi: index + 2 }],
    });
  }
}

describe("a day's items", () => {
  it("answers with the items oldest first, tells the desk the Journal was opened, and strips what the device must not see", async () => {
    await withWire("jw-day", async (rig) => {
      await add(rig, "2026-10-13", 3);
      const frame = await rig.day("2026-10-13");
      expect(frame).toMatchObject({ type: "journal_items", opId: "o1", day: "2026-10-13", more: false });
      const items = (frame as { items: { ask: string }[] }).items;
      expect(items.map((each) => each.ask)).toEqual(["Errand 0", "Errand 1", "Errand 2"]);
      expect(JSON.stringify(items)).not.toContain("chat:u-");
      expect(JSON.stringify(items)).not.toContain("reads");
      expect(rig.flags.opened).toBe(1);
    });
  });

  it("leaves out one item that does not fit the wire and says so, and answers the rest of the day", async () => {
    await withWire("jw-bad-item", async (rig) => {
      await add(rig, "2026-10-13", 3);
      // a stored item no longer fits the wire's shape (a word cut wrong, a field a later version made): it costs that row, never the day
      const real = rig.store.journalItems.forDay.bind(rig.store.journalItems);
      rig.store.journalItems.forDay = async (...args) => {
        const page = await real(...args);
        return { ...page, items: page.items.map((each) => (each.ask === "Errand 1" ? { ...each, ask: "x".repeat(500) } : each)) };
      };
      const frame = await rig.day("2026-10-13");
      expect(frame).toMatchObject({ type: "journal_items", day: "2026-10-13" });
      expect((frame as { items: { ask: string }[] }).items.map((each) => each.ask)).toEqual(["Errand 0", "Errand 2"]);
      // reported once, so the cause is found, and the log holds a count and a code and none of the words
      expect(rig.flags.failures).toHaveLength(1);
      expect(rig.flags.logged.join("\n")).toContain('"outcome":"dropped"');
      expect(rig.flags.logged.join("\n")).not.toContain("xxxx");
    });
  });

  it("leaves out one line of what is going that does not fit, and shows the others", async () => {
    await withWire("jw-bad-live", async (rig) => {
      rig.flags.live = [
        { group: "chat", line: "Sorting the inbox", since: NOW },
        { group: "chat", line: "y".repeat(500), since: NOW },
      ];
      const frame = (await rig.day(TODAY)) as { live?: { line: string }[] };
      expect(frame.live?.map((each) => each.line)).toEqual(["Sorting the inbox"]);
      expect(rig.flags.failures).toHaveLength(1);
    });
  });

  it("asks for a past day's summary to be made when it is missing or stale, however old the day, and for no other", async () => {
    await withWire("jw-old-day", async (rig) => {
      // far older than the alarm's two weeks of look-back: only a look at the day can ask for it
      await add(rig, "2026-08-02", 3);
      await rig.day("2026-08-02");
      expect(rig.flags.asked).toEqual(["day:2026-08-02"]);
      // a day with a current summary is not asked for, nor is a later page, nor today
      await rig.store.journalItems.setPeriod({ kind: "day", key: "2026-08-02", headline: "A day", bullets: ["x"], stillOpen: [], at: NOW }, NOW);
      await rig.day("2026-08-02");
      expect(rig.flags.asked).toEqual(["day:2026-08-02"]);
      await add(rig, "2026-08-02", 1);
      await rig.day("2026-08-02");
      expect(rig.flags.asked).toEqual(["day:2026-08-02", "day:2026-08-02"]);
      await rig.day("2026-08-02", 2);
      await rig.day(TODAY);
      expect(rig.flags.asked).toHaveLength(2);
    });
  });

  it("pages: a page is bounded, says there is more, and the next continues after its last item with no second open", async () => {
    await withWire("jw-page", async (rig) => {
      await add(rig, "2026-10-13", MAX_ITEMS_PAGE + 5);
      const first = (await rig.day("2026-10-13")) as { items: { seq?: number; id: string }[]; more: boolean };
      expect(first.items).toHaveLength(MAX_ITEMS_PAGE);
      expect(first.more).toBe(true);
      const after = Number(first.items.at(-1)?.id.slice(1));
      const second = (await rig.day("2026-10-13", after)) as { items: unknown[]; more: boolean };
      expect(second.items).toHaveLength(5);
      expect(second.more).toBe(false);
      expect(rig.flags.opened).toBe(1);
    });
  });

  it("is unknown for a past day with nothing, and today answers with what is going now on its first page only", async () => {
    await withWire("jw-today", async (rig) => {
      expect(await rig.day("2026-10-01")).toMatchObject({ type: "journal_result", code: "unknown" });
      rig.flags.live = [{ group: "chat", line: "Sorting the inbox", since: NOW - 60_000 }];
      expect(await rig.day(TODAY)).toMatchObject({ type: "journal_items", items: [], live: [{ line: "Sorting the inbox" }] });
      await add(rig, TODAY, 2);
      const page = (await rig.day(TODAY, 1)) as { live?: unknown };
      expect(page.live).toBeUndefined();
    });
  });

  it("carries the day's summary, and says when it is stale", async () => {
    await withWire("jw-summary", async (rig) => {
      await add(rig, "2026-10-13", 3);
      await rig.store.journalItems.setPeriod(
        { kind: "day", key: "2026-10-13", ...{ headline: "A quiet day", bullets: ["One thing"], stillOpen: [] }, at: NOW },
        NOW,
      );
      const fresh = (await rig.day("2026-10-13")) as { summary?: { headline: string; stale?: boolean } };
      expect(fresh.summary).toMatchObject({ headline: "A quiet day" });
      expect(fresh.summary?.stale).toBeUndefined();
      await add(rig, "2026-10-13", 1);
      expect(await rig.day("2026-10-13")).toMatchObject({ summary: { stale: true } });
    });
  });
});

describe("a read's refusals", () => {
  it("is no_keys without the keys, asks the devices for a session, and reads nothing", async () => {
    await withWire("jw-keys", async (rig) => {
      await add(rig, "2026-10-13", 1);
      rig.flags.ready = false;
      expect(await rig.day("2026-10-13")).toMatchObject({ type: "journal_result", opId: "o1", code: "no_keys" });
      expect(await rig.period("week", "2026-10-12")).toMatchObject({ type: "journal_result", opId: "o2", code: "no_keys" });
      expect(rig.flags.rekeys).toBe(2);
      expect(rig.flags.opened).toBe(0);
    });
  });

  it("is busy past the minute's ops", async () => {
    await withWire(
      "jw-busy",
      async (rig) => {
        await add(rig, "2026-10-13", 1);
        expect(await rig.day("2026-10-13")).toMatchObject({ type: "journal_items" });
        expect(await rig.day("2026-10-13")).toMatchObject({ type: "journal_result", code: "busy" });
        expect(rig.sent).toHaveLength(2);
      },
      1,
    );
  });
});

describe("a period", () => {
  it("lists its days with counts and the parts below it, with the headline of each part that has a summary", async () => {
    await withWire("jw-period", async (rig) => {
      await add(rig, "2026-10-05", 2);
      await add(rig, "2026-10-07", 1);
      await rig.store.journalItems.setPeriod({ kind: "day", key: "2026-10-05", ...{ headline: "Two errands", bullets: [], stillOpen: [] }, at: NOW }, NOW);
      rig.flags.state = "ready";
      await rig.store.journalItems.setPeriod(
        { kind: "week", key: "2026-10-05", ...{ headline: "A good week", bullets: ["Gate"], stillOpen: [] }, at: NOW },
        NOW,
      );
      const frame = (await rig.period("week", "2026-10-05")) as {
        state: string;
        summary?: { headline: string };
        days: { day: string; count: number }[];
        parts: { key: string; count: number; headline?: string }[];
      };
      expect(frame).toMatchObject({
        type: "journal_period",
        opId: "o2",
        kind: "week",
        key: "2026-10-05",
        state: "ready",
        summary: { headline: "A good week" },
      });
      expect(frame.days.map((each) => `${each.day}:${each.count}`)).toEqual(["2026-10-05:2", "2026-10-07:1"]);
      expect(frame.parts).toHaveLength(7);
      expect(frame.parts.find((each) => each.key === "2026-10-05")).toMatchObject({ count: 2, headline: "Two errands" });
      expect(frame.parts.find((each) => each.key === "2026-10-06")).toMatchObject({ count: 0 });
    });
  });

  it("counts each day and each part by group and by hub app, and a year says its apps in its months, not its days", async () => {
    await withWire("jw-apps", async (rig) => {
      await add(rig, "2026-10-05", 1);
      const app = (name: `a-${string}`, day: string, index: number) =>
        rig.store.journalItems.add({
          unit: `app:${name}-${day}-${index}`,
          day,
          at: Date.parse(`${day}T11:00:00Z`) + index * 60_000,
          scope: "own",
          ask: `Used ${name}`,
          state: "done",
          n: 1,
          source: { app: name, by: "app", session: `s-${index}`, action: "save" },
        });
      await app("a-notes", "2026-10-05", 0);
      await app("a-notes", "2026-10-05", 1);
      await app("a-recipes", "2026-10-07", 2);
      const week = (await rig.period("week", "2026-10-05")) as {
        days: { day: string; count: number; groups: Record<string, number>; apps?: Record<string, number> }[];
        parts: { key: string; count: number; groups?: Record<string, number>; apps?: Record<string, number> }[];
      };
      expect(week.days).toEqual([
        { day: "2026-10-05", count: 3, groups: { chat: 1, app: 2 }, apps: { "a-notes": 2 } },
        { day: "2026-10-07", count: 1, groups: { app: 1 }, apps: { "a-recipes": 1 } },
      ]);
      expect(week.parts.find((each) => each.key === "2026-10-05")).toMatchObject({ count: 3, groups: { chat: 1, app: 2 }, apps: { "a-notes": 2 } });
      const empty = week.parts.find((each) => each.key === "2026-10-06");
      expect(empty?.groups).toBeUndefined();
      expect(empty?.apps).toBeUndefined();
      const year = (await rig.period("year", "2026")) as typeof week;
      expect(year.days.every((each) => each.apps === undefined)).toBe(true);
      expect(year.days.map((each) => each.groups)).toEqual([{ chat: 1, app: 2 }, { app: 1 }]);
      expect(year.parts.find((each) => each.key === "2026-10")).toMatchObject({
        count: 4,
        groups: { chat: 1, app: 3 },
        apps: { "a-notes": 2, "a-recipes": 1 },
      });
    });
  });

  it("gives no summary and its state while a period is being made, held back, or has nothing", async () => {
    await withWire("jw-states", async (rig) => {
      await add(rig, "2026-10-05", 2);
      for (const state of ["making", "capped", "none"] as const) {
        rig.flags.state = state;
        const frame = (await rig.period("week", "2026-10-05")) as { state: string; summary?: unknown };
        expect(frame.state).toBe(state);
        expect(frame.summary).toBeUndefined();
      }
    });
  });
});
