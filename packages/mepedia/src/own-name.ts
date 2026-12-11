// Whether a name is the person's own, said once for every path that files a fact under a subject: the turn's `sylo note add --about`, the
// sweep, the import and the refile all ask this, so a fact the person says of themselves is about them under any name they have (what they
// are called in chat, their full or legal name from Personal Info), never about a second person of that name.
import { subjectKey } from "@sylo/protocol/client/keeping";

/**
 * Whether `name` is the person's own: `personName` (what they'd like to be called) whole or by its first word alone, or any of `also` (every
 * other name they have given, as their Personal Info keeps it) by the whole of it only, each in the possessive too ("Dan's"). Compared as
 * subjects are told apart (`subjectKey`: NFKC, no case, white space as one, every apostrophe as one). A name that only holds theirs as part of
 * a word ("Danny", "Daniel" for a person called "Dan" who gave "Daniel Okafor"), or as one of its words ("Dan Smith"), is someone else. With no
 * name held nothing is the person by this.
 */
export function isOwnName(name: string, personName: string | undefined, also: readonly string[] = []): boolean {
  return namesPerson(name, personName, true) || also.some((own) => namesPerson(name, own, false));
}

/** `subjects` without the ones that are the person's own (`isOwnName`): what a fact is about once the person themselves are left out. */
export function withoutOwnNames<Subject extends { readonly name: string }>(
  subjects: readonly Subject[],
  personName: string | undefined,
  also: readonly string[] = [],
): Subject[] {
  return subjects.filter((subject) => !isOwnName(subject.name, personName, also));
}

function namesPerson(name: string, own: string | undefined, firstToo: boolean): boolean {
  const person = own === undefined ? "" : subjectKey(own);
  if (person === "") {
    return false;
  }
  const first = firstToo ? (person.split(" ")[0] ?? person) : person;
  const key = subjectKey(name);
  return [key, unowned(key)].some((each) => each === person || each === first);
}

/** A name as `subjectKey` writes it, without the possessive at its end: "'s", or the apostrophe alone after an s. */
function unowned(key: string): string {
  if (key.endsWith("'s")) {
    return key.slice(0, -2);
  }
  return key.endsWith("s'") ? key.slice(0, -1) : key;
}
