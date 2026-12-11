/**
 * The sample journal: a made-up month of your Sylo's days (the sample-data build, and every build until the journal your Sylo keeps is
 * on the wire), built around "now" so Today always has entries before it. Every kind appears; days older than a week start as a
 * summary and a count, and their entries come when asked, after a short wait that shows the skeleton rows.
 *
 *   const source = sampleSource(clockNow);
 *   const page = await source.list();            // the newest seven days: Today with its entries
 *   const older = await source.list("2026-10-09"); // the seven before that day
 */
import { dayKey, daysBefore } from "./model";
import {
  type DayEntries,
  type JournalDay,
  type JournalEntry,
  type JournalKind,
  type JournalParams,
  JournalRefusal,
  type JournalSource,
  type LiveHandlers,
  type RunDetail,
} from "./types";
import { isNotable } from "./words";

/** The days the sample covers, and a page's length. */
export const SAMPLE_DAYS = 28;
export const PAGE_DAYS = 7;

type Beat = { kind: JournalKind; p?: JournalParams; ref?: JournalEntry["ref"] };

/** A day's events, newest first, from a small set of stories that repeat with a different mix each day. */
const STORIES: Beat[][] = [
  [
    { kind: "task.finished", p: { title: "Lisbon flights", outcome: "Booked TAP 1331, $620" }, ref: { run: "r-lisbon" } },
    { kind: "approval.given", p: { act: "paying TAP $620", outcome: "Done" }, ref: { card: "c-tap" } },
    { kind: "connector.purchase", p: { merchant: "TAP", amount: "$620", what: "Lisbon flights" } },
    { kind: "memory.recalled", p: { subject: "Maya", n: 3 } },
    { kind: "task.started", p: { title: "Lisbon flights", what: "Ranked your 4 options" }, ref: { run: "r-lisbon" } },
    { kind: "memory.recalled", p: { subject: "your passport", n: 2 } },
  ],
  [
    { kind: "connector.sent", p: { to: "Dr. Leite’s office", what: "Cleaning next week" } },
    { kind: "task.finished", p: { title: "the dentist search", outcome: "Two take your insurance" }, ref: { run: "r-dentist" } },
    { kind: "memory.added", p: { subject: "your new dentist", topic: "Health" } },
    { kind: "memory.missed", p: { query: "dentist’s phone number" } },
    { kind: "task.started", p: { title: "the dentist search", what: "A morning next week" }, ref: { run: "r-dentist" } },
  ],
  [
    { kind: "routine.fired", p: { title: "the morning brief", outcome: "Done", when: "Weekdays at 7:00 AM" }, ref: { routine: "rt-brief", run: "r-brief" } },
    { kind: "connector.event", p: { what: "Dinner at Bar Alto", when: "Friday 7:30 PM" } },
    { kind: "task.completed", p: { title: "your passport renewal" } },
    { kind: "memory.edited", p: { subject: "your address", reason: "corrected" } },
  ],
  [
    { kind: "task.stopped", p: { title: "the Air Canada refund watch" }, ref: { run: "r-refund" } },
    { kind: "connector.shared", p: { what: "the Lisbon plan", who: "Maya" } },
    { kind: "approval.declined", p: { act: "deleting old receipts" }, ref: { card: "c-receipts" } },
    { kind: "routine.skipped", p: { title: "the weekly expenses", reason: "none of your devices was used for three days" }, ref: { routine: "rt-expenses" } },
    { kind: "memory.deleted", p: { subject: "an old phone number", reason: "asked" } },
  ],
  [
    { kind: "task.failed", p: { title: "the headphone search", reason: "bestbuy.ca wouldn’t let me check out" }, ref: { run: "r-sony" } },
    { kind: "approval.expired", p: { act: "sending expenses" }, ref: { card: "c-expenses" } },
    { kind: "task.created", p: { title: "the headphone search", what: "Under $400, in stock near you" }, ref: { run: "r-sony" } },
    { kind: "connector.connected", p: { provider: "Gmail", what: "read it and write drafts" } },
    { kind: "connector.deleted", p: { what: "two promotional emails" } },
    { kind: "memory.deleted", p: { subject: "Acme Robotics", reason: "outdated" } },
    { kind: "connector.disconnected", p: { provider: "Calendar" } },
  ],
];

const SUMMARIES = [
  "I booked your flight to Lisbon after you said yes.",
  "I found a dentist who takes your insurance and emailed their office.",
  "I ran your morning brief and put dinner at Bar Alto in your calendar.",
  "I stopped watching the Air Canada refund and shared the Lisbon plan with Maya.",
  "I couldn’t get the headphones through checkout, so I’m still looking.",
];

const MIN = 60_000;

