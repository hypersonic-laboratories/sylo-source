/**
 * Mock scenarios: typed event timelines the chat store plays (the MockPod, simplified for the
 * prototype: timed events, no byte stream). Deterministic: chunk boundaries and jitter come from a
 * seeded generator, so screenshots are repeatable.
 *
 *   play(flightScenario)            // the store schedules each event at `at` ms (× pace)
 *
 * Builders (steps, stream, ev) live in ./build, shared with the cards' scenarios (./cards).
 */

import { asksToRemember, factFrom, leftOutBy, rememberedPart, useMemoryPrefs } from "@/features/mepedia/memory";
import { autonomyPromise } from "@/features/onboarding/autonomy/promise";
import { type WayKind, wayFrom, wayReply } from "@/features/sylo/ways";
import { useOnboarding } from "@/state/onboarding";
import { ev, steps, stream } from "./build";
import { cardScenarioFor } from "./cards";
import { TRIP_FORECAST } from "./cards/weather";
import type { ApprovalRequest, ChatCard, Scenario } from "./events";
import { FLIGHT_PROMPT } from "./prompts";

// ───────────────────────────────────────── flight to Lisbon (the Work Ledger's hero)

export { FLIGHT_PROMPT };

// why short: the cards carry the facts now; the prose says what I did and which one I'd take
const FLIGHT_REPLY = `I checked 3 sites and found **4 flights** that skip the overnight leg, each with an aisle seat open both ways. **TAP 1331** is my pick: nonstop, the lowest fare, and the earliest arrival. Nothing is booked until you say so.`;

/** The four flights, in my order (the pick first). Facts only; the app owns the look. */
export const FLIGHT_CARDS: ChatCard[] = [
  flightCard("tp1331", "TAP Air Portugal", "TP", "TAP 1331", "tap.pt", ["9:05 AM", "9:35 PM"], "7h 30m", 0, 62000, "Aisle 14C both ways"),
  flightCard("s4222", "Azores Airlines", "S4", "Azores 222", "azoresairlines.pt", ["7:15 AM", "10:40 PM"], "10h 25m", 1, 69400, "Aisle both ways", "PDL"),
  flightCard("ts112", "Air Transat", "TS", "Transat 112", "airtransat.com", ["10:40 AM", "11:05 PM"], "7h 25m", 0, 73100, "Aisle 21C out, 18D back"),
  flightCard("ac840", "Air Canada", "AC", "Air Canada 840", "aircanada.com", ["11:30 AM", "11:55 PM"], "7h 25m", 0, 86800, "Aisle 22D out, 19C back"),
];
export const FLIGHT_PICK = "tp1331";

function flightCard(
  id: string,
  airline: string,
  code: string,
  flight: string,
  domain: string,
  [dep, arr]: [string, string],
  duration: string,
  stops: number,
  minor: number,
  seat: string,
  via?: string,
): ChatCard {
  const display = `$${Math.round(minor / 100)}`;
  return {
    id,
    kind: "flight",
    title: flight,
    site: { domain },
    price: { minor, currency: "USD", display, note: "round trip" },
    flight: {
      airline,
      code,
      flight,
      domain,
      seat,
      out: { date: "Mon, Oct 12", from: { code: "YYZ", time: dep }, to: { code: "LIS", time: arr }, duration, stops, via },
    },
    reply: `Book ${flight}.`,
  };
}

