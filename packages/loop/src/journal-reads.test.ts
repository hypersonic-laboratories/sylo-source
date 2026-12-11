import type { JournalMatch } from "@sylo/cli/context";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { describe, expect, test } from "vitest";
import { taskReadsChats } from "./history.ts";
import type { JournalItem, PeriodRecord } from "./journal-items-store.ts";
import { memoryJournalSource } from "./journal-memory.ts";
import { type JournalPolicy, type JournalRank, type JournalSourceOrGroup, journalBook, searchJournal, spanOfPeriod } from "./journal-reads.ts";

const signal = new AbortController().signal;
const T = Date.UTC(2026, 10, 3, 9, 0, 0);

const REMOTE: WorkSource = { app: "remote", by: "app", session: "s-1" };
const TASK: WorkSource = { app: "tasks", by: "sylo", run: "r-1" };
const HUB: WorkSource = { app: "a-booker", by: "app" };

function item(id: number, day: string, more: Partial<JournalItem> = {}): JournalItem {
  const at = Date.parse(`${day}T09:00:00Z`) + id * 60_000;
  return { id: `i${id}`, day, at, updatedAt: at, unit: `u${id}`, ask: `ask ${id}`, done: `done ${id}`, state: "done", n: 1, ...more };
}

function summary(kind: PeriodRecord["kind"], key: string, more: Partial<PeriodRecord> = {}): PeriodRecord {
  return { kind, key, headline: `Headline of ${key}`, bullets: ["One thing"], stillOpen: [], at: T, ...more };
}

interface Seen {
  readonly shown: JournalSourceOrGroup[][];
  sensitive: number;
  asked: string[];
}

function policyFor(over: Partial<JournalPolicy> = {}): { readonly policy: JournalPolicy; readonly seen: Seen } {
  const seen: Seen = { shown: [], sensitive: 0, asked: [] };
  const policy: JournalPolicy = {
    mayRead: (what) => {
      seen.asked.push(what);
      return true;
    },
    readsSensitive: () => true,
    sawSensitive: () => {
      seen.sensitive += 1;
    },
    details: async () => [],
    leaveOut: async () => [],
    appName: (id) => (id === "booker" ? "Booker" : undefined),
    shown: async (sources) => {
      seen.shown.push([...sources]);
    },
    ...over,
  };
  return { policy, seen };
}

const WORLD = [
  item(1, "2026-11-02", { ask: "find a hotel in Lisbon", done: "Shortlisted three hotels" }),
  item(2, "2026-11-02", { source: REMOTE, label: "sylo-app", ask: "fix the login redirect", done: "Fixed and merged" }),
  item(3, "2026-11-03", { source: TASK, ask: "watch flight prices", done: "Price fell to 212 euro", n: 4 }),
  item(4, "2026-11-03", { source: HUB, ask: "book a table for Friday", done: "Booked at 8" }),
  item(5, "2026-10-20", { ask: "plan the October budget", done: "Made a sheet" }),
];

function book(over: Partial<JournalPolicy> = {}, items: readonly JournalItem[] = WORLD, periods: PeriodRecord[] = []) {
  const { policy, seen } = policyFor(over);
  return { seen, policy, source: memoryJournalSource({ items, periods }), book: journalBook({ source: memoryJournalSource({ items, periods }), policy }) };
}