/** The sample entries of a day, `daysAgo` before today; today's are all before `now`. */
function dayEntries(daysAgo: number, now: number): JournalEntry[] {
  const day = daysBefore(dayKey(now), daysAgo);
  const story = STORIES[daysAgo % STORIES.length];
  // a week out the days get shorter, a few have nothing
  if (daysAgo > 3 && daysAgo % 9 === 0) return [];
  const take = daysAgo === 0 ? story.length : Math.max(2, story.length - (daysAgo % 3));
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const dayStart = startOfToday.getTime() - daysAgo * 86_400_000;
  // today's newest is 20 minutes ago and each older one an hour or so earlier; other days run from late morning back
  const newest = daysAgo === 0 ? now - 20 * MIN : dayStart + 18 * 3_600_000 + (daysAgo % 4) * 15 * MIN;
  return story.slice(0, take).map((b, i) => ({
    id: `j-${day}-${String(i).padStart(2, "0")}`,
    at: Math.max(dayStart + MIN, newest - i * (57 + (i % 3) * 12) * MIN),
    day,
    kind: b.kind,
    ...(b.ref ? { ref: b.ref } : null),
    ...(b.p ? { p: b.p } : null),
  }));
}

function summarize(daysAgo: number, entries: readonly JournalEntry[]): string | undefined {
  if (entries.filter((e) => isNotable(e.kind)).length < 2) return undefined;
  const words = SUMMARIES[daysAgo % STORIES.length];
  // Today's reads as the day's own ("Today I booked …"); the others do not name the day
  return daysAgo === 0 ? `Today ${words}` : words;
}

type SampleRun = {
  title: string;
  brief: string;
  outcome: "done" | "failed" | "stopped";
  steps: string[];
  words?: { after: number; kind: "steer" | "told"; label: string }[];
  /** What the steps of that number were given and what came back (client protocol, rule 849). */
  calls?: Record<number, { call: string; result: string }>;
  helpers?: string[];
  parent?: string;
  /** What it found in one line, and its own first-person account of what happened (what the wire's debrief gives a real run). */
  summary?: string;
  debrief?: string;
};

/** The steps a long browser task takes in the sample: three sites, each opened, looked at, pressed through and typed into (client protocol, rule 849). */
const SITES = ["bbc.com/news", "reuters.com/world", "apnews.com/hub/top-news"] as const;
const SITE_MOVES: readonly (readonly [label: string, path: string])[] = [
  ["Looked at the page", ""],
  ["Clicked “Accept cookies”", ""],
  ["Looked at the page", ""],
  ["Clicked “Top stories”", "/top"],
  ["Looked at the page", "/top"],
  ["Scrolled down 1 screen", "/top"],
  ["Typed into “Search”", "/top"],
  ["Clicked “Search”", "/search"],
  ["Looked at the page", "/search"],
  ["Clicked “First result”", "/story"],
  ["Looked at the page", "/story"],
];

/** A made-up browser task of 130 steps, read the way the server pages them: the latest 50, or the 50 just older than `before` (rules 322 and 849). */
function longRun(before: string | undefined, at: number): RunDetail {
  const all: RunDetail["steps"] = [];
  for (const site of SITES) {
    all.push({ id: `m${all.length + 1}`, state: "done", label: `Opened ${site.split("/")[0]}`, at: 0, kind: "other", detail: site });
    for (let move = 0; all.length % 43 !== 0; move++) {
      const [label, path] = SITE_MOVES[move % SITE_MOVES.length] ?? SITE_MOVES[0]!;
      all.push({
        id: `m${all.length + 1}`,
        state: "done",
        label,
        at: 0,
        kind: "other",
        detail: `${site}${path}`,
        ...(label.startsWith("Looked") ? {} : { call: `${label}.` }),
        result: `${site.split("/")[0]} · ${path === "" ? "Top stories" : "Today’s headlines"}`,
      });
    }
  }
  all.push({ id: `m${all.length + 1}`, state: "done", label: "Looked at the page", at: 0, kind: "other", detail: SITES[2] });
  const timed = all.map((step, i) => ({ ...step, at: at - (all.length - i) * 20_000 }));
  const end = before === undefined ? timed.length : timed.findIndex((step) => step.id === before);
  const from = Math.max(0, end - 50);
  return {
    runId: "r-sites",
    title: "Top headlines on three sites",
    kind: "task",
    brief: "Open bbc.com, reuters.com and apnews.com and tell me the top headline on each.",
    steps: end < 0 ? [] : timed.slice(from, end),
    ...(from > 0 && end > 0 ? { earlier: true as const } : {}),
    outcome: "done",
    startedAt: at - (timed.length + 1) * 20_000,
    endedAt: at,
    summary: "Three headlines, one from each site.",
  };
}