function flightScenario(): Scenario {
  const ledger = steps(1400, [
    {
      id: "notes",
      label: "Reading your travel facts",
      kind: "memory",
      actions: ["Home airport YYZ", "Aisle seat", "No overnight flights"],
      ms: 2600,
    },
    {
      id: "tap",
      label: "Searching flights on tap.pt",
      kind: "browser",
      site: { domain: "tap.pt" },
      actions: ["Opened tap.pt", "Filled Toronto to Lisbon", "Chose Oct 12–15", "Read 14 fares"],
      ms: 4200,
    },
    {
      id: "ac",
      label: "Checking fares on aircanada.com",
      kind: "browser",
      site: { domain: "aircanada.com" },
      actions: ["Opened aircanada.com", "Searched YYZ to LIS", "Read 9 fares"],
      ms: 3400,
    },
    {
      id: "sky",
      label: "Comparing prices on skyscanner.net",
      kind: "browser",
      site: { domain: "skyscanner.net" },
      actions: ["Opened skyscanner.net", "Matched 23 fares", "Found 2 lower prices"],
      ms: 3400,
    },
    {
      id: "filter",
      label: "Dropping red-eyes and middle seats",
      kind: "think",
      actions: ["Removed 19 overnight flights", "Kept 4 with aisle seats"],
      ms: 2600,
    },
    { id: "rank", label: "Ranking your options", kind: "think", ms: 2400 },
  ]);
  const text = stream(ledger.end + 420, FLIGHT_REPLY, 11);
  return {
    id: "flight",
    prompt: FLIGHT_PROMPT,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ...text.events,
      // the cards ride with the reply; they're dealt once the ledger has folded (the later spell waits)
      ev(text.end + 120, { type: "cards", cards: FLIGHT_CARDS, order: FLIGHT_CARDS.map((c) => c.id), pickCardId: FLIGHT_PICK }),
      ev(text.end + 260, { type: "turn.completed" }),
    ],
  };
}

// ───────────────────────────────────────── book the pick (the money approval)

export const BOOK_PROMPT = "Book TAP 1331.";

export const BOOK_APPROVAL: ApprovalRequest = {
  id: "appr-tp1331",
  kind: "money",
  ask: "book a flight",
  title: "Book TAP 1331 for $620",
  amount: { minor: 62000, currency: "USD", display: "$620" },
  subject: "TAP 1331 · Oct 12",
  site: { domain: "tap.pt" },
  rows: [
    { label: "Flight", value: "TAP 1331 · Oct 12" },
    { label: "Price", value: "$620 round trip" },
    // why not the matrix's Vault line: no Vault exists in this build, and every claim must be true;
    // the real build says "Filled from your Vault. The model never sees it."
    { label: "Card", value: "Visa ···· 4242", note: "Demo card: nothing is charged in this build." },
  ],
  holdsUntil: "6:20 PM",
  action: "Slide to pay $620",
  // why "Demo": no booking, Vault or record exists in this build; the receipt says so
  receipt: { approved: "Demo: nothing was booked or paid · TAP 1331 · $620", declined: "You said not now." },
};

function bookScenario(prompt = BOOK_PROMPT): Scenario {
  const ledger = steps(1000, [
    {
      id: "hold",
      label: "Holding your seat on tap.pt",
      kind: "browser",
      site: { domain: "tap.pt" },
      actions: ["Opened TAP 1331 · Oct 12", "Held aisle 14C both ways", "Fare still $620"],
      ms: 3000,
    },
    {
      id: "vault",
      label: "Filling your details from your Vault",
      kind: "memory",
      actions: ["Name and passport", "Visa ···· 4242"],
      ms: 2400,
    },
  ]);
  return {
    id: "book",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      // the request lands before the turn ends, so the hedgehog goes straight to guard
      ev(ledger.end + 120, { type: "approval.requested", approval: BOOK_APPROVAL }),
      ev(ledger.end + 260, { type: "turn.completed" }),
    ],
  };
}

// ───────────────────────────────────────── first message after onboarding

function firstRunReply(name: string) {
  return `I’m ${name}, and I live in your pod now. I start whenever you do.

Give me an errand and I’ll get on with it: a flight, a table for Friday, a refund you’ve been meaning to chase. You’ll see every step as I work.

${autonomyPromise().first}`;
}

