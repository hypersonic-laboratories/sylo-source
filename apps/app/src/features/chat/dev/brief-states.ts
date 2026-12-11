/**
 * Dev states for the Brief card, one card alone in the chat (/chat?state=brief-<name>), to look at every state it can be in:
 *
 *   brief-cloudy        the morning one: a quiet cloudy day below zero, two things from the mail (the card people get at 7:30)
 *   brief-two-mail      the same with Gmail and Outlook both connected: the card can't tell which mail, so its mark is the plain glyph
 *   brief-<condition>   the same day under each sky: clear, partly, fog, drizzle, showers, rain, storm, snow, wind
 *   brief-night         a clear night (moon and stars); brief-night-partly the same with clouds
 *   brief-busy          six things, the most a day's brief holds (UI_LIMITS.briefItems), every kind but other
 *   brief-empty         nothing tracked and no theme: the weather alone
 *   brief-week          the week's brief; brief-month the month's
 */
import { BRIEF_CONDITIONS, type BriefCondition, briefBlock, type UiBrief } from "@sylo/protocol/client/ui";
import { type ConnectSeed, useConnectors } from "@/features/onboarding/connect/connectors";
import { ev, stream } from "@/mock/build";
import type { Scenario } from "@/mock/events";

import type { DevStates, LabRoute } from "./types";

type Day = Extract<UiBrief, { period: "day" }>;

const TIMES = ["Now", "8 am", "9 am", "10 am", "11 am", "12 pm", "1 pm", "2 pm", "3 pm", "4 pm", "5 pm", "6 pm"];
const TEMPS: Partial<Record<BriefCondition, number>> = { clear: 14, partly: 11, wind: 6, fog: 3, snow: -4, storm: 9 };
const PRECIP: Partial<Record<BriefCondition, number>> = { drizzle: 40, showers: 55, rain: 90, storm: 85, snow: 70 };

const MAIL: Day["items"] = [
  { kind: "other", title: "Your app review results are in", detail: "The store finished its review; one thing may need a fix", source: "email" },
  { kind: "other", title: "New sign-in on your Google account", detail: "New sign-in on an Apple device, recovery email", source: "email" },
];

const BUSY: Day["items"] = [
  { kind: "calendar", title: "Dentist", detail: "Dr. Okafor, 220 King St W", source: "calendar", time: "10 am" },
  { kind: "booking", title: "Dinner at Alo", detail: "Table for 2, confirmed", source: "email", time: "7:30 pm" },
  { kind: "package", title: "Headphones arrive today", detail: "UPS, out for delivery", source: "tracking", time: "by 8 pm" },
  { kind: "bill", title: "Hydro bill due", detail: "$84.12, autopay is off", source: "email", time: "Today" },
  { kind: "waiting", title: "Maya needs a yes for Saturday", detail: "She holds the table until 6 pm", source: "email", time: "6 pm" },
  { kind: "travel", title: "Flight to Lisbon on Friday", detail: "AC 832, check-in opens tomorrow", source: "email", time: "Fri" },
];

const day = (condition: BriefCondition, over: Partial<Day> & { night?: boolean } = {}): UiBrief => {
  const temp = TEMPS[condition] ?? -1;
  const precip = PRECIP[condition] ?? 0;
  const { night = false, ...rest } = over;
  return {
    period: "day",
    date: "2026-11-26",
    place: "Toronto",
    theme: { title: "Quiet day, mail alerts", motif: "slow" },
    weather: {
      condition,
      temp,
      high: temp + 5,
      low: temp - 3,
      precip,
      unit: "C",
      night,
      hours: TIMES.map((time, i) => ({ time, condition, temp: temp + Math.round(i / 2), precip })),
    },
    items: MAIL,
    ...rest,
  };
};

const week: UiBrief = {
  period: "week",
  date: "2026-11-23",
  place: "Toronto",
  theme: { title: "Trip week", motif: "travel" },
  days: (["cloudy", "rain", "snow", "partly", "clear", "wind", "fog"] as const).map((condition, i) => ({
    date: `2026-11-${23 + i}`,
    condition,
    high: 3 + i,
    low: -4 + i,
    precip: PRECIP[condition] ?? 0,
    items: BUSY.slice(i, i + (i % 3)),
  })),
};

const month: UiBrief = {
  period: "month",
  date: "2026-11-26",
  place: "Toronto",
  theme: { title: "A full December ahead", motif: "busy" },
  condition: "snow",
  summary: "Mostly cloudy and cold, with snow on a few days.",
  dates: [
    { date: "2026-11-27", kind: "travel", title: "Flight to Lisbon", source: "email" },
    { date: "2026-11-28", kind: "booking", title: "Dinner at Alo", source: "email" },
    { date: "2026-11-30", kind: "bill", title: "Rent due", source: "email" },
    { date: "2026-11-12", kind: "calendar", title: "Dentist", source: "calendar" },
  ],
};

const one = (id: string, brief: UiBrief): Scenario => {
  const words = stream(200, `\`\`\`sylo-ui\n${briefBlock(brief)}\n\`\`\``, 31, 46);
  return { id, events: [ev(0, { type: "turn.started", trigger: "message" }), ...words.events, ev(words.end + 200, { type: "turn.completed" })] };
};

const BRIEFS: Record<string, UiBrief> = {
  "brief-cloudy": day("cloudy"),
  "brief-two-mail": day("cloudy"),
  ...Object.fromEntries(
    BRIEF_CONDITIONS.filter((c) => c !== "cloudy").map((c) => [
      `brief-${c}`,
      day(c, { theme: { title: "Busy Thursday", motif: "busy" }, items: BUSY.slice(0, 2) }),
    ]),
  ),
  "brief-night": day("clear", { night: true, theme: { title: "A calm evening", motif: "slow" }, items: BUSY.slice(1, 2) }),
  "brief-night-partly": day("partly", { night: true, theme: { title: "A calm evening", motif: "slow" }, items: BUSY.slice(1, 2) }),
  "brief-busy": day("partly", { theme: { title: "Busy Thursday", motif: "busy" }, items: BUSY }),
  "brief-empty": (() => {
    const { theme: _theme, ...rest } = day("cloudy", { items: [] }) as Day;
    return rest;
  })(),
  "brief-week": week,
  "brief-month": month,
};

/** The mail the sample person has connected: Gmail, so an item's mark is its logo; Gmail and Outlook both for `brief-two-mail`, whose mark is the plain glyph. */
const MAIL_OF: Record<string, ConnectSeed> = { "brief-two-mail": "both" };

export const DEV: DevStates = Object.fromEntries(
  Object.entries(BRIEFS).map(([name, brief]) => [
    name,
    (ctx) => {
      useConnectors.getState().seed(MAIL_OF[name] ?? "gmail");
      ctx.seed(one(name, brief));
    },
  ]),
);

export const LAB: LabRoute[] = Object.keys(BRIEFS).map((name) => ({ href: `/chat?state=${name}`, label: `brief · ${name.slice("brief-".length)}` }));
