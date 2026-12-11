/**
 * A card of the card store on this device (core/vault/card-store.ts) as the Vault's screens and the chat's card picker draw one: its labels
 * alone, never its number. Plain functions with no store, so the chat's rows and their tests use them as they are.
 *
 *   vaultCardOf(card)   // { id, kind: "card", brand: "Visa", last4: "4242", expires: "08/31", nickname: "Travel", savedAt }
 */
import type { CardView } from "@/core/vault/card-store";

import type { VaultCard, VaultCardEntry } from "./types";

/** The Vault's brands as its cards are drawn (CardFace, the chat's brand plates); a card of another brand can't be added from this app. */
const BRANDS: Partial<Record<CardView["brand"], VaultCard["brand"]>> = { visa: "Visa", mastercard: "Mastercard", amex: "Amex" };

/** A card as the Vault's screens and the chat's card picker show it: its brand, last four, expiry as MM/YY, and what the person calls it. */
export function vaultCardOf(card: CardView): VaultCardEntry | undefined {
  const brand = BRANDS[card.brand];
  if (!brand) return undefined;
  const expires = `${String(card.month).padStart(2, "0")}/${String(card.year % 100).padStart(2, "0")}`;
  return { id: card.id, kind: "card", brand, last4: card.last4, expires, ...(card.title ? { nickname: card.title } : {}), savedAt: card.at };
}