function firstRunScenario(name: string): Scenario {
  // why: the reply starts after the milestone beat has had its moment (~1.2 s), not on top of it
  const text = stream(1500, firstRunReply(name), 3, 46);
  return {
    id: "first",
    events: [ev(0, { type: "turn.started", trigger: "first-run" }), ...text.events, ev(text.end + 120, { type: "turn.completed" })],
  };
}

// ───────────────────────────────────────── a long reply (typography + scroll), the trip errand's checklist

export const LONG_PROMPT = "What do I need to sort out before the Lisbon trip?";

const LONG_REPLY = `Here’s what’s left before you fly on October 12, in the order I’d do it.

**This week**
- Your passport is fine: it’s valid until 2031, and Portugal only needs three months past your return.
- Book a seat on the way out. TAP opens seat selection 30 days before, which is Saturday. I can pick an aisle for you then.
- Tell your bank you’ll be in Portugal from the 12th to the 15th, so your card isn’t stopped at the airport.

**Before you leave**
1. Download the Lisbon offline map. Signal is patchy in the Alfama.
2. Check in on October 11 at 8:05 AM, exactly 24 hours before. I’ll remind you.
3. Pack a light jacket for the evenings: it’s about 22° in the day and 15° at night that week. Thursday looks wet, so an umbrella too.

**While you’re there**
Most of the old town is cobblestone and steep, so the 28 tram is worth it for the hills. Restaurants fill up from 8:30 PM; if you want somewhere specific on the Friday, I can book it now and ask you first.

That’s everything I can see from your calendar and your travel notes. If I’ve missed something, tell me and I’ll add it to the list.`;

function longScenario(): Scenario {
  const text = stream(900, LONG_REPLY, 5);
  return {
    id: "long",
    prompt: LONG_PROMPT,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...text.events,
      // the trip's days under the list: the jacket and the umbrella, with the forecast they come from
      ev(text.end + 120, { type: "artifact", artifact: TRIP_FORECAST }),
      ev(text.end + 200, { type: "turn.completed" }),
    ],
  };
}

// ───────────────────────────────────────── anything else (plain narration -> answer)

function plainScenario(prompt: string): Scenario {
  const ledger = steps(1200, [
    { id: "think", label: "Working out what you need", kind: "think", ms: 2400 },
    { id: "notes", label: "Checking your facts", kind: "memory", actions: ["Read 3 facts"], ms: 2400 },
  ]);
  const text = stream(
    ledger.end + 300,
    `I’ve got it. This is a demo pod, so I can’t act on that one yet, but here’s how it will go: I’ll work through it step by step above, show you where I looked, and keep to the autonomy you chose.`,
    9,
  );
  return {
    id: "plain",
    prompt,
    events: [ev(0, { type: "turn.started", trigger: "message" }), ...ledger.events, ...text.events, ev(text.end + 200, { type: "turn.completed" })],
  };
}

// ───────────────────────────────────────── a plain line from Sylo (dev: the model-trouble lines the server writes)

/** One reply of fixed words and nothing else (dev states only): no steps, no cards. `prompt` is the message it answers, if there is one on screen to add. */
function lineScenario(prompt: string | undefined, line: string): Scenario {
  const text = stream(200, line, 40);
  return {
    id: "line",
    ...(prompt === undefined ? {} : { prompt }),
    events: [ev(0, { type: "turn.started", trigger: "message" }), ...text.events, ev(text.end + 100, { type: "turn.completed" })],
  };
}

// ───────────────────────────────────────── a turn that couldn't finish (dev: the failure lines)

/**
 * The flight errand failing honestly (dev states only): the notes read, the tap.pt step couldn't
 * finish, and the turn ends with the failure's own line (`unavailable`, `tookTooLong`, `general`).
 */
