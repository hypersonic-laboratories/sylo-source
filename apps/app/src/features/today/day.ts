/**
 * Your day, as one timeline: what Sylo did since midnight, what it's doing now, what's on your
 * calendar and what Sylo will do before the day ends. Computed from Things (the same checks and
 * errands, at the same times), the agenda (agenda.ts) and what you changed on Today with a swipe
 * (edits.ts); pure, so the same clock reads the same.
 *
 *   const day = buildDay(things, now)
 *   day.earlier   // receipts since midnight, newest last (a check, an errand's steps summed up)
 *   day.now       // what's running right now (an errand's current step, a check you asked for)
 *   day.later     // the rest of today: your events, Sylo's next checks, reminders
 *   day.allDay    // today's all-day items (a due date, a trip day)
 *
 * Grouping (say it once): an errand's steps today become ONE receipt ("Found 4 flights to
 * Lisbon · 6 steps · 3 sites"), the way the Work Ledger folds; a watch's looks stay one row each,
 * because each look found something.
 */

import type { SampleThing as Thing } from "@/features/things/types";
import { DAY, HOUR, looks, startOfDay } from "../things/time";

import type { AgendaItem } from "./agenda";
import type { MomentMark, MomentOpen } from "./live-day";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const agendaFor = __DEV__ ? (require("./agenda") as typeof import("./agenda")).agendaFor : () => [];

export type DayRow =
  /**
   * A look Sylo took (done) or will take (upcoming), for a watch in Things. `skipped`: you passed
   * over this one look; `asked`: a look you asked for with Check now.
   */
  | {
      kind: "look";
      id: string;
      at: number;
      done: boolean;
      label: string;
      found?: string;
      site?: string;
      thingId: string;
      thing: string;
      skipped?: boolean;
      asked?: boolean;
    }
  /** An errand's steps today, summed up into one receipt. */
  | { kind: "work"; id: string; at: number; label: string; steps: number; sites: string[]; thingId: string; thing: string }
  /** The step an errand is on right now, or a check you asked for that's running. */
  | { kind: "doing"; id: string; at: number; label: string; thingId: string; thing: string }
  /** Something on your calendar, or a reminder or a kept time from Sylo (`done`/`movedFrom`: your edits). */
  | { kind: "agenda"; id: string; at: number; item: AgendaItem; done?: number; movedFrom?: number }
  /**
   * A signed-in build's moment (./live-day.ts): a run that ended, notes kept, a page written, a sticker earned, what's running now, a
   * routine's next time. Its words are worked out already; `open` says where a press leads.
   */
  | { kind: "moment"; id: string; at: number; mark: MomentMark; title: string; sub?: string; open?: MomentOpen };

export type Day = { earlier: DayRow[]; now: DayRow[]; later: DayRow[]; allDay: AgendaItem[] };

/** What you changed on Today, moment by moment (never the thing itself: that's Things' page). */
export type DayEdits = {
  /** Upcoming looks you skipped: row id → when you skipped it. */
  skipped: Readonly<Record<string, number>>;
  /** Looks you asked for (Check now), each a receipt at the time it finished. */
  checked: readonly { id: string; thingId: string; at: number }[];
  /** A look you asked for that's still running: thing id → when it started. */
  checking: Readonly<Record<string, number>>;
  /** Reminders you marked done: agenda id → when. */
  done: Readonly<Record<string, number>>;
  /** Reminders you moved: agenda id → the new time. */
  moved: Readonly<Record<string, number>>;
};

export const NO_EDITS: DayEdits = { skipped: {}, checked: [], checking: {}, done: {}, moved: {} };

/** What an errand's work today adds up to, in Sylo's words (the thing's own receipt line). */
const WORK: Record<string, string> = {
  lisbon: "Found 4 flights to Lisbon",
  dinner: "Started on dinner for four",
  dentist: "Found 2 morning slots at Bloor Dental",
};

/** A look's label while it runs: "Checked aircanada.com" → "Checking aircanada.com". */
export function running(label: string): string {
  return label
    .replace(/^Checked /, "Checking ")
    .replace(/^Compared /, "Comparing ")
    .replace(/^Read /, "Reading ");
}

