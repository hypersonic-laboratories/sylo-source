/**
 * What a browser screen calls the page it shows, for a task whose chat row has no address to say it yet (a step that has not arrived) or is not
 * there at all (a reload forgets the row, and the page's address with it).
 *
 *   const site = namedSite({ address, task, seen, still });   // the address the chat row gives, else where the run, this device or the page's still say it was
 */
/** The first of the sites said, the page's own address first: a screen never reads "Sylo's browser" with no site while a page shows. */
export function namedSite(sources: {
  /** The host of the address the chat row's browser gives. */
  readonly address?: string | undefined;
  /** The site the run last named (the run book: kept across an update that names none). */
  readonly task?: string | undefined;
  /** The last site this device saw it reach (core/browser/tasks.ts). */
  readonly seen?: string | undefined;
  /** The host the page still shown was taken on. */
  readonly still?: string | undefined;
}): string {
  return [sources.address, sources.task, sources.seen, sources.still].find((site) => site !== undefined && site !== "") ?? "";
}
