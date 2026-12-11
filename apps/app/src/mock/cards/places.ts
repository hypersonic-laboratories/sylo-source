/**
 * The dinner errand (`place` cards): places Sylo suggests for Friday's table, restaurants first, each
 * with why it's here (from Your ways: quiet, walking distance), dealt as the flights are. Reserving
 * continues the errand: Sylo holds the table and asks its yes on its own card, then drafts a text
 * for Sam with the plan (you send it from Messages).
 *
 *   table          "Book a table for four this Friday at 8 PM, somewhere quiet near me."  (the empty
 *                  state's "Reserve a table") → the ledger → Casa Lume (the pick) and Bar Alto
 *   table-hold     "Reserve a table at Casa Lume." (your choice, said for you) → held → the yes
 *   table-booked   after the yes: the cancel-by line, and a text to Sam
 *
 * The world's own story: Things' "Dinner for 4, Friday" (Casa Lume and Bar Alto both had a table
 * at 8; Bar Alto's reviews say loud after 9), Mepedia's Casa Lume (a quiet back room, no shellfish
 * on the menu) and Sam (doesn't eat shellfish), Your ways (quiet restaurants, walking distance).
 */
import { ev, steps, stream } from "../build";
import type { ApprovalRequest, ChatCard, PlaceFacts, Scenario, SiteRef } from "../events";
import { textForSam } from "./phone";
import type { CardRoute } from "./route";
import { whole } from "./stays";

export const TABLE_PROMPT = "Book a table for four this Friday at 8 PM, somewhere quiet near me.";

const OPENTABLE: SiteRef = { domain: "opentable.com" };

type Place = { id: string; title: string; facts: PlaceFacts; backRoom: boolean };

/** The two places that fit, in Sylo's order (the pick first). */
const PLACES: Place[] = [
  {
    id: "casalume",
    title: "Casa Lume",
    backRoom: true,
    facts: {
      category: "Portuguese restaurant",
      area: "Harbord Village",
      domain: "casalume.ca",
      priceLevel: 3,
      distance: "8 min walk",
      hours: "Open 5 – 11 PM Friday",
      table: "Table for 4 at 8 PM, in the back room",
      why: [
        { text: "A quiet back room for groups", way: "Quiet restaurants" },
        { text: "Close enough to walk", way: "Walking distance from home" },
        { text: "No shellfish on the menu, for Sam" },
      ],
      rating: { score: 4.7, outOf: 5, count: 412, source: "opentable.com", verified: true },
    },
  },
  {
    id: "baralto",
    title: "Bar Alto",
    backRoom: false,
    facts: {
      category: "Wine bar",
      area: "the Annex",
      domain: "baralto.ca",
      priceLevel: 2,
      distance: "5 min walk",
      hours: "Open 4 PM – 1 AM Friday",
      table: "Table for 4 at 8 PM",
      why: [{ text: "The closer of the two", way: "Walking distance from home" }],
      caveat: "Loud after 9, say 6 of its 41 reviews",
      // an open review site's score: not verified, so the card leaves it out
      rating: { score: 4.4, outOf: 5, count: 41, source: "Google", verified: false },
    },
  },
];

export const PLACE_PICK = "casalume";

function placeCard(p: Place): ChatCard {
  return { id: p.id, kind: "place", title: p.title, site: OPENTABLE, place: p.facts, reply: `Reserve a table at ${p.title}.` };
}

export const PLACE_CARDS: ChatCard[] = PLACES.map(placeCard);

const TABLE_REPLY = `Two places within walking distance have a table for four at 8 on Friday. **Casa Lume** is my pick: its back room is quiet, and nothing on the menu is shellfish, so it works for Sam. Bar Alto is closer, but reviews say it gets loud after 9. Nothing is booked until you say so.`;

export function tableScenario(prompt = TABLE_PROMPT): Scenario {
  const ledger = steps(1300, [
    { id: "ways", label: "Reading your ways", kind: "memory", actions: ["Quiet restaurants", "Walking distance from home", "No shellfish for Sam"], ms: 2600 },
    {
      id: "search",
      label: "Searching tables on opentable.com",
      kind: "browser",
      site: OPENTABLE,
      actions: ["Opened opentable.com", "Friday, 8 PM, 4 people", "Read 14 places", "2 fit your ways"],
      ms: 4400,
    },
    {
      id: "reviews",
      label: "Reading reviews of both",
      kind: "search",
      actions: ["Casa Lume: “a quiet back room”", "Bar Alto: “loud after 9” in 6 reviews"],
      ms: 3200,
    },
    { id: "rank", label: "Choosing the quieter room", kind: "think", ms: 2400 },
  ]);
  const text = stream(ledger.end + 400, TABLE_REPLY, 29);
  return {
    id: "table",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ...text.events,
      ev(text.end + 120, { type: "cards", cards: PLACE_CARDS, order: PLACE_CARDS.map((c) => c.id), pickCardId: PLACE_PICK }),
      ev(text.end + 260, { type: "turn.completed" }),
    ],
  };
}

