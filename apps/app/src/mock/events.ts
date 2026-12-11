/**
 * The chat stream contract (mock side), proposed as `SyloStreamEvent`. Screens never read
 * these directly: the chat store reduces them into messages, steps and text.
 *
 * Honesty source: the Work Ledger is driven ONLY by `step.*` events, the
 * receipt pill only by `turn.completed`. Labels are server-phrased (never tool names).
 *
 * Naming: `step.finished {state}` covers done / failed / declined (what was once "step.done" is
 * `step.finished` with `state: 'done'`).
 *
 * Cards and approvals: `cards` (the deal), `cards.ranked` and `approval.requested`. The reducer stores
 * them on the turn; AssistantTurn renders them once the turn is over and its ledger has folded (one
 * spell at a time: the later one waits).
 */

import type { ChatArtifact, ChatRequest, LiveBrowser } from "./cards/types";

export type SiteRef = {
  /** Shown as written ("tap.pt"). The phone never fetches it: sources render as letter discs. */
  domain: string;
};

/** `device`: done on the person's Mac, in one of its apps (the step's `app`). */
export type StepKind = "memory" | "browser" | "search" | "think" | "device";
export type StepState = "running" | "done" | "failed" | "declined";

// ── cards. Facts, not presentation: the app owns the look. ──────────────────────
export type FlightLeg = {
  /** "Mon, Oct 12". Empty when the source gave no day (a generated fare). */
  date: string;
  from: { code: string; time: string };
  to: { code: string; time: string };
  /** "7h 30m" */
  duration: string;
  /** 0 = nonstop. */
  stops: number;
  /** Where it stops ("PDL"), when it does. */
  via?: string;
};

export type FlightFacts = {
  airline: string;
  /** IATA code ("TP"): shown on the airline's letter disc. */
  code: string;
  /** As people say it: "TAP 1331". */
  flight: string;
  /** The airline's site, for the disc's seeded colour (the phone never fetches it). */
  domain: string;
  out: FlightLeg;
  /** The line under the leg: "Aisle 14C both ways", or for a generated fare what it includes and where its price is from ("Bag extra · Kayak"). */
  seat?: string;
};

/**
 * A rating, as the site that holds it reports it. The app shows it only when `verified`: the site
 * lets only people who stayed or ate there review it (a booking site's guests, a reservation
 * site's diners). An open review site's score isn't, so a card drops it whatever arrives.
 */
export type Rating = {
  score: number;
  outOf: 5 | 10;
  /** How many reviews the score is from. */
  count: number;
  /** Where it's from ("booking.com"). */
  source: string;
  verified: boolean;
};

/** A stay (a hotel, an apartment): the facts that decide it. Its total is the card's `price`. */
export type StayFacts = {
  /** What it is: "Hotel", "Apartment", "Guesthouse". */
  type: string;
  /** The neighbourhood, as people say it: "Alfama". */
  area: string;
  /** How near what you asked for: "4 min walk to the river". */
  near?: string;
  /** The stay's own site: its letter disc (the phone never fetches it). Where Sylo books is the card's `site`. */
  domain: string;
  /** "Mon, Oct 12". The dates, nights, room, bed, per-night price and cancellation are left out when the source did not say (a generated block's stay). */
  checkIn?: string;
  /** "Thu, Oct 15" */
  checkOut?: string;
  nights?: number;
  /** "Deluxe double" */
  room?: string;
  /** "1 queen bed" */
  bed?: string;
  /** A night's share of the total: "$229". */
  perNight?: { minor: number; display: string };
  /** Free to cancel until a day ("Sat, Oct 10"; none when the source gave no day), or not refundable. */
  cancel?: { free: true; until?: string } | { free: false };
  /** The dates as the source wrote them ("Nov 6 to 8"), when it gave no check-in and check-out to format (a generated block's stay). */
  dates?: string;
  /** What else matters, as the source says it ("Free cancellation, breakfast included"). */
  note?: string;
  rating?: Rating;
};

/** A place Sylo suggests (a restaurant, a bar): what it is, and why it's here. */
export type PlaceFacts = {
  /** What it is: "Portuguese restaurant", "Wine bar". */
  category: string;
  /** The neighbourhood: "Harbord Village". */
  area?: string;
  /** Its own site: its letter disc (the phone never fetches it). Where Sylo books is the card's `site`. */
  domain: string;
  /** 1–4, as its listing says ($ to $$$$). */
  priceLevel: 1 | 2 | 3 | 4;
  /** From you, as people say it: "8 min walk", "1.2 km". */
  distance: string;
  /** The hours that matter (the day you asked about): "Open 5 – 11 PM". */
  hours: string;
  /** What's free for you: "Table for 4 at 8 PM". */
  table?: string;
  /** Why Sylo suggests it, each reason tied to the way in Your ways it answers, when it answers one. */
  why: { text: string; way?: string }[];
  /** Worth knowing before you choose, said plainly: "Loud after 9, say 6 of 41 reviews". */
  caveat?: string;
  rating?: Rating;
};

export type ChatCard = {
  id: string;
  kind: "flight" | "stay" | "place" | "product" | "custom" | "link";
  title: string;
  /** Facts, not presentation. The app owns the look. */
  facts?: Record<string, string>;
  price?: { minor: number; currency: string; display: string; note?: string };
  /** Where Sylo would book it (a letter disc; the phone never fetches it). */
  site?: SiteRef;
  flight?: FlightFacts;
  stay?: StayFacts;
  place?: PlaceFacts;
  /**
   * Why Sylo ranks it where it is, in its own words: the pick shows it under its badge ("Near the
   * river, and free to cancel"), so the reason travels with the card when the strip is swiped.
   */
  reason?: string;
  /** What choosing it says back to Sylo ("Book TAP 1331."). Only the person's tap sends it. */
  reply?: string;
};

