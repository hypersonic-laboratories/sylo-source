// How much a page matters, as it reaches a turn. The person sets it on the page ("a little", "some", "a lot": a whole percent read in thirds, under 35, under
// 65, else; the app's own steps in `weight.ts`), and a setting of theirs is the only word that counts here: a page whose importance your Sylo only guessed
// (`importanceBy` absent) changes nothing, so recall and the index read as they always did until the person says. Two places use it. Recall scales a fact's
// score by `RECALL_PAGE_FACTOR` where it orders the facts: a plus or minus a tenth, so it settles near-ties and a clearly better match (more than about a fifth
// better) is never displaced by a heavier page's weaker one. Within that fifth it can decide which facts make the eight and the 400 tokens: a fact of a page
// marked "a little" gives way to facts that match nearly as well, and a lot goes ahead of them. A fact is never left out for its page alone: the relevance filter is
// on the raw score. The MEMORY.md index lists the subjects of "a lot" pages first.
import { type Page, subjectKey, YOU_PAGE_ADDRESS } from "./store.ts";

/** The person's word on a page: how much it matters. */
export type PageMatters = "little" | "some" | "lot";

/** The page's members this reads. */
export type MatteredPage = Pick<Page, "title" | "address" | "importance" | "importanceBy">;

/** Under this a page is "a little"; under `LOT_FROM`, "some"; else "a lot": the app's steps. */
export const LITTLE_BELOW = 35;
export const LOT_FROM = 65;

/** What a fact of a page counts for in recall's order, against 1 for a page nobody weighed. */
export const RECALL_PAGE_FACTOR: Readonly<Record<PageMatters, number>> = { little: 0.9, some: 1, lot: 1.1 };

/** The person's own word on a page, or undefined where they gave none (a guess is no word). */
export function pageMatters(page: Pick<Page, "importance" | "importanceBy">): PageMatters | undefined {
  if (page.importanceBy !== "you" || page.importance === undefined) {
    return undefined;
  }
  if (page.importance < LITTLE_BELOW) {
    return "little";
  }
  return page.importance < LOT_FROM ? "some" : "lot";
}

/** The subjects whose pages the person weighed, by subject key. The person's own page is no subject's. */
export function mattersBySubject(pages: readonly MatteredPage[]): ReadonlyMap<string, PageMatters> {
  const by = new Map<string, PageMatters>();
  for (const page of pages) {
    const matters = page.address === YOU_PAGE_ADDRESS ? undefined : pageMatters(page);
    if (matters !== undefined) {
      by.set(subjectKey(page.title), matters);
    }
  }
  return by;
}
