/**
 * The sample-data build's Journal items: a made-up year in the wire's own shapes (client protocol, rules 1046 to 1050), so every screen draws from it as
 * it draws from your Sylo. It is deterministic: the same day always holds the same items, and a period's counts are the sum of its days'. Today is the
 * device's day (or the dev clock's, `?at=`), with its items so far and what is still going; summaries exist for closed periods only, as the edge makes them.
 *
 *   sampleItems(now)                 the source
 *   sampleItems(now, "empty")        a Sylo that has done nothing yet
 *   sampleItems(now, "offline")      every read refused: offline (also "locked", "busy", "unsupported")
 *   sampleItems(now, "loading")      reads that never come
 *   sampleItems(now, "making")       closed days and periods whose summary is being written ("capped": the day's room for it is used)
 *   sampleItems(now, "stale")        summaries written before newer things came in
 */
import { type DayCount, type ItemGroup, itemGroups, type JournalItemWire, type LiveLine, type PeriodSummaryWire } from "@sylo/protocol/client/journal-items";
import type { WorkSource } from "@sylo/protocol/client/work-source";

import { dayKey } from "../model";
import { JournalRefusal, type JournalWhy } from "../types";
import { busiestApps, type Counts, countApps, sumApps, totalOf } from "./groups";
import { addDays, dateOf, daysOfMonth, daysOfWeek, dow, monthsOfYear, weekStart } from "./span";
import type { Changed, ItemsSource, PeriodKind, PeriodPage } from "./types";

export type SampleState = "empty" | "offline" | "locked" | "busy" | "unsupported" | "loading" | "making" | "capped" | "stale";
export const SAMPLE_STATES: readonly SampleState[] = ["empty", "offline", "locked", "busy", "unsupported", "loading", "making", "capped", "stale"];

const hash = (text: string): number => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
};

/** The first day the sample has anything on, and when each group arrives. */
const FIRST = "2026-01-19";
const START: Record<ItemGroup, string> = {
  chat: "2026-01-19",
  tasks: "2026-02-10",
  routine: "2026-03-05",
  remote: "2026-08-10",
  app: "2026-07-06",
  import: "2026-02-20",
  call: "2026-05-04",
};
const RATE: Record<ItemGroup, number> = { chat: 4, tasks: 2.2, routine: 3.2, remote: 2.4, app: 4.5, import: 0.15, call: 0.25 };

