/**
 * The live browser's errands (builder A): Sylo works in its pod's browser while you watch, and
 * hands you control for the one step only a person can do.
 *
 *   checkin   "Check me in for my flight tomorrow": aircanada.com, booking reference and last name,
 *             then a check that you're a person ("Your turn"). You tick it and hand back; Sylo checks
 *             you in (AC 856, seat 14C, boarding 6:25 PM). Not now: check-in stays open until 6:10 PM.
 *             Handed back without passing the check: Sylo says it's still there and asks again.
 *   parking   "Find me parking at the airport for Friday": torontopearson.com, watch-only, ~25 s, so
 *             you can watch and take control mid-way (Sylo waits while you drive).
 *
 * Every errand keeps one browser session id across its turns: going on after you answered, Sylo
 * opens the same session again, so the earlier card keeps its record and the live view follows.
 * Each continuation closes the session in the earlier turn a beat before it starts (see `later`).
 * Page addresses match the sketches in features/chat/browser/pages.ts (no tracking parameters).
 */
import { ev, steps, stream } from "../build";
import type { Scenario, SiteRef, TimedEvent } from "../events";
import type { CardRoute } from "./route";
import type { HandoffRequest, LiveBrowser } from "./types";

export const CHECKIN_PROMPT = "Check me in for my flight tomorrow";
export const PARKING_PROMPT = "Find me parking at the airport for Friday";

const AC: SiteRef = { domain: "aircanada.com" };
const YYZ: SiteRef = { domain: "torontopearson.com" };
const CHECKIN = "ac-checkin";
const PARKING = "yyz-parking";

type Act = { at: number; action: string; url?: string; title?: string };
const acting = (acts: Act[]): TimedEvent[] => acts.map(({ at, ...a }) => ev(at, { type: "browser.action", ...a }));
const checkinAt = (url: string, title: string): LiveBrowser => ({ id: CHECKIN, site: AC, url, title });
const parkingAt = (url: string, title: string): LiveBrowser => ({ id: PARKING, site: YYZ, url, title });

const handoff = (id: string): HandoffRequest => ({ id, kind: "handoff", site: AC, reason: "aircanada.com wants to check you’re a person." });

/**
 * A turn Sylo starts after you answered, a beat after the earlier turn's browser card has become its
 * record: the session closes there first (`browser.closed` with its id), so the earlier turn has its
 * final height before the transcript brings the new turn up under the header (the follow measures
 * the room once; a card shrinking above it a moment later would pull the page out from under it).
 */
const BEAT = 160;
function later(by: number, events: TimedEvent[], closeFirst: boolean): TimedEvent[] {
  const shifted = events.map((e) => ({ ...e, at: e.at + by }));
  return closeFirst ? [ev(0, { type: "browser.closed", id: CHECKIN }), ...shifted] : shifted;
}

/** What follows "Your turn": done and passed → checked in; done without the check → asked again; not now → stopped. */
function afterHandoff(n: number) {
  return (outcome: string, picked?: string[]) =>
    outcome === "declined" ? checkinStopped() : picked?.includes("verified") ? checkinDone() : checkinAgain(n + 1);
}

// ───────────────────────────────────────── check in: to the check, where Sylo needs you

export function checkinScenario(prompt = CHECKIN_PROMPT): Scenario {
  const ledger = steps(1000, [
    { id: "trip", label: "Finding tomorrow’s flight in your email", kind: "search", actions: ["AC 856 · Toronto to London", "Booking KX7Q2P"], ms: 2600 },
    // the browser card carries this step's actions (the ledger says what, the card shows how)
    { id: "ac", label: "Starting check-in on aircanada.com", kind: "browser", site: AC, ms: 12400 },
  ]);
  const open = 1000 + 2600 + 180;
  const text = stream(
    ledger.end + 300,
    "aircanada.com wants to check you’re a person before it shows your booking, and only you can do that. Take control, tick the box, and hand it back. I’ll finish checking you in.",
    51,
  );
  const id = "ac-handoff";
  return {
    id: "checkin",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ev(open + 60, { type: "browser.opened", browser: checkinAt("aircanada.com", "Air Canada") }),
      ...acting([
        { at: open + 500, action: "Opened aircanada.com", url: "aircanada.com", title: "Air Canada" },
        { at: open + 2700, action: "Clicked “Check in”", url: "aircanada.com/check-in", title: "Check in · Air Canada" },
        { at: open + 5200, action: "Filled in Booking reference" },
        { at: open + 7600, action: "Filled in Last name" },
        { at: open + 10000, action: "Clicked “Find my booking”", url: "aircanada.com/check-in/verify", title: "Security check · Air Canada" },
      ]),
      ...text.events,
      // the ask lands as the words end, so its card (dealt after the fold) still arrives fresh
      ev(text.end + 100, { type: "request", request: handoff(id) }),
      ev(text.end + 250, { type: "turn.completed" }),
    ],
    continues: { [id]: afterHandoff(1) },
  };
}