function failedScenario(failure: "unavailable" | "tookTooLong" | "general"): Scenario {
  const ledger = steps(1400, [
    { id: "notes", label: "Reading your travel facts", kind: "memory", actions: ["Home airport YYZ", "Aisle seat"], ms: 2600 },
    { id: "tap", label: "Searching flights on tap.pt", kind: "browser", site: { domain: "tap.pt" }, actions: ["Opened tap.pt"], ms: 3200 },
  ]);
  // the last step ends failed, not done (steps() writes `done`)
  const events = ledger.events.map((e) =>
    e.event.type === "step.finished" && e.event.stepId === "tap" ? { ...e, event: { ...e.event, state: "failed" as const } } : e,
  );
  return {
    id: "failed",
    prompt: FLIGHT_PROMPT,
    events: [ev(0, { type: "turn.started", trigger: "message" }), ...events, ev(ledger.end + 200, { type: "turn.failed", failure })],
  };
}

// ───────────────────────────────────────── "Remember that …" (by your choices in Memory)

export const REMEMBER_PROMPT = "Remember that I take my coffee black.";

/**
 * Keeping a line you asked for, the way your choices in Mepedia → What Sylo keeps say (the real pod reads
 * them the same way): remembering off, it keeps nothing and says where to turn it on; a topic you
 * left out, it names the topic and keeps nothing; otherwise one step onto your page, the line in its
 * reply, and, if you want to be told, the receipt under it (Undo · View).
 */
function rememberScenario(prompt: string): Scenario {
  const fact = factFrom(prompt);
  if (!fact) return plainScenario(prompt);
  const prefs = useMemoryPrefs.getState();
  const reply = (words: string, seed: number): Scenario => {
    const text = stream(300, words, seed);
    return {
      id: "remember",
      prompt,
      events: [ev(0, { type: "turn.started", trigger: "message" }), ...text.events, ev(text.end + 200, { type: "turn.completed" })],
    };
  };
  // the page's own title, so the way back is findable: Mepedia → Memory → What Sylo keeps
  const name = useOnboarding.getState().agentName.trim() || "your Sylo";
  if (!prefs.rememberNew)
    return reply(`I didn’t keep that: remembering new things is turned off. You can turn it back on in Mepedia, under “What ${name} keeps”.`, 11);
  const topic = leftOutBy(fact, prefs.leaveOutTopics);
  if (topic) return reply(`I didn’t keep that: it’s about “${topic}”, which you asked me to leave out.`, 12);

  const said = `Got it. I’ll remember that ${fact.startsWith("You") ? fact.charAt(0).toLowerCase() + fact.slice(1) : fact}.`;
  const ledger = steps(900, [{ id: "keep", label: "Adding it to your page in Mepedia", kind: "memory", actions: [fact], ms: 2400 }]);
  const text = stream(ledger.end + 300, said, 13);
  return {
    id: "remember",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ev(ledger.end, { type: "memory.kept", fact, quote: prompt.trim(), mark: rememberedPart(prompt), reply: said, say: prefs.showWhenRemembered }),
      ...text.events,
      ev(text.end + 200, { type: "turn.completed" }),
    ],
  };
}

// ───────────────────────────────────────── "I like …" (Your ways)

export const WAY_PROMPT = "I prefer window seats on short flights.";

/**
 * A habit, like or dislike you tell Sylo ("I like window seats", "I don't like phone calls", "I
 * usually wake up at 6:30"): one step into Your ways, the reply says what it'll keep in mind, and
 * the receipt (always: a way is a standing instruction, so you see it land) offers Undo · View.
 * Remembering being off doesn't stop it: that switch is about Mepedia's memories, and this is an
 * instruction you just gave.
 */
function waysScenario(prompt: string, way: { kind: WayKind; text: string }): Scenario {
  const said = wayReply(way);
  const ledger = steps(900, [{ id: "ways", label: "Adding it to your ways", kind: "memory", actions: [way.text], ms: 2400 }]);
  const text = stream(ledger.end + 300, said, 14);
  return {
    id: "ways",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ev(ledger.end, {
        type: "memory.kept",
        fact: way.text,
        quote: prompt.trim(),
        mark: prompt.trim().replace(/[.!\s]+$/, ""),
        reply: said,
        say: true,
        way: way.kind,
      }),
      ...text.events,
      ev(text.end + 200, { type: "turn.completed" }),
    ],
  };
}

