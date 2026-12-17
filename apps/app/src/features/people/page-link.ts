/**
 * A contact linked to a Mepedia person page (multiplayer phase 1, design §7.7; the people spec's rules 58 and 59): the link is the person's
 * own data in their sealed `contact` record, never sent to anyone, never read by their Sylo, and never told to the contact. The page itself is
 * Mepedia's: linking, unlinking or removing the contact never changes it.
 *
 * A page is named in the record by its subject, not by its route here: a route is keyed with this device's own secret (mepedia/pages/key.ts),
 * so another device of the person's would read a different one. The subject's compared name is the same on every device, as Mepedia's own
 * page for it is (`person:` and `subjectKey`, the keeping rules' comparison).
 *
 * The one-time offer ("Is this the Jack on your Jack Smith page?") is matched here, in the app, and nowhere else: the first word of the
 * contact's name against the first word of each person page's title, with case and accents set aside, at most three pages, the most recent
 * first, and never a page already linked to another contact. Pure: no React, no words.
 */
import { subjectKey } from "@sylo/protocol/client/keeping";
import type { PeopleContact } from "@/core/people/contact-store";
import type { ContactsRead } from "@/core/people/people";

/** The most pages the offer asks about, one after another. */
export const MOST_CANDIDATES = 3;

const PERSON = "person:";

/** A Mepedia page as this needs it. */
export interface PageLike {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly at: number;
  /** The person's own pages (theirs, their Sylo's) are never a contact's. */
  readonly own?: string;
}

/** A person page that can be linked: its route here, its title, and what the contact record keeps. */
export interface PersonPage {
  readonly id: string;
  readonly name: string;
  readonly ref: string;
  readonly at: number;
}

/** What a contact record keeps for a person page: its subject, the same on every device. None for any other kind of page. */
export function pageRef(page: Pick<PageLike, "kind" | "name">): string | undefined {
  if (page.kind !== "person") return undefined;
  const key = subjectKey(page.name);
  return key === "" ? undefined : `${PERSON}${key}`;
}

/** The person pages that can be linked, by title. The person's own page is not among them. */
export function personPages(pages: readonly PageLike[], you: string): PersonPage[] {
  const found: PersonPage[] = [];
  for (const page of pages) {
    if (page.id === you || page.own !== undefined) continue;
    const ref = pageRef(page);
    if (ref !== undefined) found.push({ id: page.id, name: page.name, ref, at: page.at });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
}

/** The page a contact is linked to, where this device has it. */
export function linkedPage(pages: readonly PersonPage[], ref: string | undefined): PersonPage | undefined {
  return ref === undefined ? undefined : pages.find((page) => page.ref === ref);
}

/** The contact linked to a page: of two (a link made on each of two devices at once), the contact linked to the person most recently (`made`). */
export function contactOfPage(contacts: readonly PeopleContact[], ref: string | undefined): PeopleContact | undefined {
  if (ref === undefined) return undefined;
  return contacts.filter((each) => each.page === ref).sort((a, b) => b.made - a.made)[0];
}

/** A text's letters as the offer compares them: compatibility forms, no accents, no case. */
export function folded(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").normalize("NFKC").toLowerCase();
}

/** The first word of a name, folded: its first run of letters and digits (an apostrophe or a hyphen inside a word keeps it whole). */
export function firstWord(text: string): string | undefined {
  return /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/u.exec(folded(text))?.[0];
}

/** The pages the offer asks about for `contact`: at most three, the most recent first, none linked to another contact. */
export function offerCandidates(contact: Pick<PeopleContact, "id" | "name">, pages: readonly PersonPage[], contacts: readonly PeopleContact[]): PersonPage[] {
  const word = contact.name === undefined ? undefined : firstWord(contact.name);
  if (word === undefined) return [];
  const taken = new Set(contacts.filter((each) => each.id !== contact.id && each.page !== undefined).map((each) => each.page));
  return pages
    .filter((page) => !taken.has(page.ref) && firstWord(page.name) === word)
    .sort((a, b) => b.at - a.at)
    .slice(0, MOST_CANDIDATES);
}

/** Whether the offer is still to be made for `contact`: never asked, nothing linked yet, and a name to ask about. */
export function offerOpen(contact: PeopleContact): boolean {
  return !contact.asked.page && contact.page === undefined && contact.name !== undefined;
}

/**
 * The one offer a page shows: the newest of `contacts` it's still open for that has a page to ask about. `every` is all the person's contacts
 * (those the page holds back for review among them), whose pages are never offered.
 */
export function nextOffer(
  contacts: readonly PeopleContact[],
  pages: readonly PersonPage[],
  every: readonly PeopleContact[] = contacts,
): { readonly contact: PeopleContact; readonly candidates: readonly PersonPage[] } | undefined {
  for (const contact of [...contacts].sort((a, b) => b.made - a.made)) {
    if (!offerOpen(contact)) continue;
    const candidates = offerCandidates(contact, pages, every);
    if (candidates.length > 0) return { contact, candidates };
  }
  return undefined;
}

/**
 * The offer after joining (the invite screen): nothing until the person's contacts are read, so a page another contact already has is never
 * offered (a Yes would take it from them); then the pages for the contact as the read holds it, its asked flags the freshest.
 */
export function joinOffer(joined: PeopleContact, pages: readonly PersonPage[], read: ContactsRead | undefined): readonly PersonPage[] {
  if (read?.state !== "ready" || !read.canChange) return [];
  const contact = read.contacts.find((each) => each.id === joined.id) ?? joined;
  return offerOpen(contact) ? offerCandidates(contact, pages, read.contacts) : [];
}
