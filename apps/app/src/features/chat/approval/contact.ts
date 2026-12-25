/**
 * Whose message a card asks about, as the person's own contacts name them: the card's action holds the id of a contact's record (its
 * `connection`), so the name and the photo are read from this device's own list, never from what the server wrote. Pure: ./use-contacts.ts reads
 * the list.
 */
import { contactOf } from "@sylo/protocol/client/requests";
import type { PeopleContact } from "@/core/people/contact-store";
import type { LiveCard } from "./live";

/** A contact as the card draws them (features/people/PersonDisc). `account` only picks the disc's gradient and is never shown. */
export type ContactFace = Pick<PeopleContact, "id" | "account" | "name" | "photo">;

/** Which contact each card was for, kept past its answer: a receipt names no connection. */
export type ContactMemo = Map<string, ContactFace>;

export const newContactMemo = (): ContactMemo => new Map();

export function contactFor(memo: ContactMemo, card: LiveCard, contacts: readonly ContactFace[]): ContactFace | undefined {
  const id = contactOf(card.view?.connection);
  const found = id === undefined ? undefined : contacts.find((each) => each.id === id);
  if (found !== undefined) memo.set(card.cardId, found);
  return found ?? memo.get(card.cardId);
}
