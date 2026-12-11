/**
 * The hotel errand (`stay` cards): stays in Lisbon for the trip, dealt as the flights are (Sylo's pick
 * first, with its reason), and the booking, which is money: a slide and Face ID on the money card.
 *
 *   stays          "Find me a hotel in Lisbon for October 12–15, near the river, under $250 a night."
 *                  (the empty state's "Book a hotel") → the ledger → three stays, the pick first
 *   stay-book      "Book Pátio do Rio." (your choice, said for you) → the room held → the money card
 *
 *   cardScenarioFor('Find me a hotel in Lisbon …')   // the stays errand (ROUTES below)
 *   SCENARIOS.stays()                                 // by name (dev states, the lab)
 *
 * Facts only: names, prices, rooms and policies are the mock world's (fictional places; the sites
 * are real domains, shown as letter discs, never fetched). A rating rides along only where the site
 * verifies its reviewers; one stay carries an open site's score to prove the card drops it.
 */
import { ev, steps, stream } from "../build";
import type { ApprovalRequest, ChatCard, Scenario, SiteRef, StayFacts } from "../events";
import type { CardRoute } from "./route";

export const STAYS_PROMPT = "Find me a hotel in Lisbon for October 12–15, near the river, under $250 a night.";

const BOOKING: SiteRef = { domain: "booking.com" };

/** A sample stay says everything a booking needs (a generated block's stay may leave these out). */
type FullStayFacts = StayFacts & {
  checkIn: string;
  checkOut: string;
  nights: number;
  room: string;
  bed: string;
  perNight: NonNullable<StayFacts["perNight"]>;
  cancel: NonNullable<StayFacts["cancel"]>;
};
type Stay = { id: string; title: string; site: SiteRef; total: number; facts: FullStayFacts; reason?: string };

const dollars = (minor: number) => `$${Math.round(minor / 100)}`;
/** A short name held on one line (no-break spaces). */
export const whole = (name: string) => name.replace(/ /g, "\u00A0");

/** The three stays, in Sylo's order (the pick first). */
const STAYS: Stay[] = [
  {
    id: "patio",
    title: "Pátio do Rio",
    site: BOOKING,
    total: 68700,
    reason: "The only one near the river that you can cancel for free.",
    facts: {
      type: "Hotel",
      area: "Alfama",
      near: "4 min walk to the river",
      domain: "patiodorio.pt",
      checkIn: "Mon, Oct 12",
      checkOut: "Thu, Oct 15",
      nights: 3,
      room: "Deluxe double",
      bed: "1 queen bed",
      perNight: { minor: 22900, display: "$229" },
      cancel: { free: true, until: "Sat, Oct 10" },
      rating: { score: 9.1, outOf: 10, count: 1284, source: "booking.com", verified: true },
    },
  },
  {
    id: "ribeira",
    title: "Ribeira Flats",
    site: { domain: "ribeiraflats.com" },
    total: 61200,
    facts: {
      type: "Apartment",
      area: "Cais do Sodré",
      near: "on the river",
      domain: "ribeiraflats.com",
      checkIn: "Mon, Oct 12",
      checkOut: "Thu, Oct 15",
      nights: 3,
      room: "Studio with a kitchen",
      bed: "1 double bed",
      perNight: { minor: 20400, display: "$204" },
      cancel: { free: false },
      // an open review site's score: not verified, so the card leaves it out
      rating: { score: 4.4, outOf: 5, count: 212, source: "Google", verified: false },
    },
  },
  {
    id: "baixa",
    title: "Hotel Baixa Luz",
    site: BOOKING,
    total: 74100,
    facts: {
      type: "Hotel",
      area: "Baixa",
      near: "9 min walk to the river",
      domain: "baixaluz.pt",
      checkIn: "Mon, Oct 12",
      checkOut: "Thu, Oct 15",
      nights: 3,
      room: "Superior double",
      bed: "1 king bed",
      perNight: { minor: 24700, display: "$247" },
      cancel: { free: true, until: "Fri, Oct 9" },
      rating: { score: 8.7, outOf: 10, count: 2031, source: "booking.com", verified: true },
    },
  },
];

export const STAY_PICK = "patio";

function stayCard(s: Stay): ChatCard {
  return {
    id: s.id,
    kind: "stay",
    title: s.title,
    site: s.site,
    price: { minor: s.total, currency: "USD", display: dollars(s.total) },
    stay: s.facts,
    reason: s.reason,
    reply: `Book ${s.title}.`,
  };
}

export const STAY_CARDS: ChatCard[] = STAYS.map(stayCard);

const STAYS_REPLY = `I found **3 stays** near the river for Oct 12–15, all under $250 a night. **Pátio do Rio** is my pick: a 4-minute walk to the river, and you can cancel for free until Saturday the 10th. Nothing is booked until you say so.`;

