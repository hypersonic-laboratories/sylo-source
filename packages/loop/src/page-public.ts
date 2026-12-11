// Whether a page's subject is one anyone may look up: a public name, and the beings (people and pets) of the person's life it never holds. What the picture
// lookup (`page-wikipedia`) carries to Wikipedia by title is held to it.

import { carriesIdentifier } from "./feed-checks.ts";
import { writtenIn } from "./import-labels.ts";
import { type Note, type Page, subjectKey } from "./store.ts";

/** Words that make a name the person's own, not a public one: theirs, their family's, their home. */
const PRIVATE_WORDS: ReadonlySet<string> = new Set(
  (
    "i me my mine myself we us our ours you your yours mom mum mommy mummy mother dad daddy father parents grandma grandpa granny gran nana " +
    "nan papa grandmother grandfather aunt auntie aunty uncle cousin sister brother sis bro wife husband son daughter kid kids child " +
    "children baby partner boyfriend girlfriend fiance fiancee family home flat apartment apt"
  ).split(" "),
);
const POSSESSIVE = /\p{L}(?:'s|’s|s'|s’)(?![\p{L}\p{N}])/u;

/**
 * Whether a page's name is a public one, that a search may carry: no possessive ("Mum's place"), no word of the person's own or of family
 * ("Our cottage", "Grandma house"), no email, phone, street address or postcode, and no name of a person or a pet the person's notes name
 * (`beings`), as a whole word.
 */
export function isPublicName(title: string, beings: readonly string[]): boolean {
  const words = subjectKey(title).split(" ");
  if (POSSESSIVE.test(title) || words.some((word) => PRIVATE_WORDS.has(word)) || carriesIdentifier(title)) {
    return false;
  }
  return !beings.some((name) => subjectKey(name) !== "" && writtenIn(name, title));
}

/** The names of the people and pets in the person's life: those their notes name, and the titles of such pages. Content: all of it. */
export function beingsOf(pages: readonly Pick<Page, "address" | "title">[], notes: readonly Pick<Note, "about">[]): string[] {
  const names = [
    ...notes.flatMap((note) => (note.about ?? []).filter((subject) => subject.kind === "person" || subject.kind === "pet").map((subject) => subject.name)),
    ...pages.filter((page) => /^(?:person|pet)\//.test(page.address)).map((page) => page.title),
  ];
  return [...new Set(names)];
}
