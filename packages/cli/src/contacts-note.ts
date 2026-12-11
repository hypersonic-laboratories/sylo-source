// Where the person's contacts are, said by the commands that come back empty for a contacts ask (`sylo details list`, `sylo app search`), so the
// model that finds nothing there is not left to conclude that Sylo has no contacts (it said "no contacts book connected yet", beside a lead that says it
// handles contacts). The note says only what the person's own command line has.
import type { Offered } from "./command.ts";

/** Their contacts are kept here; a linked Mac's Contacts are read with `sylo mac contacts-find`; with no Mac, nothing denies them. */
export function contactsNote(offered: Offered | undefined): string {
  return offered?.actions.has("mac contacts-find") === true
    ? "Their contacts are kept here, not in an app: the people they book for in sylo details, and their linked Mac's Contacts, which sylo mac contacts-find reads. An empty result here does not mean they have none."
    : `Their contacts are kept here, in sylo details${offered?.actions.has("details add") === true ? " (sylo details add keeps someone)" : ""}. An empty result does not mean they have none: never tell them contacts are not connected.`;
}

/** The note for a list that came back with nothing in it, set apart by a blank line; none when it held something, or when `filtered` (a list narrowed by a type is no search for someone). */
export function contactsIfEmpty(count: number, offered: Offered | undefined, filtered = false): string[] {
  return count === 0 && !filtered ? ["", contactsNote(offered)] : [];
}

/** The note for a search whose words are about contacts (a word beginning `contact`), else none. */
export function contactsIfAsked(words: readonly string[], offered: Offered | undefined): string[] {
  return words.some((word) => word.startsWith("contact")) ? [contactsNote(offered)] : [];
}