export function staysScenario(prompt = STAYS_PROMPT, only?: string): Scenario {
  const ledger = steps(1300, [
    { id: "trip", label: "Reading your trip", kind: "memory", actions: ["Lisbon, Oct 12–15 · 3 nights", "Near the river, under $250 a night"], ms: 2400 },
    {
      id: "search",
      label: "Searching stays on booking.com",
      kind: "browser",
      site: BOOKING,
      actions: ["Opened booking.com", "Filled Lisbon, Oct 12–15", "Read 86 stays", "Kept 9 near the river"],
      ms: 4600,
    },
    {
      id: "direct",
      label: "Checking prices on the stays’ own sites",
      kind: "search",
      actions: ["2 match booking.com", "Ribeira Flats is cheaper direct"],
      ms: 3000,
    },
    {
      id: "reviews",
      label: "Reading verified reviews",
      kind: "search",
      actions: ["Pátio do Rio: “quiet at night”", "Baixa Luz: “street noise till late”"],
      ms: 3000,
    },
    { id: "rank", label: "Ranking your options", kind: "think", ms: 2400 },
  ]);
  // `only`: a lone result (dev: the strip with one card stacks full width)
  const cards = only ? STAY_CARDS.filter((c) => c.id === only) : STAY_CARDS;
  const words = only
    ? "Only one stay near the river is under $250 a night for Oct 12–15: **Pátio do Rio**, a 4-minute walk from the water. You can cancel for free until Saturday the 10th. Nothing is booked until you say so."
    : STAYS_REPLY;
  const text = stream(ledger.end + 400, words, 23);
  return {
    id: "stays",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ...text.events,
      ev(text.end + 120, { type: "cards", cards, order: cards.map((c) => c.id), pickCardId: cards[0]?.id }),
      ev(text.end + 260, { type: "turn.completed" }),
    ],
  };
}

// ───────────────────────────────────────── book the stay you chose (money: slide + Face ID)

export function stayApproval(id: string): ApprovalRequest {
  const s = STAYS.find((x) => x.id === id) ?? STAYS[0];
  const total = dollars(s.total);
  return {
    id: `appr-${s.id}`,
    kind: "money",
    ask: "book a stay",
    title: `Book ${s.title} for ${total}`,
    amount: { minor: s.total, currency: "USD", display: total },
    subject: `${s.title} · Oct 12–15`,
    site: s.site,
    rows: [
      { label: "Stay", value: `${s.title} · 3 nights` },
      { label: "Room", value: `${s.facts.room} · ${s.facts.bed}` },
      { label: "Cancel", value: s.facts.cancel.free ? `Free until ${s.facts.cancel.until}` : "Non-refundable" },
      // why not the matrix's Vault line: no Vault fills a booking in this build, and every claim
      // must be true; the flight's card says the same
      { label: "Card", value: "Visa ···· 4242", note: "Demo card: nothing is charged in this build." },
    ],
    holdsUntil: "6:20 PM",
    action: `Slide to pay ${total}`,
    // the name never breaks across a wrapped receipt's lines ("Pátio do / Rio" read as two things)
    receipt: { approved: `Demo: nothing was booked or paid · ${whole(s.title)} · ${total}`, declined: "You said not now." },
  };
}

export function stayBookScenario(id: string, prompt?: string): Scenario {
  const s = STAYS.find((x) => x.id === id) ?? STAYS[0];
  const ledger = steps(1000, [
    {
      id: "hold",
      label: `Holding your room on ${s.site.domain}`,
      kind: "browser",
      site: s.site,
      actions: [`Opened ${s.title} · Oct 12–15`, `Held a ${s.facts.room.toLowerCase()}`, `Price still ${dollars(s.total)}`],
      ms: 3200,
    },
    { id: "details", label: "Filling in your details", kind: "memory", actions: ["Your name", "Visa ···· 4242"], ms: 2400 },
  ]);
  return {
    id: "stay-book",
    prompt: prompt ?? `Book ${s.title}.`,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      // the request lands before the turn ends, so the hedgehog goes straight to guard
      ev(ledger.end + 120, { type: "approval.requested", approval: stayApproval(s.id) }),
      ev(ledger.end + 260, { type: "turn.completed" }),
    ],
  };
}

/** The stay a "Book …" message names (your choice from the strip says it for you). */
function bookedStay(text: string): Stay | undefined {
  const t = text.toLowerCase();
  return t.startsWith("book") ? STAYS.find((s) => t.includes(s.title.toLowerCase())) : undefined;
}

export const ROUTES: CardRoute[] = [
  { test: (t) => !!bookedStay(t), build: (t) => stayBookScenario(bookedStay(t)!.id, t) },
  { test: (t) => /\bhotels?\b|\bplaces? to stay\b|\bwhere to stay\b/i.test(t), build: (t) => staysScenario(t) },
];

export const SCENARIOS: Record<string, () => Scenario> = {
  stays: () => staysScenario(),
  "stays-one": () => staysScenario(STAYS_PROMPT, STAY_PICK),
  "stay-book": () => stayBookScenario(STAY_PICK),
};