describe("journalBook.list", () => {
  test("lists the days' items newest first, each day's items newest first, and labels where each came from", async () => {
    const { book: held } = book();
    const listing = await held.list({ from: "2026-11-01", to: "2026-11-05", limit: 10, skip: 0 }, signal);
    expect(listing.items.map((each) => each.id)).toEqual(["i4", "i3", "i2", "i1"]);
    expect(listing.items.map((each) => each.app)).toEqual(["Booker", "Task", "Code", "Chat"]);
    expect(listing.more).toBe(false);
    expect(listing.items[1]).toMatchObject({ n: 4, source: { app: "tasks", run: "r-1" } });
    expect(listing.items[2]?.label).toBe("sylo-app");
  });

  test("pages with skip and limit and says when more follow", async () => {
    const { book: held } = book();
    const first = await held.list({ from: "2026-10-01", to: "2026-11-05", limit: 2, skip: 0 }, signal);
    expect(first.items.map((each) => each.id)).toEqual(["i4", "i3"]);
    expect(first.more).toBe(true);
    const last = await held.list({ from: "2026-10-01", to: "2026-11-05", limit: 2, skip: 4 }, signal);
    expect(last.items.map((each) => each.id)).toEqual(["i5"]);
    expect(last.more).toBe(false);
  });

  test("narrows to a place by group or by a hub app's id or name", async () => {
    const { book: held } = book();
    const ids = async (app: string) =>
      (await held.list({ from: "2026-10-01", to: "2026-11-05", app, limit: 10, skip: 0 }, signal)).items.map((each) => each.id);
    expect(await ids("remote")).toEqual(["i2"]);
    expect(await ids("tasks")).toEqual(["i3"]);
    expect(await ids("task")).toEqual(["i3"]);
    expect(await ids("chat")).toEqual(["i1", "i5"]);
    expect(await ids("booker")).toEqual(["i4"]);
    expect(await ids("Booker")).toEqual(["i4"]);
    expect(await ids("a-booker")).toEqual(["i4"]);
    expect(await ids("call")).toEqual([]);
  });

  test("keeps out what the person left out, whatever else it holds", async () => {
    const { book: held } = book({ leaveOut: async () => ["lisbon"] });
    const listing = await held.list({ from: "2026-10-01", to: "2026-11-05", limit: 10, skip: 0 }, signal);
    expect(listing.items.map((each) => each.id)).not.toContain("i1");
    expect(listing.items).toHaveLength(4);
  });

  test("is unavailable while the setting or the Personal Info cannot be read: nothing is shown on a guess", async () => {
    for (const over of [{ leaveOut: async () => undefined }, { details: async () => undefined }]) {
      const { book: held } = book(over);
      await expect(held.list({ from: "2026-10-01", to: "2026-11-05", limit: 10, skip: 0 }, signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
    }
  });
});

describe("the gate", () => {
  const When = { from: "2026-10-01", to: "2026-11-05", limit: 10, skip: 0 };

  test("refuses every read where the host says this work may not read their history, and shows nothing", async () => {
    const { book: held, seen } = book({ mayRead: () => false });
    await expect(held.list(When, signal)).rejects.toMatchObject({
      error: { code: "unavailable", message: expect.stringContaining("a turn the person started") },
    });
    await expect(held.summary("day", "2026-11-03", signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
    expect(seen.shown).toEqual([]);
  });

  test("refuses a browser task, as the chat search does, and a task started by an outside event", async () => {
    const mayRead = (work: { browser: boolean; following: boolean }) => () =>
      taskReadsChats({ readsSensitive: true, browser: work.browser, following: work.following });
    await expect(book({ mayRead: mayRead({ browser: true, following: false }) }).book.list(When, signal)).rejects.toMatchObject({
      error: { code: "unavailable" },
    });
    await expect(book({ mayRead: mayRead({ browser: false, following: true }) }).book.list(When, signal)).rejects.toMatchObject({
      error: { code: "unavailable" },
    });
    expect((await book({ mayRead: mayRead({ browser: false, following: false }) }).book.list(When, signal)).items.length).toBeGreaterThan(0);
  });

  test("closes on a turn once a read showed outside words: the next read is refused", async () => {
    let met = false;
    const { book: held } = book({
      mayRead: () => !met,
      shown: async (sources) => {
        met ||= sources.some((entry) => "source" in entry && entry.source?.app === "remote");
      },
    });
    await expect(held.list({ ...When, app: "chat" }, signal)).resolves.toMatchObject({ items: expect.any(Array) });
    await expect(held.list({ ...When, app: "remote" }, signal)).resolves.toMatchObject({ items: expect.any(Array) });
    await expect(held.list(When, signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
  });

  test("is asked what is read, so a turn that read outside content can check who asked", async () => {
    const { book: held, seen } = book();
    await held.list({ ...When, app: "remote" }, signal);
    await held.summary("week", "2026-10-26", signal);
    expect(seen.asked).toEqual(["their journal from 2026-10-01 to 2026-11-05 (remote)", "their journal's summary of the week 2026-10-26"]);
  });

  test("asks once for a day, which reads its items and its summary as one read", async () => {
    const { book: held, seen } = book();
    await held.day({ day: "2026-11-03", limit: 10, skip: 0 }, signal);
    expect(seen.asked).toEqual(["their journal for 2026-11-03"]);
  });

  test("tells the host what a read showed, so outside words mark the reader: only the lines on the page, with their sources", async () => {
    const { book: held, seen } = book();
    await held.list({ ...When, limit: 2 }, signal);
    expect(seen.shown).toHaveLength(1);
    expect(seen.shown[0]?.map((entry) => ("source" in entry ? entry.source?.app : undefined))).toEqual(["a-booker", "tasks"]);
  });
});

describe("the floors", () => {
  const Sensitive = [
    item(1, "2026-11-03", { ask: "refill my sertraline prescription", done: "Ordered at the pharmacy" }),
    item(2, "2026-11-03", { ask: "find a hotel", done: "Found three" }),
  ];
  const When = { from: "2026-11-03", to: "2026-11-03", limit: 10, skip: 0 };

  test("shows an item that holds a sensitive word only to work that may read a sensitive fact, and then says it read one", async () => {
    const own = book({ readsSensitive: () => true }, Sensitive);
    expect((await own.book.list(When, signal)).items.map((each) => each.id)).toEqual(["i2", "i1"]);
    expect(own.seen.sensitive).toBe(1);
    const other = book({ readsSensitive: () => false }, Sensitive);
    expect((await other.book.list(When, signal)).items.map((each) => each.id)).toEqual(["i2"]);
    expect(other.seen.sensitive).toBe(0);
  });

  test("replaces a Personal Info value, in any line it is in, with what the person calls it", async () => {
    const items = [
      item(1, "2026-11-03", { ask: "renew passport X1234567", done: "Booked the appointment; passport X 1234567 noted", label: "passport X1234567" }),
      item(2, "2026-11-03", { ask: "Known Traveler number 98765432 lookup", done: "Looked it up" }),
    ];
    const details = async () => [
      { value: "X1234567", label: "passport number" },
      { value: "98765432", label: "Known Traveler number" },
    ];
    const { book: held } = book({ details }, items, [summary("day", "2026-11-03", { headline: "Passport X1234567 renewed", bullets: ["Traveler 98765432"] })]);
    const listing = await held.list(When, signal);
    const text = JSON.stringify(listing.items);
    expect(text).not.toContain("1234567");
    expect(text).not.toContain("98765432");
    expect(text).toContain("[your passport number]");
    const shown = await held.summary("day", "2026-11-03", signal);
    expect(JSON.stringify(shown)).not.toContain("1234567");
    expect(JSON.stringify(shown)).not.toContain("98765432");
  });

  test("keeps the values out of a search's results, with days and without", async () => {
    const items = [item(1, "2026-11-03", { ask: "renew passport X1234567", done: "Done" })];
    const { policy } = policyFor({ details: async () => [{ value: "X1234567", label: "passport number" }] });
    const source = memoryJournalSource({ items });
    const rank: JournalRank = async () => ({ hits: [{ ref: { kind: "item", seq: 1 }, how: "meaning" }], wordsOnly: false });
    for (const range of [undefined, { from: "2026-11-01", to: "2026-11-05" }]) {
      const found = await searchJournal(source, rank, policy, { query: "passport", limit: 5, ...(range === undefined ? {} : { range }) }, signal);
      expect(JSON.stringify(found.matches)).not.toContain("1234567");
      expect(JSON.stringify(found.matches)).toContain("[your passport number]");
    }
  });

  test("shows a value they took out of Personal Info as taken out, in a listing, a summary and a search, and reads nothing while that can't be told", async () => {
    // The host's filter, as the edge gives it (`RemovedValues.scrub`): here the one value they took out.
    const removed = async () => async (text: string) => text.replaceAll("C83920174", "[taken out of Personal Info]");
    const items = [item(1, "2026-11-03", { ask: "save my passport number C83920174", done: "Saved C83920174 to Personal Info" })];
    const periods = [summary("day", "2026-11-03", { headline: "Saved passport C83920174", bullets: ["Passport C83920174 kept"] })];
    const { book: held } = book({ removed }, items, periods);
    const listing = await held.list({ from: "2026-11-01", to: "2026-11-05", limit: 10, skip: 0 }, signal);
    const day = await held.summary("day", "2026-11-03", signal);
    const rank: JournalRank = async () => ({ hits: [{ ref: { kind: "item", seq: 1 }, how: "meaning" }], wordsOnly: false });
    const found = await searchJournal(memoryJournalSource({ items }), rank, policyFor({ removed }).policy, { query: "passport", limit: 5 }, signal);
    for (const shown of [listing, day, found.matches]) {
      expect(JSON.stringify(shown)).not.toContain("C83920174");
      expect(JSON.stringify(shown)).toContain("[taken out of Personal Info]");
    }
    await expect(
      book({ removed: async () => undefined }, items).book.list({ from: "2026-11-01", to: "2026-11-05", limit: 10, skip: 0 }, signal),
    ).rejects.toMatchObject({
      error: { code: "unavailable" },
    });
  });

  test("shows no item read from the chat a note they removed was said in, in a listing or a search, and reads nothing while that can't be told (bench mem-forget-plan)", async () => {
    // The host's test, as the edge gives it (`Unsaid.restsOn`): here the turn of messages 4 and 5 of the main chat.
    const unsaid = async () => (each: JournalItem) =>
      (each.reads ?? []).some((read) => read.thread === undefined && (read.lo ?? 0) <= 5 && (read.hi ?? 0) >= 4);
    const items = [
      item(1, "2026-11-03", { ask: "remember I'm thinking of proposing to Ines in December", done: "Noted it", reads: [{ unit: "chat:main", lo: 4, hi: 5 }] }),
      item(2, "2026-11-03", { ask: "we adopted a beagle", done: "Noted it", reads: [{ unit: "chat:main", lo: 6, hi: 7 }] }),
    ];
    const { book: held } = book({ unsaid }, items);
    const listing = await held.list({ from: "2026-11-01", to: "2026-11-05", limit: 10, skip: 0 }, signal);
    const rank: JournalRank = async () => ({
      hits: [
        { ref: { kind: "item", seq: 1 }, how: "meaning" },
        { ref: { kind: "item", seq: 2 }, how: "meaning" },
      ],
      wordsOnly: false,
    });
    const found = await searchJournal(memoryJournalSource({ items }), rank, policyFor({ unsaid }).policy, { query: "december plans", limit: 5 }, signal);
    for (const shown of [listing, found.matches]) {
      expect(JSON.stringify(shown)).not.toMatch(/Ines|propos/u);
      expect(JSON.stringify(shown)).toContain("beagle");
    }
    await expect(
      book({ unsaid: async () => undefined }, items).book.list({ from: "2026-11-01", to: "2026-11-05", limit: 10, skip: 0 }, signal),
    ).rejects.toMatchObject({ error: { code: "unavailable" } });
  });

  test("a summary with a sensitive word or a left-out topic reaches no one who may not read it", async () => {
    const periods = [summary("week", "2026-11-02", { headline: "Started sertraline", bullets: [] })];
    expect(await book({ readsSensitive: () => false }, WORLD, periods).book.summary("week", "2026-11-02", signal)).toBeUndefined();
    expect(await book({ readsSensitive: () => true }, WORLD, periods).book.summary("week", "2026-11-02", signal)).toMatchObject({
      headline: "Started sertraline",
    });
    expect(await book({ leaveOut: async () => ["started"] }, WORLD, periods).book.summary("week", "2026-11-02", signal)).toBeUndefined();
  });
});

describe("journalBook.summary", () => {
  test("gives a kept summary, whether an item came after it, and marks the reader by the groups of the span", async () => {
    const { book: held, seen } = book({}, WORLD, [
      { ...summary("week", "2026-11-02", { stillOpen: ["Flights are not booked"] }), stale: true } as PeriodRecord,
    ]);
    const found = await held.summary("week", "2026-11-02", signal);
    expect(found).toMatchObject({ kind: "week", key: "2026-11-02", stillOpen: ["Flights are not booked"], stale: true });
    const groups = (seen.shown[0] ?? []).flatMap((entry) => ("group" in entry ? [entry.group] : [])).sort();
    expect(groups).toEqual(["app", "chat", "remote", "tasks"]);
    expect(await held.summary("month", "2026-09", signal)).toBeUndefined();
  });

  describe("a summary of the conversation's own days takes the marks of the items it was made from", () => {
    const Chat: WorkSource = { app: "chat", by: "person" };
    const chatWeek = [
      item(10, "2026-11-02", { source: Chat, reads: [{ unit: "chat:main", lo: 4, hi: 9 }] }),
      item(11, "2026-11-04", { source: Chat, reads: [{ unit: "chat:main", lo: 700, hi: 2_100 }] }),
      item(12, "2026-11-05", { source: Chat }),
    ];
    const readsOf = (entries: readonly JournalSourceOrGroup[]) => entries.flatMap((entry) => ("reads" in entry ? (entry.reads ?? []) : []));

    test("a week of chat items hands the reader each item's source and the messages it was read from, whatever the span", async () => {
      const { book: held, seen } = book({}, chatWeek, [summary("week", "2026-11-02")]);
      expect(await held.summary("week", "2026-11-02", signal)).toMatchObject({ key: "2026-11-02" });
      const entries = seen.shown[0] ?? [];
      expect(entries.some((entry) => "outside" in entry || ("group" in entry && entry.group !== "chat"))).toBe(false);
      expect(readsOf(entries)).toEqual(
        expect.arrayContaining([
          { unit: "chat:main", lo: 4, hi: 9 },
          { unit: "chat:main", lo: 700, hi: 2_100 },
        ]),
      );
    });

    test("a summary found by a search hands over the same marks", async () => {
      const { policy, seen } = policyFor();
      const rank: JournalRank = async () => ({ hits: [{ ref: { kind: "period", period: "week", key: "2026-11-02" }, how: "meaning" }], wordsOnly: false });
      await searchJournal(
        memoryJournalSource({ items: chatWeek, periods: [summary("week", "2026-11-02")] }),
        rank,
        policy,
        { query: "week", limit: 5 },
        signal,
      );
      expect(readsOf(seen.shown[0] ?? [])).toContainEqual({ unit: "chat:main", lo: 700, hi: 2_100 });
    });

    test("a span of more chat items than a read opens marks the reader as outside rather than leaving it clean", async () => {
      const many = Array.from({ length: 31 * 60 }, (_, index) => {
        const day = `2026-10-${String((index % 31) + 1).padStart(2, "0")}`;
        return item(100 + index, day, { source: Chat });
      });
      const { book: held, seen } = book({}, many, [summary("month", "2026-10")]);
      await held.summary("month", "2026-10", signal);
      expect(seen.shown[0]).toContainEqual({ outside: true });
    });

    test("a span that holds another kind of work is outside outright, without opening the items", async () => {
      const { book: held, seen } = book({}, [...chatWeek, item(20, "2026-11-03", { source: REMOTE })], [summary("week", "2026-11-02")]);
      await held.summary("week", "2026-11-02", signal);
      expect(seen.shown[0]).toContainEqual({ group: "remote" });
      expect(readsOf(seen.shown[0] ?? [])).toEqual([]);
    });
  });

  test("spans: a week runs seven days from its Monday, a month to its last day, a year to its last", () => {
    expect(spanOfPeriod("week", "2026-11-02")).toEqual({ from: "2026-11-02", to: "2026-11-08" });
    expect(spanOfPeriod("month", "2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(spanOfPeriod("year", "2026")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
  });
});

describe("searchJournal", () => {
  const hits =
    (...seqs: number[]): JournalRank =>
    async () => ({ hits: seqs.map((seq) => ({ ref: { kind: "item" as const, seq }, how: "words" as const })), wordsOnly: true });
  const ids = (matches: readonly JournalMatch[]) => matches.map((each) => (each.kind === "item" ? each.item.id : `${each.summary.kind}:${each.summary.key}`));

  test("returns the index's best items in its order, each once, with how each was found and whether it went by words", async () => {
    const { policy, seen } = policyFor();
    const found = await searchJournal(memoryJournalSource({ items: WORLD }), hits(3, 1, 3, 99), policy, { query: "x", limit: 5 }, signal);
    expect(ids(found.matches)).toEqual(["i3", "i1"]);
    expect(found.wordsOnly).toBe(true);
    expect(found.inRange).toBeUndefined();
    expect(seen.shown[0]).toHaveLength(2);
  });

  test("does not ask the gate itself: the caller has decided that this work may read", async () => {
    const { policy, seen } = policyFor({ mayRead: () => false });
    const found = await searchJournal(memoryJournalSource({ items: WORLD }), hits(1), policy, { query: "x", limit: 5 }, signal);
    expect(ids(found.matches)).toEqual(["i1"]);
    expect(seen.asked).toEqual([]);
  });

  test("holds a hit to the floors", async () => {
    const items = [item(1, "2026-11-03", { ask: "sertraline refill" }), item(2, "2026-11-03", { ask: "lisbon hotel" })];
    const { policy } = policyFor({ readsSensitive: () => false });
    const found = await searchJournal(memoryJournalSource({ items }), hits(1, 2), policy, { query: "x", limit: 5 }, signal);
    expect(ids(found.matches)).toEqual(["i2"]);
  });

  test("finds a period's summary by its row, with the marks of the groups it covers", async () => {
    const periods = [summary("week", "2026-11-02")];
    const { policy, seen } = policyFor();
    const rank: JournalRank = async () => ({ hits: [{ ref: { kind: "period", period: "week", key: "2026-11-02" }, how: "meaning" }], wordsOnly: false });
    const found = await searchJournal(memoryJournalSource({ items: WORLD, periods }), rank, policy, { query: "week", limit: 5 }, signal);
    expect(ids(found.matches)).toEqual(["week:2026-11-02"]);
    expect((seen.shown[0] ?? []).some((entry) => "group" in entry && entry.group === "remote")).toBe(true);
  });

  test("with days: the best matches of them first, then the rest of the days newest first, none from other days, and a count", async () => {
    const { policy } = policyFor();
    let allowedSeen: ((ref: { kind: "item"; seq: number }) => boolean) | undefined;
    const rank: JournalRank = async (_query, _limit, allowed) => {
      allowedSeen = allowed as typeof allowedSeen;
      // The index may rank any row, so the days narrow it: 5 is from 20 October.
      return {
        hits: [2, 5].flatMap((seq) =>
          allowed === undefined || allowed({ kind: "item", seq }) ? [{ ref: { kind: "item" as const, seq }, how: "meaning" as const }] : [],
        ),
        wordsOnly: false,
      };
    };
    const found = await searchJournal(
      memoryJournalSource({ items: WORLD }),
      rank,
      policy,
      { query: "login", limit: 10, range: { from: "2026-11-02", to: "2026-11-03" } },
      signal,
    );
    expect(allowedSeen?.({ kind: "item", seq: 5 })).toBe(false);
    expect(ids(found.matches)).toEqual(["i2", "i4", "i3", "i1"]);
    expect(found.matches.map((each) => each.how)).toEqual(["meaning", "range", "range", "range"]);
    expect(found.inRange).toBe(4);
  });

  test("with days: stops at the limit, counts all the days hold, and counts only what the floors let through", async () => {
    const items = [...WORLD, item(6, "2026-11-03", { ask: "sertraline refill" })];
    const { policy } = policyFor({ readsSensitive: () => false });
    const found = await searchJournal(
      memoryJournalSource({ items }),
      hits(),
      policy,
      { query: "x", limit: 2, range: { from: "2026-11-02", to: "2026-11-03" } },
      signal,
    );
    expect(found.matches).toHaveLength(2);
    expect(found.inRange).toBe(4);
  });

  test("with days: reads the summaries that touch them, and not those that do not", async () => {
    const periods = [summary("week", "2026-11-02"), summary("week", "2026-10-19"), summary("day", "2026-11-03")];
    const { policy } = policyFor();
    const rank: JournalRank = async (_q, _l, allowed) => ({
      hits: (["2026-11-02", "2026-10-19"] as const).flatMap((key) => {
        const ref = { kind: "period" as const, period: "week" as const, key };
        return allowed?.(ref) === false ? [] : [{ ref, how: "words" as const }];
      }),
      wordsOnly: false,
    });
    const found = await searchJournal(
      memoryJournalSource({ items: WORLD, periods }),
      rank,
      policy,
      { query: "x", limit: 10, range: { from: "2026-11-02", to: "2026-11-03" } },
      signal,
    );
    expect(ids(found.matches).filter((each) => each.includes(":"))).toEqual(["week:2026-11-02"]);
  });

  test("tells the host once that a sensitive item was shown", async () => {
    const items = [item(1, "2026-11-03", { ask: "sertraline refill" })];
    const { policy, seen } = policyFor();
    await searchJournal(memoryJournalSource({ items }), hits(1), policy, { query: "x", limit: 5 }, signal);
    expect(seen.sensitive).toBe(1);
  });
});
