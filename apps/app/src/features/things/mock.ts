/**
 * Mock Things: one believable week, told in Sylo's voice and tied to the chat scenario (the Lisbon
 * flight errand in src/mock/scenarios.ts: the same four flights, the same pick, the same $620, and
 * "Book TAP 1331." is the exact line that starts the money approval in Chat).
 *
 *   buildThings(Date.now(), 'default')   // the story; also 'needs' | 'done' | 'empty'
 *
 * Times are computed from the clock you pass (relative days, cadence slots), so "checked 12:04 PM ·
 * next 6 PM" always reads true to the device. The trip, the refund filing and the passport dates
 * are the story's fixed dates (October 2026), as in Chat.
 *
 * Honesty: these are samples. Nothing here watches, checks, books or pays anything;
 * the list's footnote says so. Every action on the screen is real inside the app: "Open in Chat"
 * puts the draft in the composer (never sends it), Stop watching / Mark done move the thing for
 * real (with Undo), and "Book TAP 1331." really starts the demo approval in Chat.
 */
import { BOOK_PROMPT, FLIGHT_PROMPT } from "@/mock/scenarios";

import { DAY, dayAt, HOUR, MINUTE, weekday } from "./time";
import type { SampleThing as Thing, ThingStep } from "./types";

export type ThingsDevSet = "default" | "needs" | "idle" | "many" | "hundreds" | "done" | "empty" | "origins";

