// The personality a Sylo has until its person writes one (the client protocol, rules 615 to 617): the seed of SOUL.md, which a client shows as the person
// edits it and a reset returns to. Its own module so the edge Worker reads it without the whole prompt.
import { homeSeed } from "./home.ts";

export function defaultPersonality(): string {
  // Trimmed, as a personality on the wire is (rule 615): the file ends in a line feed.
  return homeSeed("soul").trim();
}

/** The sentence the seeded soul once carried and no longer does: a soul saved while it did still says it, and a Sylo reading it wrote everything in lower case. */
const RETIRED_SOUL_SENTENCE = " Lowercase is fine.";

/** A saved personality as the lab reads it: the retired seed sentence, exactly as it was seeded, is gone. Words the person wrote themselves are never touched. */
export function freshPersonality(text: string): string {
  return text.replaceAll(RETIRED_SOUL_SENTENCE, "");
}