/** What the sample's runs did, for the run sheet. */
const RUNS: Record<string, SampleRun> = {
  "r-lisbon": {
    title: "Lisbon flights",
    brief: "Find the best way to Lisbon on the 14th, under $700, and book it once you say yes.",
    outcome: "done",
    steps: ["Searched flights to Lisbon", "Ranked your 4 options", "Asked before paying TAP $620", "Booked TAP 1331"],
    // words that reached it while it worked, each after the step of that number
    words: [{ after: 1, kind: "steer", label: "Only after 10am" }],
    calls: {
      0: {
        call: 'sylo web search --query "nonstop flights to Lisbon on the 14th under $700"',
        result: "Four nonstops: TAP 1331 $620, TAP 1335 $688, Delta 252 $699, United 90 $705.",
      },
      1: { call: "sylo calc eval --expr 620 < 700", result: "true" },
    },
    helpers: ["r-lisbon-bags"],
    summary: "Booked TAP 1331 for $620.",
    debrief:
      "I ranked your four options and asked before paying. After you said yes I booked TAP 1331 for $620, the nonstop that leaves after 10am. Your confirmation is in your email.",
  },
  "r-lisbon-bags": {
    title: "baggage fees on TAP",
    brief: "Compare what a checked bag costs on the two nonstops.",
    outcome: "done",
    steps: ["Opened TAP’s baggage page", "Read the fees for a first and second bag"],
    parent: "r-lisbon",
  },
  "r-dentist": {
    title: "the dentist search",
    brief: "Find a dentist near you who takes your insurance, and ask about a morning next week.",
    outcome: "done",
    steps: ["Looked up dentists near you", "Checked which take your insurance", "Emailed Dr. Leite’s office"],
    summary: "Dr. Leite takes your insurance.",
    debrief:
      "I found three dentists near you, and Dr. Leite is the one who takes your insurance. I emailed the office to ask about a morning next week and I’m waiting on their reply.",
  },
  "r-brief": {
    title: "the morning brief",
    brief: "Every weekday at 7:00 AM, tell me what the day looks like.",
    outcome: "done",
    steps: ["Read your calendar", "Checked the weather", "Wrote your brief"],
  },
  "r-refund": {
    title: "the Air Canada refund watch",
    brief: "Keep an eye on the refund until it lands.",
    outcome: "stopped",
    steps: ["Checked the refund page"],
  },
  "r-sony": {
    title: "the headphone search",
    brief: "Find the Sony headphones under $400, in stock near you.",
    outcome: "failed",
    steps: ["Searched for the headphones", "Compared three shops", "Tried to check out at bestbuy.ca"],
    debrief:
      "Best Buy had the Sony headphones in stock near you, but its checkout would not load, so I couldn’t finish. Nothing was charged. I can try another shop.",
  },
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The sample, as a source: `now` is read on every call (the dev clock moves it). */
export function sampleSource(now: () => number, delay = { page: 450, day: 700 }): JournalSource {
  const listeners = new Set<LiveHandlers>();
  return {
    async list(before) {
      await wait(delay.page);
      const today = dayKey(now());
      // the first page starts at Today; the next ends the day before the one asked from
      const from = before ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${before}T00:00:00Z`)) / 86_400_000) + 1 : 0;
      const days: JournalDay[] = [];
      for (let i = from; i < Math.min(from + PAGE_DAYS, SAMPLE_DAYS); i++) {
        const entries = dayEntries(i, now());
        const summary = summarize(i, entries);
        days.push({
          day: daysBefore(today, i),
          count: entries.length,
          notable: entries.filter((e) => isNotable(e.kind)).length,
          ...(summary ? { summary, summaryAt: now() - i * 86_400_000 } : null),
          // Today comes with its entries; the others, summary and count only
          ...(i === 0 ? { entries } : null),
        });
      }
      return { days, more: from + PAGE_DAYS < SAMPLE_DAYS };
    },
    async day(day, _before): Promise<DayEntries> {
      await wait(delay.day);
      const today = dayKey(now());
      const ago = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000);
      return { entries: ago >= 0 && ago < SAMPLE_DAYS ? dayEntries(ago, now()) : [], more: false };
    },
    async run(runId, before): Promise<RunDetail> {
      await wait(delay.day);
      if (runId === "r-sites") return longRun(before, now());
      const known = RUNS[runId];
      if (!known) throw new JournalRefusal("unknown");
      const at = now();
      return {
        runId,
        title: known.title,
        kind: "task",
        brief: known.brief,
        steps: [
          ...known.steps.map((label, i) => ({
            id: `s${i + 1}`,
            state: (known.outcome === "failed" && i === known.steps.length - 1 ? "failed" : "done") as "failed" | "done",
            label,
            at: at - (known.steps.length - i) * MIN,
            ...(known.calls?.[i] ?? {}),
          })),
          // a minute after the step it follows, so it sits between that step and the next
          ...(known.words ?? []).map((w, i) => ({
            id: `w${i + 1}`,
            state: "done" as const,
            label: w.label,
            kind: w.kind,
            at: at - (known.steps.length - w.after) * MIN + MIN / 2,
          })),
        ],
        outcome: known.outcome,
        startedAt: at - (known.steps.length + 1) * MIN,
        endedAt: at,
        ...(known.parent === undefined ? null : { parent: known.parent }),
        ...(known.helpers === undefined ? null : { helpers: known.helpers }),
        ...(known.summary === undefined ? null : { summary: known.summary }),
        ...(known.debrief === undefined ? null : { debrief: known.debrief }),
      };
    },
    live(on) {
      listeners.add(on);
      return () => {
        listeners.delete(on);
      };
    },
  };
}