// ── approvals. ─────────────────────────────────────────────────────────────────────────────────────
export type ApprovalRequest = {
  id: string;
  /**
   * What the yes allows, by category: money is a slide and Face ID (ApprovalCard); every
   * other kind is a tap on its own card (ActionApprovalCard). `delete` is the one that can't be
   * taken back, so its yes is a hold.
   */
  kind: "money" | "send" | "calendar" | "share" | "delete" | "other";
  /** The act, completing "Sylo wants to …": "book a flight". */
  ask: string;
  title: string;
  /** Money: the exact total, shown inside the shield. Never animates. */
  amount?: { minor: number; currency: string; display: string };
  /** One line under the amount: "TAP 1331 · Oct 12". */
  subject?: string;
  site?: SiteRef;
  rows?: { label: string; value: string; note?: string; vault?: boolean }[];
  /** "6:20 PM": the yes holds until then. */
  holdsUntil?: string;
  /** The primary action's words: "Slide to pay $620". */
  action?: string;
  /** What stays in the record, in the card's place, after the decision. */
  receipt?: { approved: string; declined: string };
  /** Not money: the service it acts in, as a chip ("Gmail", "Netflix", "canada.ca"). */
  surface?: string;
  /** Not money: exactly what the yes allows (a message's text, the fields shared), shown in full behind "Show all". */
  detail?: string;
  /** Offer "Allow for this errand" too (the same kind of act, until the errand ends). */
  forErrand?: boolean;
};

export type ChatEvent =
  /** `answer`: Sylo going on after you answered a card (no message of yours above it). */
  | { type: "turn.started"; turnId: string; trigger: "message" | "first-run" | "answer" }
  | { type: "step.started"; turnId: string; stepId: string; label: string; kind: StepKind; site?: SiteRef; app?: string }
  /** One browser sub-action ("Filled destination"). Ticks under the running step. */
  | { type: "step.progress"; turnId: string; stepId: string; action: string }
  | { type: "step.finished"; turnId: string; stepId: string; state: Exclude<StepState, "running">; outcome?: string }
  /** A chunk of the reply (markdown subset: **bold**, `- ` lists, `1. ` lists, line breaks). */
  | { type: "text.delta"; turnId: string; text: string }
  | { type: "text.completed"; turnId: string }
  | { type: "turn.completed"; turnId: string }
  | { type: "turn.failed"; turnId: string; failure: "unavailable" | "tookTooLong" | "general" }
  // ── card and approval events ──
  /** Cards dealt into the reply; `order` + `pickCardId` may ride along (the deal puts the pick last). */
  | { type: "cards"; turnId: string; cards: ChatCard[]; order?: string[]; pickCardId?: string }
  | { type: "cards.ranked"; turnId: string; order: string[]; pickCardId?: string }
  | { type: "approval.requested"; turnId: string; approval: ApprovalRequest }
  /**
   * Sylo kept what you told it: `fact` goes onto your page in Mepedia, sourced to your words
   * (`mark`, the part kept, inside `quote`) and its `reply`; or, with `way`, into Your ways (a
   * habit, like or dislike: "I like window seats"). `say`: show the receipt line under the reply
   * ("Say when it remembers something", in Mepedia → What Sylo keeps; a way always says so).
   */
  | { type: "memory.kept"; turnId: string; fact: string; quote: string; mark: string; reply: string; say: boolean; way?: "habit" | "like" | "dislike" }
  // ── requests and artifacts, and the live browser (./cards/types) ──
  /** Sylo needs something only you can give (a code, a sign-in, a card…): its card waits in the reply. */
  | { type: "request"; turnId: string; request: ChatRequest }
  /** The ask ran out (a code's window): the card says so, and nothing was kept. */
  | { type: "request.expired"; turnId: string; requestId: string }
  /** Something Sylo made for you: an email draft, code, a fix, a document, an invite. */
  | { type: "artifact"; turnId: string; artifact: ChatArtifact }
  /** The pod's browser opened for this turn; it's live until `browser.closed`. */
  | { type: "browser.opened"; turnId: string; browser: LiveBrowser }
  /** What it just did ("Clicked “Search”"): the card's live line; a new page brings its address and title. */
  | { type: "browser.action"; turnId: string; action: string; url?: string; title?: string }
  /** The browser closed: this turn's, or (with `id`) that session wherever it's still live. */
  | { type: "browser.closed"; turnId: string; id?: string };

export type ChatEventType = ChatEvent["type"];

/** An event inside a scenario: the player injects `turnId` at play time. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type ScenarioEvent = DistributiveOmit<ChatEvent, "turnId">;

export type TimedEvent = {
  /** ms after the turn starts (at pace 1). */
  at: number;
  event: ScenarioEvent;
};

export type Scenario = {
  id: string;
  /** What the person typed (when the scenario answers a message). */
  prompt?: string;
  events: TimedEvent[];
  /**
   * What Sylo does next once you answer one of this scenario's cards, by card id (a request's, an
   * artifact's, an approval's): the outcome in (a request's "done" · "yourself" · "declined" ·
   * "again"; an artifact's "sent" · "applied" · "added" · "opened" (handed to Messages or the phone) · "copied" (no Messages here: the words or number copied) · "declined"; an approval's "approved" ·
   * "errand" · "declined") with what was picked (ids, never a secret), the next turn out (null:
   * nothing follows). The next turn starts with `turn.started` trigger 'answer'.
   */
  continues?: Record<string, (outcome: string, picked?: string[]) => Scenario | null>;
};