type Pool = readonly [label: string | undefined, ask: string, done: string][];
const POOLS: Record<ItemGroup, Pool> = {
  chat: [
    [undefined, "Looked up gift ideas for a ceramics fan", "Three picks under 60 euros, and I kept a note."],
    [undefined, "Explained the notice clause in your lease", "60 days' notice, and it renews every year."],
    [undefined, "Checked tomorrow's weather", "Dry and mild, a light jacket is enough."],
    [undefined, "Checked for the dentist's reply", "Thursday 10:30 is open, and I held it."],
    [undefined, "Looked up the trip to the airport at 6 AM", "35 minutes by car, 55 by metro."],
    [undefined, "Set a reminder for Mara's birthday", "Set for the 14th, with a gift idea attached."],
  ],
  tasks: [
    [undefined, "Compared two internet plans", "Plan B is 12 a month cheaper over two years."],
    [undefined, "Booked a table for Friday", "Booked 8 PM at Taberna da Rua."],
    [undefined, "Summarized the lease PDF", "It renews Mar 14 with 60 days' notice."],
    [undefined, "Found a plumber for Monday", "Booked Rui Canos, Monday at 9."],
    [undefined, "Looked up baggage fees for the Lisbon flight", "Carry-on is free, a checked bag is 35."],
  ],
  routine: [["Heads up", "Checked what needs you today", "Nothing needs you."]],
  remote: [
    ["sylo-cloud", "Fixed the failing login test", "Replaced a timing wait with an event wait; the test passes."],
    ["sylo-cloud", "Reviewed the hub audit PR", "Left three comments, one of them blocking."],
    ["sylo-app", "Upgraded expo and fixed the build", "Upgraded; the build passes."],
    ["sylo-app", "Added dark mode to the list", "Added it, with screenshots in the pull request."],
  ],
  app: [
    ["Expenses", "Logged a lunch receipt", "Added lunch, 11.40."],
    ["Trips", "Added the flight to the Lisbon trip", "Added the flight and the hotel."],
    ["Reading list", "Added The Overstory to the reading list", "Added it to the list."],
    ["Fitness log", "Logged a morning run", "Added 5.2 km in 28 minutes."],
    ["Habits", "Checked off Meditate", "Meditate: day 12 in a row."],
    ["Recipes", "Saved the lemon-ricotta pasta", "Saved to Weeknight dinners."],
  ],
  import: [[undefined, "Brought in notes from the old app", "Added 214 notes; 3 were duplicates."]],
  call: [[undefined, "Called the clinic to move Thursday's visit", "Moved it to Friday at 9:15."]],
};
const APP_IDS: Record<string, string> = {
  Expenses: "a-expenses",
  Trips: "a-trips",
  "Reading list": "a-reading",
  "Fitness log": "a-fitness",
  Habits: "a-habits",
  Recipes: "a-recipes",
};
/** The name the sample build knows each hub app by (a signed-in build reads it from the Hub's catalogue). */
export const SAMPLE_APP_NAMES: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(APP_IDS).map(([name, id]) => [id, name]));

/** The sample's days that have a hand-written summary: the last stretch, read as your Sylo's day-end pass would write them. */
const WRITTEN: Record<string, readonly [headline: string, bullets: readonly string[], open?: readonly string[]]> = {
  "-1": [
    "I got **your Lisbon trip** mostly booked and kept **your builds** green.",
    ["Booked TAP 1331 and a hotel near the river", "Fixed the failing login test from Code"],
    ["Pick a seat for the return flight"],
  ],
  "-2": [
    "I booked **your flight to Lisbon** and shortlisted **four hotels** for you.",
    ["Shortlisted 4 Lisbon hotels under 150 euros", "Reviewed the hub audit PR from Code"],
  ],
  "-3": [
    "I spent the day on **flights** for you and started **dark mode** for the journal.",
    ["Compared three Lisbon flights", "Started dark mode on Mac Studio"],
  ],
  "-4": ["I helped you with **one recipe** and **a list**.", []],
};

const at = (day: string, minutes: number): number =>
  new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, dateOf(day), Math.floor(minutes / 60), minutes % 60).getTime();

