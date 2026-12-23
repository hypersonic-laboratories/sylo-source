// Contact cards (docs/specs/backend-api/v1.md, rules 233 and 234; docs/specs/people/v1.md, rule 57): a contact's sealed card, kept and served
// as ./contact-boxes.ts says. A card at or below the `rev` kept changes nothing. The same in lab and in the default mode (the people spec,
// rule 31).
import { CONTACT_LIMITS, type putContactCardsBodySchema } from "@sylo/protocol/api/routes";
import type pg from "pg";
import type * as z from "zod";
import { type BoxKind, listBoxes, putBoxes } from "./contact-boxes.ts";
import type { RouteHandler } from "./pipeline.ts";

const CARDS: BoxKind = {
  table: "contact_cards",
  puts: "contact_card_puts",
  member: "card",
  list: "cards",
  putsPerDay: CONTACT_LIMITS.putsPerDay,
  page: CONTACT_LIMITS.cardsPage,
  replacesSame: false,
};

/** `put_contact_cards` (rule 233): at most 100 a UTC day. */
export function putContactCards(pool: pg.Pool): RouteHandler {
  return putBoxes(pool, CARDS, (body: z.output<typeof putContactCardsBodySchema>) => body.cards.map(({ to, rev, card }) => ({ to, rev, box: card })));
}

/** `list_contact_cards` (rule 233). */
export function listContactCards(pool: pg.Pool): RouteHandler {
  return listBoxes(pool, CARDS);
}
