/**
 * Your calendar and Sylo's dated promises, as the sample Today reads them: the same weeks Things,
 * Chat and Mepedia tell (the Tuesday team call and Maya's Thursday cello from your Calendar, the
 * dentist on Oct 6, Friday's dinner for four, the Lisbon offsite, Pepper's drop-off at Nora's and
 * her monthly pill, the refund Air Canada promised by Oct 5). Computed from the clock you pass,
 * like Things.
 *
 *   agendaFor(now, startOfDay(now), 1)   // today's items, in time order
 *   agendaFor(now, startOfDay(now) + DAY, 6)  // the next days
 *
 * What's from your Calendar says so (`from: 'calendar'`); what Sylo added (a reminder it promised, a
 * date something is due, a time it keeps clear) says that instead. Samples: the page's footnote says so.
 */

import { t } from "@lingui/core/macro";
import { DAY, dayAt, startOfDay } from "../things/time";

/** `routine`: a signed-in build's routine, at its next time (./live-day.ts). */
export type AgendaKind = "event" | "reminder" | "due" | "kept" | "routine";

export type AgendaItem = {
  id: string;
  kind: AgendaKind;
  title: string;
  /** When it starts (ms epoch); all-day items start at midnight. */
  at: number;
  end?: number;
  allDay?: boolean;
  where?: string;
  /** From your Calendar, or something Sylo added. */
  from: "calendar" | "sylo";
  /** One honest line about it ("Table not booked yet", "Waits on your yes"). */
  note?: string;
  /** Its thing in Things, or its page in Mepedia (a tap opens it). */
  thingId?: string;
  pageId?: string;
  /** A routine's id: a tap opens Tasks' Routines. */
  routineId?: string;
  /** It repeats: how, in words ("every Sunday", "on the 3rd of every month"). */
  repeat?: string;
};

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