// ───────────────────────────────────────── reserve the table you chose (a yes on its own card)

export function tableApproval(id: string): ApprovalRequest {
  const p = PLACES.find((x) => x.id === id) ?? PLACES[0];
  return {
    id: `appr-${p.id}`,
    kind: "other",
    ask: `reserve a table at ${p.title}`,
    title: `Reserve ${p.title} for Friday at 8`,
    surface: "opentable.com",
    subject: `A table for four on Fri, Oct 9 at 8 PM${p.backRoom ? ", in the back room" : ""}.`,
    rows: [
      { label: "When", value: "Fri, Oct 9 · 8 PM" },
      { label: "Table", value: p.backRoom ? "Four people · the back room" : "Four people" },
      { label: "Cancel", value: "Free until Thu, Oct 8 at 8 PM" },
    ],
    detail: `What opentable.com gets: your name and your phone number ending 42, so ${p.title} can reach you, and one note: “One guest doesn’t eat shellfish.”\n\nAfter Thursday at 8 PM, cancelling or not showing up costs $25 a person.`,
    action: "Reserve the table",
    // why "Demo": nothing is reserved in this build; the receipt says so
    receipt: { approved: `Demo: nothing was reserved · ${whole(p.title)}, Fri 8 PM`, declined: "You said not now. Nothing was reserved." },
  };
}

export function tableHoldScenario(id: string, prompt?: string): Scenario {
  const p = PLACES.find((x) => x.id === id) ?? PLACES[0];
  const ledger = steps(1000, [
    {
      id: "hold",
      label: "Holding the table on opentable.com",
      kind: "browser",
      site: OPENTABLE,
      actions: [`${p.title} · Fri, Oct 9, 8 PM`, p.backRoom ? "Asked for the back room" : "Four people", "Added a note: no shellfish for one guest"],
      ms: 3600,
    },
  ]);
  const text = stream(ledger.end + 300, `${p.title} will hold it for 10 minutes. Here’s exactly what they get if you say yes.`, 31);
  const approval = tableApproval(p.id);
  return {
    id: "table-hold",
    prompt: prompt ?? `Reserve a table at ${p.title}.`,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ...text.events,
      ev(text.end + 120, { type: "approval.requested", approval }),
      ev(text.end + 260, { type: "turn.completed" }),
    ],
    continues: {
      [approval.id]: (outcome) => (outcome === "declined" ? tableKept(p) : tableBooked(p)),
    },
  };
}

/** After the yes: when it can still be cancelled, and a text to Sam with the plan (yours to send). */
export function tableBooked(p: Place = PLACES[0]): Scenario {
  const text = stream(300, "You can cancel for free until Thursday at 8 PM. Here’s a text for Sam with the plan, if you want to send it.", 33);
  return {
    id: "table-booked",
    events: [
      ev(0, { type: "turn.started", trigger: "answer" }),
      ...text.events,
      ev(text.end + 250, { type: "artifact", artifact: textForSam(p.title, p.backRoom) }),
      ev(text.end + 400, { type: "turn.completed" }),
    ],
  };
}

function tableKept(p: Place): Scenario {
  const other = PLACES.find((x) => x.id !== p.id);
  const words = other ? `Okay, nothing’s reserved. ${other.title} still had a table at 8 if you’d rather.` : "Okay, nothing’s reserved.";
  const text = stream(300, words, 35);
  return { id: "table-kept", events: [ev(0, { type: "turn.started", trigger: "answer" }), ...text.events, ev(text.end + 200, { type: "turn.completed" })] };
}

/** The place a "Reserve a table at …" message names (your choice from the strip says it for you). */
function reservedPlace(text: string): Place | undefined {
  const t = text.toLowerCase();
  return /\breserve\b/.test(t) ? PLACES.find((p) => t.includes(p.title.toLowerCase())) : undefined;
}

export const ROUTES: CardRoute[] = [
  { test: (t) => !!reservedPlace(t), build: (t) => tableHoldScenario(reservedPlace(t)!.id, t) },
  { test: (t) => /\b(book|reserve|find) (me )?(a )?table\b|\bwhere (should we|to) eat\b|\brestaurant\b/i.test(t), build: (t) => tableScenario(t) },
];

export const SCENARIOS: Record<string, () => Scenario> = {
  table: () => tableScenario(),
  "table-hold": () => tableHoldScenario(PLACE_PICK),
  "table-booked": () => tableBooked(),
  "table-kept": () => tableKept(PLACES[0]),
};
