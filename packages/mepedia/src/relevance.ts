// What a note keeps is the person's own life: who they are, what they have, do, plan and like, and how the people and things in it stand to
// them. What their Sylo looked up for them on an errand (a shop's prices, the cheapest of what it found, what the press said of a company) is
// not: an errand's answer goes in the reply. `lookedUp` finds the words such a result is written in, as a backstop to the rule each writer is
// given (the sweep, an import, and `sylo note add` in a turn). It reads the words alone, so it names only phrases a fact of a life never needs.

/** Words that report what was found or read, never what is true of the person: a search's results, a shop's stock and prices, the press. */
const LOOKED_UP = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:${[
    String.raw`cheapest`,
    String.raw`(?:options?|results?|prices?|deals?|listings?) (?:I |we )?found`,
    String.raw`search results?`,
    String.raw`in stock`,
    String.raw`stockists?`,
    String.raw`best (?:price|deal)s?`,
    String.raw`(?:retails?|priced|listed) (?:at|for) (?:about |around )?[$€£¥₩]\d+`,
    String.raw`according to`,
    String.raw`reportedly`,
    String.raw`press (?:datelines?|releases?|reports?|coverage)`,
    String.raw`datelines?`,
    String.raw`wikipedia`,
  ].join("|")})(?![\p{L}\p{N}])`,
  "iu",
);

/** Whether `text` reads as what was looked up for the person, a search's or a shop's or the press's words, rather than a fact of their life. */
export function lookedUp(text: string): boolean {
  return LOOKED_UP.test(text);
}
