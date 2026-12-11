/**
 * The bar of segments under a page's title (Wikipedia's Article · Talk, ours: Page and Talk, which takes it to Chat). A bar of one is no bar:
 * "Page" alone does nothing, so it is drawn only where there is a second segment; the page's tools (its history, its export) then sit on the
 * kind's line, where they take no row of their own.
 */

/** The segments a page has, in order: the page itself, and Talk where the source can take the person to Chat about it. */
export function pageSegments(has: { talk: boolean }): readonly ("page" | "talk")[] {
  return has.talk ? ["page", "talk"] : ["page"];
}

/** Whether the bar is drawn: two or more segments. */
export function showsBar(has: { talk: boolean }): boolean {
  return pageSegments(has).length >= 2;
}