/** Handed back with the check passed: Sylo goes on in the same browser and checks you in. */
function checkinDone(): Scenario {
  const ledger = steps(400, [{ id: "checkin", label: "Checking you in on aircanada.com", kind: "browser", site: AC, ms: 6400 }]);
  const text = stream(
    ledger.end + 300,
    "You’re checked in for **AC 856** tomorrow, seat **14C**. Boarding starts at **6:25 PM**, and your boarding pass is in your email.",
    53,
  );
  return {
    id: "checkin-done",
    events: later(
      BEAT,
      [
        ev(0, { type: "turn.started", trigger: "answer" }),
        // the same browser, past the check (the earlier card keeps its record)
        ev(150, { type: "browser.opened", browser: checkinAt("aircanada.com/check-in/booking", "Your booking · Air Canada") }),
        ...ledger.events,
        ...acting([
          { at: 2200, action: "Clicked “Check in”", url: "aircanada.com/check-in/boarding-pass", title: "Boarding pass · Air Canada" },
          { at: 4600, action: "Read Boarding pass" },
        ]),
        // done with the site: it closes before the words, so nothing under the card moves while you read
        ev(6300, { type: "browser.closed" }),
        ...text.events,
        ev(text.end + 200, { type: "turn.completed" }),
      ],
      true,
    ),
  };
}

/** Handed back without the check: Sylo looks again, says so, and asks once more. */
function checkinAgain(n: number): Scenario {
  const ledger = steps(400, [{ id: "look", label: "Looking at aircanada.com again", kind: "browser", site: AC, ms: 2600 }]);
  const text = stream(
    ledger.end + 300,
    "aircanada.com is still asking for that check before it shows your booking. Take control again when you have a moment; I’ll wait.",
    55,
  );
  const id = `ac-handoff-${n}`;
  return {
    id: "checkin-again",
    events: later(
      BEAT,
      [
        ev(0, { type: "turn.started", trigger: "answer" }),
        ev(150, { type: "browser.opened", browser: checkinAt("aircanada.com/check-in/verify", "Security check · Air Canada") }),
        ...ledger.events,
        ...acting([{ at: 1500, action: "Read Security check" }]),
        ...text.events,
        ev(text.end + 100, { type: "request", request: handoff(id) }),
        ev(text.end + 250, { type: "turn.completed" }),
      ],
      true,
    ),
    continues: { [id]: afterHandoff(n) },
  };
}

/** Not now: the browser closes where it waited, and Sylo says where things stand. */
function checkinStopped(): Scenario {
  const text = stream(
    300,
    "Okay, I stopped there. Check-in stays open on aircanada.com until 6:10 PM tomorrow, so you can do it yourself, or ask me again.",
    57,
  );
  return {
    id: "checkin-stopped",
    events: later(BEAT, [ev(0, { type: "turn.started", trigger: "answer" }), ...text.events, ev(text.end + 200, { type: "turn.completed" })], true),
  };
}

// ───────────────────────────────────────── airport parking: watch-only

export function parkingScenario(prompt = PARKING_PROMPT): Scenario {
  const ledger = steps(1000, [
    { id: "notes", label: "Checking your travel facts", kind: "memory", actions: ["You fly out of Pearson"], ms: 2400 },
    { id: "parking", label: "Finding parking on torontopearson.com", kind: "browser", site: YYZ, ms: 16800 },
  ]);
  const open = 1000 + 2400 + 180;
  const text = stream(
    ledger.end + 300,
    "For Friday, Oct 9 at Pearson: **Express Parking** is **$28 a day**, with a short shuttle to both terminals. Value Parking is $19 a day if you don’t mind a longer ride. Nothing’s booked: tell me which one, and I’ll ask you before paying for it.",
    59,
  );
  return {
    id: "parking",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ev(open + 60, { type: "browser.opened", browser: parkingAt("torontopearson.com", "Toronto Pearson") }),
      ...acting([
        { at: open + 600, action: "Opened torontopearson.com", url: "torontopearson.com", title: "Toronto Pearson" },
        { at: open + 4600, action: "Clicked “Parking”", url: "torontopearson.com/parking", title: "Parking · Toronto Pearson" },
        { at: open + 9200, action: "Chose “Fri, Oct 9”" },
        { at: open + 13600, action: "Read Daily rates" },
      ]),
      // done with the site: it closes before the words (the card settles; nothing under it moves)
      ev(open + 16400, { type: "browser.closed" }),
      ...text.events,
      ev(text.end + 200, { type: "turn.completed" }),
    ],
  };
}

// ───────────────────────────────────────── registry (mock/cards/index.ts)

export const ROUTES: CardRoute[] = [
  { test: (t) => /\bcheck (me )?in\b/i.test(t), build: (t) => checkinScenario(t) },
  { test: (t) => /\bairport parking\b|\bparking at (the )?airport\b/i.test(t), build: (t) => parkingScenario(t) },
];

export const SCENARIOS: Record<string, () => Scenario> = {
  checkin: () => checkinScenario(),
  "checkin-done": () => checkinDone(),
  "checkin-again": () => checkinAgain(1),
  "checkin-stopped": () => checkinStopped(),
  parking: () => parkingScenario(),
};

/** When an action lands in a scenario (dev states freeze just after it). */
export function actionAt(s: Scenario, action: string): number {
  return s.events.find((e) => e.event.type === "browser.action" && e.event.action === action)?.at ?? 0;
}