/** Oct 2026, the story's fixed dates (the trip is Mon Oct 12 – Thu Oct 15, as in Chat's flight cards). */
const fixed = (month: number, day: number, hour = 9, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();

const step = (id: string, label: string, at: number, extra: Partial<ThingStep> = {}): ThingStep => ({ id, label, at, state: "done", ...extra });

export function buildThings(now: number, set: ThingsDevSet = "default"): Thing[] {
  if (set === "empty") return [];
  const ago = (m: number) => now - m * MINUTE;

  // ── Needs you ────────────────────────────────────────────────────────────────────────────────
  // the flight errand from Chat: it ran ~50 minutes ago and ended on Sylo's pick
  const flightAt = ago(52);
  const lisbon: Thing = {
    id: "lisbon",
    title: "Lisbon, Oct 12–15",
    kind: "errand",
    state: "needs",
    line: "TAP 1331 is my pick: nonstop, $620 round trip, aisle seats both ways. Say yes and I’ll book it.",
    lineAt: flightAt + 22_000,
    ask: "Your yes",
    progress: 85,
    next: "Say yes in Chat and I’ll hold the seats on tap.pt, then ask you to approve the $620. Nothing is paid before you do.",
    origin: { text: FLIGHT_PROMPT, at: flightAt - 4_000 },
    facts: [
      { label: "Flight", value: "TAP 1331 · nonstop" },
      { label: "Out", value: "Mon, Oct 12 · 9:05 AM from YYZ" },
      { label: "Back", value: "Thu, Oct 15" },
      { label: "Seats", value: "Aisle 14C both ways" },
      { label: "Price", value: "$620 round trip" },
    ],
    steps: [
      step("rank", "Ranked your 4 options", flightAt + 21_000, { actions: ["TAP 1331 first: nonstop, lowest fare, earliest arrival"] }),
      step("filter", "Dropped red-eyes and middle seats", flightAt + 18_000, { actions: ["Removed 19 overnight flights", "Kept 4 with aisle seats"] }),
      step("sky", "Compared prices on skyscanner.net", flightAt + 15_000, { site: "skyscanner.net", actions: ["Matched 23 fares", "Found 2 lower prices"] }),
      step("ac", "Checked fares on aircanada.com", flightAt + 11_000, { site: "aircanada.com", actions: ["Searched YYZ to LIS", "Read 9 fares"] }),
      step("tap", "Searched flights on tap.pt", flightAt + 7_000, {
        site: "tap.pt",
        actions: ["Filled Toronto to Lisbon", "Chose Oct 12–15", "Read 14 fares"],
      }),
      step("notes", "Read your travel facts", flightAt + 3_000, { actions: ["Home airport YYZ", "Aisle seat", "No overnight flights"] }),
    ],
    // the exact words that start the demo approval in Chat (mock routing: "book…" → the book scenario)
    draft: BOOK_PROMPT,
  };

  // ── On it ────────────────────────────────────────────────────────────────────────────────────
  const dinnerAt = ago(34);
  const dinner: Thing = {
    id: "dinner",
    title: "Dinner for 4, Friday",
    kind: "errand",
    state: "on",
    progress: 60,
    brief: "Find a table for four on Friday at 8 PM somewhere with a quiet room, and bring you the best one with its booking page ready.",
    line: "Casa Lume and Bar Alto both have a table for four at 8 PM. I’m reading reviews to find the quieter room.",
    lineAt: ago(6),
    next: "I’ll bring you the quieter one with its booking page ready. Nothing is booked until you say yes.",
    doing: { label: "Reading reviews of Casa Lume" },
    origin: { text: "Book a table for four this Friday at 8 PM, somewhere quiet near me.", at: dinnerAt },
    facts: [
      { label: "When", value: "Friday · 8 PM" },
      { label: "Table", value: "Four people" },
      { label: "Wants", value: "Quiet, within 2 km of home" },
      { label: "Shortlist", value: "Casa Lume, Bar Alto" },
    ],
    steps: [
      step("reviews-alto", "Read reviews of Bar Alto", ago(6), { actions: ["41 reviews", "“Loud after 9” came up 6 times"] }),
      step("search", "Searched tables on opentable.com", ago(31), {
        site: "opentable.com",
        actions: ["Friday, 8 PM, 4 people", "Read 14 places", "2 fit your facts"],
      }),
      step("notes", "Read your facts on restaurants", ago(33), { actions: ["Quiet rooms", "Sam doesn’t eat shellfish"] }),
    ],
    draft: "Any news on a table for Friday?",
  };

  const dentistOn: Thing = {
    id: "dentist",
    title: "Dentist, a morning next week",
    kind: "errand",
    state: "on",
    progress: 35,
    brief: "Find a morning next week for your cleaning that doesn’t clash with your calendar, and ask before moving anything.",
    line: "Bloor Dental has Tuesday 9:30 AM and Thursday 10 AM next week. I’m checking both against your calendar.",
    lineAt: ago(18),
    next: "I’ll ask you before I move anything. Your cleaning stays on Oct 6 until you say so.",
    doing: { label: "Checking your calendar" },
    origin: { text: "Move my dentist appointment to any morning next week.", at: ago(26) },
    facts: [
      { label: "Now", value: "Tue, Oct 6 · 3:30 PM, cleaning" },
      { label: "Wants", value: "Any morning next week" },
      { label: "Open", value: "Tue 9:30 AM, Thu 10 AM" },
    ],
    steps: [
      step("slots", "Found 2 morning slots on bloordental.ca", ago(18), {
        site: "bloordental.ca",
        actions: ["Opened the booking page", "Read next week", "Tue 9:30 AM, Thu 10 AM"],
      }),
    ],
    draft: "Which morning works best for the dentist?",
  };

  // ── Watching ─────────────────────────────────────────────────────────────────────────────────
  const refund: Thing = {
    id: "refund",
    title: "Air Canada refund",
    kind: "watch",
    state: "watching",
    line: "Still processing. Air Canada promised it within 7 business days of Sep 24, so it’s due by Monday, Oct 5.",
    lineAt: 0, // the latest look (from the cadence)
    origin: { text: "Get my money back for the cancelled Montreal flight.", at: fixed(9, 24, 14, 5) },
    facts: [
      { label: "Amount", value: "$386.40 to Visa ···· 4242" },
      { label: "Filed", value: "Thu, Sep 24" },
      { label: "Due by", value: "Mon, Oct 5" },
      { label: "Status", value: "Processing" },
    ],
    cadence: {
      every: 6,
      anchor: 0,
      words: "every 6 hours",
      until: "until it lands",
      looks: 31,
      lookLabel: "Checked aircanada.com",
      lookSite: "aircanada.com",
      found: ["Still processing"],
    },
    steps: [
      step("filed", "Asked Air Canada for a refund", fixed(9, 24, 14, 14), {
        site: "aircanada.com",
        actions: ["Opened booking AC 412", "Chose refund to your card", "Sent after your yes"],
      }),
    ],
    draft: "What’s the latest on my Air Canada refund?",
  };

  const watchFrom = now - 4 * DAY - 2 * HOUR;
  const headphones: Thing = {
    id: "headphones",
    title: "Sony WH-1000XM6 under $400",
    kind: "watch",
    state: "watching",
    line: `Lowest so far is $419 at bestbuy.ca, down $30 since ${weekday(watchFrom)}. Your line is $400.`,
    lineAt: 0,
    origin: { text: "Watch the Sony WH-1000XM6 and tell me if it drops under $400.", at: watchFrom },
    facts: [
      { label: "Item", value: "Sony WH-1000XM6, black" },
      { label: "Your line", value: "Under $400" },
      { label: "Lowest", value: "$419 at bestbuy.ca" },
      { label: "Stores", value: "bestbuy.ca, amazon.ca, sony.ca" },
    ],
    series: { unit: "$", points: [449, 449, 449, 439, 439, 429, 429, 419, 419], line: 400, lineLabel: "Your line" },
    cadence: {
      every: 12,
      anchor: 9,
      words: "twice a day",
      until: "until it’s under $400",
      looks: 9,
      lookLabel: "Compared 3 stores",
      lookSite: "bestbuy.ca",
      // newest first, matching the series read backwards
      found: [
        "$419 at bestbuy.ca",
        "$419 at bestbuy.ca",
        "$429 at amazon.ca",
        "$429 at amazon.ca",
        "$439 at bestbuy.ca",
        "$439 at bestbuy.ca",
        "$449 everywhere",
      ],
    },
    steps: [],
    draft: "Is $419 a good price for the Sony WH-1000XM6?",
  };

  const passport: Thing = {
    id: "passport",
    title: "Maya’s passport renewal",
    kind: "watch",
    state: "watching",
    line: "Passport Canada still shows it as in progress. Renewals take about 20 business days, so I expect it around Oct 16.",
    lineAt: 0,
    origin: { text: "Keep an eye on Maya’s passport renewal.", at: fixed(9, 18, 19, 40) },
    facts: [
      { label: "For", value: "Maya" },
      { label: "Received", value: "Fri, Sep 18" },
      { label: "Expected", value: "Around Fri, Oct 16" },
      { label: "Status", value: "In progress" },
    ],
    cadence: {
      every: 24,
      anchor: 8,
      words: "every morning",
      until: "until it’s mailed",
      looks: 14,
      lookLabel: "Checked canada.ca",
      lookSite: "canada.ca",
      found: ["In progress"],
    },
    steps: [],
    draft: "Any news on Maya’s passport?",
  };

  const lenses: Thing = {
    id: "lenses",
    title: "Contact lenses",
    kind: "chore",
    state: "watching",
    line: "Your next box is due Nov 14. A week before, I’ll find the best price and ask you before ordering.",
    lineAt: now - 49 * DAY,
    next: "I’ll compare 3 stores and ask you before ordering. Nothing is bought without your yes.",
    nextAt: dayAt(now, 36, 9),
    repeat: "every 3 months",
    origin: { text: "Reorder my contact lenses every 3 months.", at: fixed(5, 14, 20, 0) },
    facts: [
      { label: "Lenses", value: "Acuvue Oasys, 6 pack" },
      { label: "Last box", value: "Aug 14 · $96 from clearly.ca" },
      { label: "Next due", value: "Sat, Nov 14" },
    ],
    steps: [
      step("order", "Ordered a box on clearly.ca", fixed(8, 14, 20, 6), {
        site: "clearly.ca",
        actions: ["$96, the lowest of 3 stores", "Ordered after your yes"],
      }),
    ],
    draft: "Order my contact lenses now instead of in November.",
  };

  // ── Done ─────────────────────────────────────────────────────────────────────────────────────
  const visit = dayAt(now, -3, 10);
  const tap: Thing = {
    id: "tap",
    title: "Kitchen tap fixed",
    kind: "errand",
    state: "done",
    line: `Done. Dan from Northside Plumbing replaced the cartridge on ${weekday(visit)} at 10 AM, and you said the drip has stopped.`,
    lineAt: dayAt(now, -3, 11, 20),
    closedAt: dayAt(now, -3, 11, 20),
    receipt: "Kitchen tap fixed",
    origin: { text: "The kitchen tap won’t stop dripping. Can you get someone in this week?", at: dayAt(now, -6, 8, 15) },
    facts: [
      { label: "Who", value: "Northside Plumbing" },
      { label: "When", value: `${weekday(visit)} · 10 AM` },
      { label: "Cost", value: "$180, paid to them on the day" },
    ],
    steps: [
      step("confirm", "Heard from you that the drip stopped", dayAt(now, -3, 11, 20)),
      step("book", `Booked Northside Plumbing for ${weekday(visit)} 10 AM`, dayAt(now, -6, 9, 2), {
        site: "homestars.com",
        actions: ["Booked after your yes"],
      }),
      step("compare", "Compared 3 plumbers on homestars.com", dayAt(now, -6, 8, 40), {
        site: "homestars.com",
        actions: ["Read 62 reviews", "Northside: earliest, $180 flat"],
      }),
    ],
    draft: "The kitchen tap is dripping again.",
  };

  const expenses: Thing = {
    id: "expenses",
    title: "Travel expenses sent",
    kind: "errand",
    state: "done",
    line: "Sent to Priya in finance with 6 receipts, $1,284.60 in total, after your yes.",
    lineAt: dayAt(now, -2, 16, 48),
    closedAt: dayAt(now, -2, 16, 48),
    receipt: "Travel expenses sent",
    origin: { text: "Fill in the travel reimbursement form with my Montreal receipts.", at: dayAt(now, -2, 15, 30) },
    facts: [
      { label: "To", value: "Priya, finance" },
      { label: "Receipts", value: "6" },
      { label: "Total", value: "$1,284.60" },
    ],
    steps: [
      step("send", "Sent the form to Priya", dayAt(now, -2, 16, 48), { actions: ["Sent after your yes"] }),
      step("fill", "Filled in the reimbursement form", dayAt(now, -2, 15, 52), { actions: ["Read 6 receipts", "Matched them to the trip dates"] }),
    ],
    draft: "Did Priya approve my travel expenses?",
  };

  const stoppedAt = dayAt(now, -5, 18, 12);
  const tickets: Thing = {
    id: "tickets",
    title: "Raptors tickets, lower bowl",
    kind: "watch",
    state: "stopped",
    before: "watching",
    line: `You stopped this one on ${weekday(stoppedAt)}. The lowest pair I saw was $310 on ticketmaster.ca.`,
    lineAt: stoppedAt,
    closedAt: stoppedAt,
    receipt: "Stopped watching Raptors tickets",
    origin: { text: "Find two tickets for the Raptors home game next Saturday, lower bowl.", at: dayAt(now, -9, 12, 0) },
    facts: [
      { label: "Game", value: "Raptors home game" },
      { label: "Seats", value: "Two, lower bowl" },
      { label: "Lowest", value: "$310 a pair" },
    ],
    steps: [
      step("stop", "Stopped watching when you asked", stoppedAt),
      step("last", "Compared prices on ticketmaster.ca", stoppedAt - 3 * HOUR, { site: "ticketmaster.ca", actions: ["Lowest pair $310, section 112"] }),
    ],
    draft: "Start watching Raptors tickets again.",
  };

  // a task a Code session started on a computer: its row says "from Code"
  const login: Thing = {
    id: "login",
    title: "Login test fixed in sylo-cloud",
    kind: "errand",
    state: "done",
    line: "The failing login test passed after the session changed the token's expiry check.",
    lineAt: dayAt(now, -1, 11, 20),
    closedAt: dayAt(now, -1, 11, 20),
    receipt: "Login test fixed",
    source: { app: "remote", by: "app", computer: "mac-studio", session: "s9" },
    origin: { text: "Fix the failing login test.", at: dayAt(now, -1, 10, 40) },
    facts: [{ label: "Where", value: "sylo-cloud, on Mac Studio" }],
    steps: [step("fix", "Changed the token's expiry check", dayAt(now, -1, 11, 20), { actions: ["Ran the login tests: 14 passed"] })],
    draft: "What did the Code session change?",
  };

  // ── the dev sets ─────────────────────────────────────────────────────────────────────────────
  if (set === "origins") {
    // where each came from: the chat (says nothing), a routine, a Remote session and a hub app
    // a firing of a routine that is on its errand now
    const digest: Thing = {
      ...dinner,
      id: "digest",
      title: "Monday inbox digest",
      line: "Reading the week's mail: 41 messages so far, 6 that need you.",
      brief: "Read the week's mail and bring you what needs you.",
      source: { app: "routine", by: "sylo", routine: "weekly-digest" },
    };
    // a hub app's task, from an app the Hub's catalogue has (`Meeting notes`, by the id a source holds): its row says "from Meeting notes"
    const minutes: Thing = {
      ...expenses,
      id: "minutes",
      title: "Minutes of the design review",
      line: "Written up from the call and sent to the five who were on it, after your yes.",
      receipt: "Minutes sent",
      source: { app: "a-meeting-notes", by: "app", action: "write" },
      origin: { text: "Write up the design review and send it round.", at: dayAt(now, -2, 15, 30) },
      facts: [
        { label: "To", value: "The design team" },
        { label: "Length", value: "1 page" },
      ],
      steps: [step("send", "Sent the minutes", dayAt(now, -2, 16, 48), { actions: ["Sent after your yes"] })],
      draft: "Did anyone reply to the minutes?",
    };
    return [lisbon, dinner, digest, refund, tap, login, minutes];
  }
  if (set === "needs") {
    // the dentist errand has turned into a question: two things wait on you (the newest gets the light)
    const dentist: Thing = {
      ...dentistOn,
      state: "needs",
      line: "Thursday 10 AM is open at Bloor Dental and on your calendar. Want me to move your cleaning there?",
      lineAt: ago(3),
      ask: "Your yes",
      doing: undefined,
      next: "Say yes and I’ll move it on bloordental.ca, then put it in your calendar.",
      steps: [
        step("cal", "Checked your calendar for Tue and Thu", ago(3), { actions: ["Tue 9:30 AM clashes with your team call", "Thu 10 AM is free"] }),
        ...dentistOn.steps,
      ],
      draft: "Yes, move my cleaning to Thursday at 10 AM.",
    };
    return [lisbon, dentist, dinner, refund, headphones, passport, lenses, tap, expenses, tickets];
  }
  if (set === "idle") {
    // Sylo is on nothing right now: what is still to come, then what is over (To Do comes first)
    return [refund, headphones, passport, lenses, tap, expenses, tickets];
  }
  if (set === "many" || set === "hundreds") {
    // a long Done, and more to do than the list shows at first (each section's "Show more"); `hundreds`: five hundred finished tasks, a year and
    // a half of them, as a long-time user's Done (the speed suite's fixture, apps/app/scripts/bench/tasks.mjs)
    const more = (n: number): Thing[] =>
      Array.from({ length: n }, (_, i) => ({
        ...tap,
        id: `done-${i}`,
        title: [
          "Parking permit renewed",
          "Gym membership paused",
          "Dry cleaning picked up",
          "Library books returned",
          "Car service booked",
          "Gift for Maya ordered",
        ][i % 6],
        line: "Done, and nothing left to do on it.",
        receipt: undefined,
        closedAt: dayAt(now, -(i + 1), 17, 30),
        steps: [step(`done-${i}-step`, "Finished", dayAt(now, -(i + 1), 17, 30))],
      }));
    return [lisbon, dinner, dentistOn, refund, headphones, passport, lenses, ...more(set === "hundreds" ? 500 : 6), tap, expenses, tickets];
  }
  if (set === "done") {
    // a calm afternoon: everything that needed you is handled; Sylo only watches
    const booked: Thing = {
      ...lisbon,
      state: "done",
      line: "You said yes in Chat. This is a demo, so nothing was booked or paid, but this is where the receipt lives.",
      lineAt: ago(8),
      closedAt: ago(8),
      receipt: "Lisbon, Oct 12–15 · demo booking",
      ask: undefined,
      next: undefined,
      draft: "What’s left to sort out before Lisbon?",
    };
    const table: Thing = {
      ...dinner,
      state: "done",
      line: "Booked Casa Lume for four, Friday at 8 PM, after your yes. Quiet room, no shellfish for Sam.",
      lineAt: ago(20),
      closedAt: ago(20),
      receipt: "Casa Lume, Friday 8 PM",
      doing: undefined,
      next: undefined,
    };
    return [refund, headphones, passport, lenses, booked, table, tap, expenses, tickets];
  }
  return [lisbon, dinner, dentistOn, refund, headphones, passport, lenses, tap, expenses, tickets];
}