export function buildDay(things: readonly Thing[], now: number, calendar = true, edits: DayEdits = NO_EDITS): Day {
  const start = startOfDay(now);
  const end = start + DAY;
  const earlier: DayRow[] = [];
  const later: DayRow[] = [];
  const doing: DayRow[] = [];
  const today = (at: number) => at >= start && at < end;

  for (const t of things) {
    // a watch: each look today (done), and the looks still to come before midnight
    if (t.state === "watching" && t.cadence) {
      const c = t.cadence;
      const l = looks(c, now);
      l.recent.forEach((at, i) => {
        if (!today(at)) return;
        earlier.push({
          kind: "look",
          id: `${t.id}-look-${at}`,
          at,
          done: true,
          label: c.lookLabel,
          found: c.found[Math.min(i, c.found.length - 1)],
          site: c.lookSite,
          thingId: t.id,
          thing: t.title,
        });
      });
      for (let at = l.next; at < end; at += c.every * HOUR) {
        const id = `${t.id}-next-${at}`;
        later.push({ kind: "look", id, at, done: false, label: c.lookLabel, site: c.lookSite, thingId: t.id, thing: t.title, skipped: !!edits.skipped[id] });
      }
      // the looks you asked for: running now, then a receipt like any other (what the latest look found)
      if (edits.checking[t.id] !== undefined)
        doing.push({ kind: "doing", id: `${t.id}-checking`, at: now, label: running(c.lookLabel), thingId: t.id, thing: t.title });
      for (const k of edits.checked) {
        // (no "after now" test: the page's clock ticks by the minute, a look you asked for just finished)
        if (k.thingId !== t.id || !today(k.at)) continue;
        earlier.push({
          kind: "look",
          id: k.id,
          at: k.at,
          done: true,
          label: c.lookLabel,
          found: c.found[0],
          site: c.lookSite,
          thingId: t.id,
          thing: t.title,
          asked: true,
        });
      }
    }
    // an errand: its steps today as one receipt, and the step it's on now
    const todays = t.steps.filter((s) => today(s.at) && s.at <= now);
    if (todays.length && !t.cadence) {
      const sites = [...new Set(todays.map((s) => s.site).filter((x): x is string => !!x))];
      const first = Math.min(...todays.map((s) => s.at));
      earlier.push({ kind: "work", id: `${t.id}-work`, at: first, label: WORK[t.id] ?? t.title, steps: todays.length, sites, thingId: t.id, thing: t.title });
    }
    if (t.state === "on" && t.doing) doing.push({ kind: "doing", id: `${t.id}-doing`, at: now, label: t.doing.label, thingId: t.id, thing: t.title });
  }

  const agenda = agendaFor(now, start, 1, calendar);
  const allDay = agenda.filter((a) => a.allDay);
  for (const a of agenda) {
    if (a.allDay) continue;
    const moved = edits.moved[a.id];
    const at = moved ?? a.at;
    const row: DayRow = {
      kind: "agenda",
      id: a.id,
      at,
      item: moved === undefined ? a : { ...a, at },
      done: edits.done[a.id],
      movedFrom: moved === undefined ? undefined : a.at,
    };
    // an event that has ended is history; one that's on now (or hasn't started) is still ahead
    if ((a.end ?? at) <= now) earlier.push(row);
    else later.push(row);
  }

  const byTime = (a: DayRow, b: DayRow) => a.at - b.at;
  return { earlier: earlier.sort(byTime), now: doing, later: later.sort(byTime), allDay };
}

/** The next few days (tomorrow onward), grouped by day: what's on, from the agenda. */
export function comingUp(now: number, days = 6, calendar = true): { day: number; items: AgendaItem[] }[] {
  const from = startOfDay(now) + DAY;
  const items = agendaFor(now, from, days, calendar);
  const out: { day: number; items: AgendaItem[] }[] = [];
  for (let d = 0; d < days; d++) {
    const day = from + d * DAY;
    const on = items.filter((a) => (a.allDay ? a.at <= day && (a.end ?? a.at + DAY) > day : a.at >= day && a.at < day + DAY));
    if (on.length) out.push({ day, items: on });
  }
  return out;
}