/** The story's fixed dates (2026), as in Things. */
const fixed = (month: number, day: number, hour = 0, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();

/** Weekdays (0 Sunday … 6 Saturday) of the recurring items. */
const WEEKLY: {
  id: string;
  weekday: number;
  title: string;
  h: number;
  m: number;
  minutes: number;
  where?: string;
  kind: AgendaKind;
  from: "calendar" | "sylo";
  note?: string;
  pageId?: string;
}[] = [
  { id: "teamcall", weekday: 2, title: "Team call", h: 9, m: 0, minutes: 60, kind: "event", from: "calendar", where: "Arbour Studio", pageId: "arbour" },
  { id: "cello", weekday: 4, title: "Maya’s cello lesson", h: 16, m: 30, minutes: 45, kind: "event", from: "calendar", pageId: "maya" },
  {
    id: "run",
    weekday: 0,
    title: "Run with Sam",
    h: 8,
    m: 0,
    minutes: 90,
    kind: "kept",
    from: "sylo",
    note: "I keep Sunday mornings clear",
    pageId: "running",
  },
];

/** Monthly, on a day of the month (a reminder Sylo keeps for you). */
const MONTHLY: {
  id: string;
  date: number;
  title: string;
  h: number;
  m: number;
  kind: AgendaKind;
  from: "calendar" | "sylo";
  note?: string;
  pageId?: string;
}[] = [
  {
    id: "pepper-pill",
    date: 3,
    title: "Give Pepper her heartworm pill",
    h: 18,
    m: 0,
    kind: "reminder",
    from: "sylo",
    note: "On the 3rd of every month, as you asked",
    pageId: "pepper",
  },
];

/**
 * Everything in [from, from + days·DAY), in time order (all-day items first on their day).
 * `calendar: false` leaves out what only your Calendar knows (it couldn't be read).
 */
export function agendaFor(now: number, from: number, days: number, calendar = true): AgendaItem[] {
  const start = startOfDay(from);
  const end = start + days * DAY;
  const items: AgendaItem[] = [];
  const within = (at: number) => at >= start && at < end;

  // weekly, from your Calendar (and the run Sylo keeps clear)
  for (let d = 0; d < days; d++) {
    const dayStart = start + d * DAY;
    const wd = new Date(dayStart).getDay();
    for (const w of WEEKLY) {
      if (w.weekday !== wd) continue;
      const at = new Date(dayStart).setHours(w.h, w.m, 0, 0);
      items.push({
        id: `${w.id}-${dayStart}`,
        kind: w.kind,
        title: w.title,
        at,
        end: at + w.minutes * 60_000,
        where: w.where,
        from: w.from,
        note: w.note,
        pageId: w.pageId,
        repeat: `every ${WEEKDAY_NAMES[w.weekday]}`,
      });
    }
  }

  // monthly, from Sylo
  for (let d = 0; d < days; d++) {
    const dayStart = start + d * DAY;
    for (const mo of MONTHLY) {
      if (new Date(dayStart).getDate() !== mo.date) continue;
      const at = new Date(dayStart).setHours(mo.h, mo.m, 0, 0);
      items.push({
        id: `${mo.id}-${dayStart}`,
        kind: mo.kind,
        title: mo.title,
        at,
        from: mo.from,
        note: mo.note,
        pageId: mo.pageId,
        repeat: `on the ${ordinal(mo.date)} of every month`,
      });
    }
  }

  // this week's Friday dinner (the errand Sylo is on): the next Friday from now, 8 PM
  const toFriday = (5 - new Date(now).getDay() + 7) % 7;
  const dinner = dayAt(now, toFriday, 20);
  if (within(dinner))
    items.push({
      id: "dinner",
      kind: "event",
      title: t`Dinner for four`,
      at: dinner,
      end: dinner + 2 * 3_600_000,
      from: "sylo",
      note: t`No table yet: I’m choosing between Casa Lume and Bar Alto`,
      thingId: "dinner",
      pageId: "casalume",
    });

  // dated, from the story
  const dated: AgendaItem[] = [
    {
      id: "refund-due",
      kind: "due",
      title: t`Air Canada refund due`,
      at: fixed(10, 5),
      allDay: true,
      from: "sylo",
      note: t`They promised it by today. I check every 6 hours`,
      thingId: "refund",
      pageId: "aircanada",
    },
    {
      id: "cleaning",
      kind: "event",
      title: t`Dental cleaning`,
      at: fixed(10, 6, 15, 30),
      end: fixed(10, 6, 16, 30),
      where: "Bloor Dental",
      from: "calendar",
      note: t`I found two mornings next week if you’d rather move it`,
      thingId: "dentist",
      pageId: "dentist",
    },
    {
      id: "dropoff",
      kind: "reminder",
      title: t`Drop Pepper at Nora’s`,
      at: fixed(10, 11, 17, 0),
      where: "Leslieville",
      from: "sylo",
      note: t`You asked me to remind you`,
      pageId: "pepper",
    },
    {
      id: "lisbon",
      kind: "event",
      title: t`Lisbon offsite`,
      at: fixed(10, 12),
      end: fixed(10, 16),
      allDay: true,
      from: "sylo",
      note: t`TAP 1331 waits on your yes`,
      thingId: "lisbon",
      pageId: "lisbon",
    },
    {
      id: "passport",
      kind: "due",
      title: t`Maya’s passport expected`,
      at: fixed(10, 16),
      allDay: true,
      from: "sylo",
      note: t`Passport Canada’s estimate. I check every morning`,
      thingId: "passport",
      pageId: "maya",
    },
    {
      id: "birthday-plan",
      kind: "reminder",
      title: t`Plan Maya’s birthday`,
      at: fixed(10, 20, 9, 0),
      from: "sylo",
      note: t`Two weeks before she turns 12, as you asked`,
      pageId: "birthday",
    },
  ];
  for (const it of dated) if (within(it.at) || (it.allDay && it.end && it.at < end && it.end > start)) items.push(it);

  return items.filter((a) => calendar || a.from !== "calendar").sort((a, b) => Number(!!b.allDay) - Number(!!a.allDay) || a.at - b.at);
}
