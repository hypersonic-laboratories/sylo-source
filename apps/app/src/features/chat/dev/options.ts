/**
 * Dev states for the options Sylo deals besides flights (/chat?state=<name>, ?autoplay=<name> →
 * "autoplay-<name>"), and their lab entries: the hotel errand's stays and the dinner errand's places.
 *
 *   stays       stays · stays-picked · stays-one · stay-approval · stay-booked · stay-declined ·
 *               autoplay-stays (asked, dealt, the pick chosen, the slide, Face ID, the receipt) ·
 *               autoplay-stays-deal (the reply ends; the ledger folds; the three are dealt)
 *   places      places · places-picked · table-approval · table-reserved (the yes, then the text to
 *               Sam) · table-declined · autoplay-table (the whole dinner errand, up to the text) ·
 *               autoplay-places-deal
 *
 *   &pace=2 hurries Sylo · &rm=1 Reduce Motion · &strip=<index> starts the strip at that card
 *
 * Seeded states put each finished turn in at once (cards backdated, sitting still) and record a
 * decision without Sylo going on (`decided`): a seeded chain seeds its next turn itself.
 */
import { CARD_SCENARIOS } from "@/mock/cards";
import { PLACE_PICK, TABLE_PROMPT, tableHoldScenario } from "@/mock/cards/places";
import { STAY_PICK, STAYS_PROMPT, stayBookScenario } from "@/mock/cards/stays";
import type { Scenario } from "@/mock/events";
import { slideDev } from "@/ui/SlideToApprove";

import { type AssistantItem, useChat } from "../store";
import type { DevContext, DevStates, LabRoute } from "./types";

/** Record a decision without Sylo going on (a seeded chain seeds its next turn itself). */
function decided(turnId: string, outcome: "approved" | "declined") {
  useChat.setState((s) => ({
    items: s.items.map((it) => (it.kind === "assistant" && it.id === turnId ? { ...it, decision: { outcome, at: Date.now() - 1000 } } : it)),
  }));
}

/** When the scenario's options were dealt (ms into it): an arrival starts just before. */
const cardsAt = (s: Scenario) => s.events.find((e) => e.event.type === "cards")?.at ?? 0;

/**
 * Follow the live errand the way a person would: choose the pick once it's dealt (after its light
 * has lapped once), then answer the approval when it's in view (`answer`: the slide, or a tap's yes).
 */
function follow(pace: number, answer: (turn: AssistantItem) => void) {
  let chose = false;
  let answered = false;
  const unsub = useChat.subscribe((s) => {
    const turns = s.items.filter((it): it is AssistantItem => it.kind === "assistant");
    const dealt = turns.find((t) => t.cards?.length && !t.chosenCardId && t.phase === "done");
    if (!chose && dealt) {
      chose = true;
      // why 3.2 s: the fold lands, the deal plays, and the pick's light laps once before you choose
      setTimeout(() => useChat.getState().choose(dealt.id, dealt.pickCardId ?? dealt.cards![0].id), 3200 / pace);
    }
    const asking = turns.find((t) => t.approval && !t.decision && t.phase === "done");
    if (!answered && asking) {
      answered = true;
      unsub();
      setTimeout(() => answer(asking), 2600 / pace);
    }
  });
}

const seedStays = (ctx: DevContext) => ctx.seed({ ...CARD_SCENARIOS.stays(), prompt: STAYS_PROMPT });
const seedPlaces = (ctx: DevContext) => ctx.seed({ ...CARD_SCENARIOS.table(), prompt: TABLE_PROMPT });

/** The stays chosen and the booking's money card waiting (the turn your choice started). */
function stayApproval(ctx: DevContext): string {
  const t = seedStays(ctx);
  useChat.getState().choose(t, STAY_PICK, { send: false });
  return ctx.seed(stayBookScenario(STAY_PICK));
}

/** The table chosen and its yes waiting. */
function tableApproval(ctx: DevContext): string {
  const t = seedPlaces(ctx);
  useChat.getState().choose(t, PLACE_PICK, { send: false });
  return ctx.seed(tableHoldScenario(PLACE_PICK));
}

export const DEV: DevStates = {
  // ── stays
  stays: (ctx) => {
    seedStays(ctx);
  },
  "stays-picked": (ctx) => {
    useChat.getState().choose(seedStays(ctx), STAY_PICK, { send: false });
  },
  "stays-one": (ctx) => {
    ctx.seed({ ...CARD_SCENARIOS["stays-one"](), prompt: STAYS_PROMPT });
  },
  "stay-approval": (ctx) => {
    stayApproval(ctx);
  },
  "stay-booked": (ctx) => {
    useChat.getState().decide(stayApproval(ctx), "approved");
  },
  "stay-declined": (ctx) => {
    useChat.getState().decide(stayApproval(ctx), "declined");
  },
  "autoplay-stays": (ctx) => {
    ctx.send(STAYS_PROMPT);
    follow(ctx.pace, () => slideDev.run("success"));
  },
  "autoplay-stays-deal": (ctx) => {
    // the reply has just finished: the ledger folds, then the three stays are dealt
    const s = CARD_SCENARIOS.stays();
    ctx.user(STAYS_PROMPT);
    ctx.play(s, { seek: cardsAt(s) - 1400, pace: ctx.pace });
  },

  // ── places (the dinner errand)
  places: (ctx) => {
    seedPlaces(ctx);
  },
  "places-picked": (ctx) => {
    useChat.getState().choose(seedPlaces(ctx), PLACE_PICK, { send: false });
  },
  "table-approval": (ctx) => {
    tableApproval(ctx);
  },
  "table-reserved": (ctx) => {
    decided(tableApproval(ctx), "approved");
    ctx.seed(CARD_SCENARIOS["table-booked"]());
  },
  "table-declined": (ctx) => {
    decided(tableApproval(ctx), "declined");
    ctx.seed(CARD_SCENARIOS["table-kept"]());
  },
  "autoplay-table": (ctx) => {
    // asked, dealt, Casa Lume chosen, held, the yes, then Sylo's text to Sam waits for you
    ctx.send(TABLE_PROMPT);
    follow(ctx.pace, (t) => useChat.getState().decide(t.id, "approved"));
  },
  "autoplay-places-deal": (ctx) => {
    const s = CARD_SCENARIOS.table();
    ctx.user(TABLE_PROMPT);
    ctx.play(s, { seek: cardsAt(s) - 1400, pace: ctx.pace });
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=stays", label: "stays · three in the strip, the pick lit" },
  { href: "/chat?state=stays-picked", label: "stays · the pick chosen" },
  { href: "/chat?state=stays-one", label: "stays · a lone result" },
  { href: "/chat?state=stay-approval", label: "stays · the booking’s money card" },
  { href: "/chat?state=stay-booked", label: "stays · booked (the receipt)" },
  { href: "/chat?state=stay-declined", label: "stays · not now" },
  { href: "/chat?autoplay=stays", label: "stays · autoplay, end to end" },
  { href: "/chat?autoplay=stays-deal", label: "stays · autoplay, the deal" },
  { href: "/chat?state=places", label: "places · Casa Lume and Bar Alto" },
  { href: "/chat?state=places-picked", label: "places · Casa Lume chosen" },
  { href: "/chat?state=table-approval", label: "places · the table’s yes" },
  { href: "/chat?state=table-reserved", label: "places · reserved, a text for Sam" },
  { href: "/chat?state=table-declined", label: "places · not now" },
  { href: "/chat?autoplay=table", label: "places · autoplay, the dinner errand" },
  { href: "/chat?autoplay=places-deal", label: "places · autoplay, the deal" },
];