// ───────────────────────────────────────── work on the person's Mac (dev: Mac steps in the ledger)

/** A turn done in the person's Mac apps: its steps carry their app, one you said no to, and the receipt says it was on your Mac. */
function macScenario(prompt = "What’s on my calendar tomorrow? Add it to my notes."): Scenario {
  const ledger = steps(900, [
    { id: "cal", label: "Checking your calendar on your Mac", kind: "device", app: "calendar", ms: 2200 },
    { id: "note", label: "Adding a note on your Mac", kind: "device", app: "notes", ms: 1800 },
    { id: "text", label: "Sending a message in Messages from your Mac", kind: "device", app: "messages", ms: 2400 },
  ]);
  // you said no to the message in the Mac's own panel: that step ends declined
  const events = ledger.events.map((e) =>
    e.event.type === "step.finished" && e.event.stepId === "text" ? { ...e, event: { ...e.event, state: "declined" as const } } : e,
  );
  const text = stream(
    ledger.end + 300,
    "Tomorrow: the dentist at 9 and lunch with Ana at 1. They’re in a note called Tomorrow. I didn’t text Ana, as you said no.",
    11,
  );
  return {
    id: "mac",
    prompt,
    events: [ev(0, { type: "turn.started", trigger: "message" }), ...events, ...text.events, ev(text.end + 200, { type: "turn.completed" })],
  };
}

// ───────────────────────────────────────── registry

export const scenarios = {
  flight: flightScenario,
  first: firstRunScenario,
  long: longScenario,
  plain: plainScenario,
  line: lineScenario,
  failed: failedScenario,
  mac: macScenario,
  book: bookScenario,
  remember: rememberScenario,
  ways: (prompt: string) => {
    const way = wayFrom(prompt);
    return way ? waysScenario(prompt, way) : plainScenario(prompt);
  },
};

/** Which scenario answers a typed message (mock routing by keyword). */
export function scenarioForPrompt(text: string): Scenario {
  const t = text.toLowerCase();
  // a preference ("I like …", even "Remember that I like …") goes to Your ways; any other fact to Mepedia
  const way = wayFrom(text);
  if (way) return waysScenario(text, way);
  if (asksToRemember(text)) return rememberScenario(text);
  // the cards' errands (an email, code, a sign-in, the live browser…) before the older keyword routes
  const card = cardScenarioFor(text);
  if (card) return card;
  if (t.includes("bullet")) return bulletScenario(text);
  if (t.startsWith("book")) return bookScenario(text);
  if (t.includes("flight") || t.includes("lisbon")) return { ...flightScenario(), prompt: text };
  if (t.includes("trip") || t.includes("before")) return { ...longScenario(), prompt: text };
  return plainScenario(text);
}

/** Total length of a scenario (ms at pace 1). */
export function scenarioLength(s: Scenario): number {
  return s.events.reduce((m, e) => Math.max(m, e.at), 0);
}

// ───────────────────────────────────────── a reply that is only a list (the Android list-bubble check)

/** A reply with nothing but bullets, so the bubble has no paragraph to take its width from: how a bulleted reply is checked on a device. */
function bulletScenario(prompt: string): Scenario {
  const text = stream(300, "- Lisbon weekend: fly Friday morning, back Sunday night.\n- Stay in Alfama and walk everywhere; book dinner for Saturday.", 5);
  return {
    id: "bullets",
    prompt,
    events: [ev(0, { type: "turn.started", trigger: "message" }), ...text.events, ev(text.end + 120, { type: "turn.completed" })],
  };
}