export function sampleItems(now: () => number, state?: SampleState): ItemsSource {
  const today = () => dayKey(now());
  const nowMinutes = () => {
    const d = new Date(now());
    return d.getHours() * 60 + d.getMinutes();
  };

  const countsFor = (day: string): Counts => {
    const out: Partial<Record<ItemGroup, number>> = {};
    if (day > today() || day < FIRST) return out;
    const growth = Math.min(
      1,
      (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${FIRST}T00:00:00Z`)) / (Date.parse("2026-10-01T00:00:00Z") - Date.parse(`${FIRST}T00:00:00Z`)),
    );
    const weekend = dow(day) >= 5 ? 0.4 : 1;
    const busy = (0.3 + 0.9 * growth) * weekend * (0.35 + hash(`${day}b`) * 1.3);
    for (const id of itemGroups) {
      if (day < START[id]) continue;
      if (hash(`${day}${id}`) < 0.28 && id !== "routine" && id !== "chat") continue;
      let n = Math.max(0, Math.round(RATE[id] * busy * (0.4 + hash(`${day}${id}n`) * 1.4)));
      if (day === today()) n = Math.round(n * (nowMinutes() / 1440) * 1.4);
      if (n > 0) out[id] = n;
    }
    return out;
  };

  const sourceOf = (id: ItemGroup, day: string, k: number): WorkSource => {
    switch (id) {
      case "chat":
        return { app: "chat", by: "person", seq: 40 + k };
      case "tasks":
        return { app: "tasks", by: "person", run: `r${Math.floor(hash(`${day}r${k}`) * 900)}` };
      case "routine":
        return { app: "routine", by: "sylo", routine: "heads-up", run: `f${k}` };
      case "remote":
        return { app: "remote", by: "app", computer: "mac-studio", session: `s${Math.floor(hash(`${day}s${k}`) * 90)}` };
      case "import":
        return { app: "import", by: "person", run: `i${k}` };
      case "call":
        return { app: "call", by: "person", run: `c${k}` };
      case "app":
        return { app: "a-expenses", by: "app" };
    }
  };

  const itemsOf = (day: string): JournalItemWire[] => {
    const counts = countsFor(day);
    const out: JournalItemWire[] = [];
    let seq = 0;
    for (const id of itemGroups) {
      const n = counts[id] ?? 0;
      for (let k = 0; k < n; k++) {
        const pool = POOLS[id];
        const [label, ask, done] = pool[Math.floor(hash(`${day}${id}${k}t`) * pool.length)] ?? pool[0]!;
        const minute =
          day === today() ? 360 + Math.floor(hash(`${day}${id}${k}a`) * Math.max(10, nowMinutes() - 365)) : 360 + Math.floor(hash(`${day}${id}${k}a`) * 960);
        const source = sourceOf(id, day, k);
        const app = id === "app" ? (APP_IDS[label ?? ""] ?? "a-expenses") : undefined;
        const first = at(day, minute);
        out.push({
          id: `i${++seq}`,
          day,
          at: first,
          updatedAt: first + (id === "remote" ? (20 + Math.floor(hash(`${day}${k}m`) * 50)) * 60_000 : 0),
          ...(label !== undefined && id !== "app" && id !== "routine" ? { label } : {}),
          ask,
          done: id === "routine" ? "Nothing needs you." : done,
          state: "done",
          n: id === "routine" ? 1 + Math.floor(hash(`${day}rn`) * 4) : 1,
          ...(id === "chat" ? {} : { source: app === undefined ? source : { ...source, app: app as `a-${string}`, session: `c${k}` } }),
        });
      }
    }
    out.sort((a, b) => a.at - b.at);
    return out.map((item, i) => ({ ...item, id: `i${i + 1}` }));
  };

  const writtenFor = (day: string) => {
    const back = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / 86_400_000);
    return WRITTEN[String(back)];
  };
  const NAMES: Record<ItemGroup, string[]> = {
    chat: ["a few questions in chat", "quick answers in chat"],
    tasks: ["errands done as tasks", "a couple of tasks finished"],
    routine: ["Heads up on schedule"],
    remote: ["Code sessions on Mac Studio", "the build kept green from Code"],
    app: ["a few things logged in your apps", "receipts and lists"],
    import: ["notes brought in from the old app"],
    call: ["a call made for you"],
  };
  const lineOf = (counts: Counts, none: string): string => {
    if (totalOf(counts) === 0) return none;
    const top = itemGroups.filter((id) => (counts[id] ?? 0) > 0 && id !== "routine").sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0));
    if (top.length === 0) return "Heads up ran on schedule";
    const pick = (id: ItemGroup) => NAMES[id][Math.floor(hash(`${id}${totalOf(counts)}`) * NAMES[id].length)] ?? "";
    const text = top[1] === undefined ? pick(top[0]!) : `${pick(top[0]!)}, ${pick(top[1])}`;
    return text.charAt(0).toUpperCase() + text.slice(1);
  };

  // A span in your Sylo's first person, over the names of what it held, the first two marked as key phrases.
  const spoken = (line: string, span: string): string =>
    `I spent the ${span} on ${line
      .charAt(0)
      .toLowerCase()
      .concat(line.slice(1))
      .split(", ")
      .slice(0, 2)
      .map((part) => `**${part}**`)
      .join(" and ")}.`;

  const summaryOfDay = (day: string): PeriodSummaryWire | undefined => {
    if (day >= today()) return undefined;
    const counts = countsFor(day);
    const n = totalOf(counts);
    if (n === 0) return undefined;
    const written = writtenFor(day);
    return {
      kind: "day",
      key: day,
      headline: written?.[0] ?? (n <= 2 ? "I helped you with **a couple of things**." : spoken(lineOf(counts, "Nothing this day"), "day")),
      bullets: [...(written?.[1] ?? [])],
      stillOpen: [...(written?.[2] ?? [])],
      at: at(day, 23 * 60 + 50),
      ...(state === "stale" ? { stale: true as const } : {}),
    };
  };

  /** A day as the wire counts it: by group and, for the Apps group, by its busiest hub apps. */
  const dayCount = (day: string): DayCount | undefined => {
    const groups = countsFor(day);
    const count = totalOf(groups);
    if (count === 0) return undefined;
    const apps = busiestApps(countApps(itemsOf(day)));
    return { day, count: Math.min(120, count), groups, ...(Object.keys(apps).length === 0 ? {} : { apps }) };
  };
  /** A part of a period as the wire lists it: its own days added up, with the headline when it has one. */
  const partOf = (kind: "day" | "week" | "month", key: string, days: readonly string[], headline: string | undefined) => {
    const counted = days.map(dayCount).filter((d): d is DayCount => d !== undefined);
    const groups = sumDays(days, countsFor);
    const apps = busiestApps(sumApps(counted.map((d) => d.apps)));
    const count = counted.reduce((sum, d) => sum + d.count, 0);
    return {
      kind,
      key,
      count,
      ...(count === 0 ? {} : { groups }),
      ...(Object.keys(apps).length === 0 ? {} : { apps }),
      ...(headline === undefined ? {} : { headline }),
    };
  };

  const liveOf = (): LiveLine[] =>
    nowMinutes() < 600
      ? []
      : [
          {
            group: "tasks",
            line: "Comparing baggage fees",
            since: at(today(), Math.max(0, nowMinutes() - 3)),
            source: { app: "tasks", by: "person", run: "r77" },
          },
          {
            group: "remote",
            line: "Fix the settings screen crash",
            since: at(today(), Math.max(0, nowMinutes() - 24)),
            source: { app: "remote", by: "app", computer: "mac-studio", session: "s9" },
          },
          // a conversation held earlier today whose turn is over: a line of the day that is not going
          {
            group: "chat",
            line: "Dinner ideas for Friday",
            since: at(today(), Math.max(0, nowMinutes() - 95)),
            source: { app: "chat", by: "person", thread: "t-dinner", seq: 41 },
            over: true,
          },
        ];

  const periodSummary = (kind: Exclude<PeriodKind, "day">, key: string, counts: Counts): PeriodSummaryWire | undefined => {
    const start = kind === "year" ? `${key}-01-01` : kind === "month" ? `${key}-01` : key;
    const end = kind === "year" ? `${key}-12-31` : kind === "month" ? daysOfMonth(start).at(-1)! : addDays(key, 6);
    if (end >= today() || totalOf(counts) === 0) return undefined;
    const headline =
      kind === "week"
        ? spoken(lineOf(counts, "Nothing this week"), "week")
        : kind === "month"
          ? spoken(lineOf(counts, "Nothing this month"), "month")
          : "I spent the year learning your routines, then took over **travel errands** and ran your **coding sessions**.";
    return {
      kind,
      key,
      headline: headline.length > 120 ? `${headline.slice(0, 117).trimEnd()}...` : headline,
      bullets: kind === "week" ? ["Booked TAP 1331, EUR 580, seat 14A", "Shortlisted 4 Lisbon hotels under EUR 150"] : [],
      stillOpen: [],
      at: at(end, 23 * 60),
    };
  };

  const fail = (why: JournalWhy): never => {
    throw new JournalRefusal(why);
  };
  const guard = async (): Promise<void> => {
    if (state === "loading") await new Promise<never>(() => undefined);
    if (state === "offline" || state === "locked" || state === "busy" || state === "unsupported") fail(state);
    await Promise.resolve();
  };

  return {
    today,
    day: async (day, after) => {
      await guard();
      if (state === "empty") return { items: [], more: false, live: [] };
      const all = itemsOf(day);
      const from = after === undefined ? 0 : all.findIndex((item) => Number(item.id.slice(1)) > after);
      const page = from < 0 ? [] : all.slice(from, from + 40);
      const summary = state === "making" || state === "capped" ? undefined : summaryOfDay(day);
      return {
        items: page,
        more: from >= 0 && from + 40 < all.length,
        live: day === today() && after === undefined ? liveOf() : [],
        ...(summary === undefined ? {} : { summary }),
      };
    },
    period: async (kind, key): Promise<PeriodPage> => {
      await guard();
      const days =
        kind === "week" ? daysOfWeek(key) : kind === "month" ? daysOfMonth(`${key}-01`) : monthsOfYear(`${key}-01-01`).flatMap((m) => daysOfMonth(`${m}-01`));
      const counted = state === "empty" ? [] : days.map(dayCount).filter((d): d is DayCount => d !== undefined);
      const total: Counts = {};
      for (const d of counted) for (const id of itemGroups) if (d.groups[id]) total[id] = (total[id] ?? 0) + (d.groups[id] ?? 0);
      const parts =
        kind === "week"
          ? days.map((day) => partOf("day", day, [day], summaryOfDay(day)?.headline))
          : kind === "month"
            ? [...new Set(days.map(weekStart))].map((w) => {
                const week = daysOfWeek(w);
                const closed = addDays(w, 6) < today() && totalOf(sumDays(week, countsFor)) > 0;
                // a week at the edge of the month counts only the days that are this month's, as the wire adds its parts
                return partOf(
                  "week",
                  w,
                  week.filter((d) => days.includes(d)),
                  closed ? lineOf(sumDays(week, countsFor), "Nothing this week") : undefined,
                );
              })
            : monthsOfYear(`${key}-01-01`).map((m) => {
                const month = daysOfMonth(`${m}-01`);
                const counts = sumDays(month, countsFor);
                const closed = totalOf(counts) > 0 && month.at(-1)! < today();
                return partOf("month", m, month, closed ? lineOf(counts, "Nothing this month") : undefined);
              });
      const made = periodSummary(kind, key, total);
      // a closed period with items has its summary, or is being made ("making"), or has none today ("capped"); a period still going or empty has none
      const pending = state === "making" || state === "capped";
      const summary = pending ? undefined : made;
      const mark = state === "stale" && summary !== undefined ? { ...summary, stale: true as const } : summary;
      const frameState = made === undefined ? "none" : state === "making" ? "making" : state === "capped" ? "capped" : "ready";
      return {
        kind,
        key,
        state: frameState,
        // a year's days say no apps, which its months' parts say instead (the wire's frame holds only so much)
        days: kind === "year" ? counted.map(({ apps: _apps, ...rest }) => rest) : counted,
        parts,
        ...(mark === undefined || state === "empty" ? {} : { summary: mark }),
      };
    },
    changed: (_on: (change: Changed | "open") => void) => () => undefined,
  };
}

const sumDays = (days: readonly string[], countsFor: (day: string) => Counts): Counts => {
  const out: Partial<Record<ItemGroup, number>> = {};
  for (const day of days) {
    const c = countsFor(day);
    for (const id of itemGroups) if (c[id]) out[id] = (out[id] ?? 0) + (c[id] ?? 0);
  }
  return out;
};
