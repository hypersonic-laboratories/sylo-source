// One way to read a paged listing in full. A person's own listing (devices, connected accounts, backups, files, a chain of heads) has no page count
// of its own to be cut at: it ends when the backend names no next page, whatever the account holds. What stops a read early is only a backend that is
// wrong: a cursor that does not move on or comes back (the listing would never end), a page with nothing in it that still names a next page (no
// honest backend sends one: every spec for these listings holds a page to at least one item when more follow), a read of more pages than any real
// listing takes, and, where the backend's own spec bounds a listing, one past that bound. Nothing here logs.

/** One page: its items, and the cursor to ask for the page after (absent on the last). */
export interface Page<T, C> {
  readonly items: readonly T[];
  /** How many entries the backend's page held, when the caller drops some of them from `items` (a record that does not open): an empty page is judged by this. */
  readonly held?: number;
  readonly next?: C;
}

/** No listing a person has is read in more pages than this: 1000 pages are 1000 heads, 100000 records or 50000 files at their page sizes. */
export const MAX_PAGES = 1000;

/**
 * Why a listing was refused: the backend's cursor did not move on (`cursor`), the listing ran past what the spec lets it hold (`bound`), a page held
 * nothing and still named a next page (`empty`), or the read went past `MAX_PAGES` pages (`pages`).
 */
export type PagingReason = "cursor" | "bound" | "empty" | "pages";

const MESSAGES: Record<PagingReason, string> = {
  cursor: "a listing answered a cursor that does not move on",
  bound: "a listing ran past what the backend's spec lets it hold",
  empty: "a listing answered an empty page that names a next page",
  pages: "a listing ran past the most pages a read takes",
};

export class PagingRefused extends Error {
  override readonly name = "PagingRefused";
  readonly reason: PagingReason;

  constructor(reason: PagingReason) {
    super(MESSAGES[reason]);
    this.reason = reason;
  }
}

/** A bound the backend's own spec sets on a whole listing. Absent for a listing the spec does not bound. */
export interface PagingBound<T> {
  readonly items?: number;
  readonly bytes?: { readonly max: number; readonly of: (item: T) => number };
}

/**
 * A user's chain holds at most 1000 heads and 16777216 bytes of heads (backend API spec, rule 79, provisional): a chain read past either is not
 * the account's.
 */
export const CHAIN_BOUND: PagingBound<Uint8Array> = { items: 1000, bytes: { max: 16_777_216, of: (head) => head.length } };

export interface ReadPagesOptions<T, C> {
  /** The cursor of the first page, when it is not "from the start" (a chain read from a given seq). */
  readonly start?: C;
  /**
   * `rising`: each page's cursor is past the one it was asked from, as the backend's integer seqs and ASCII-ordered ids are (a cursor that is
   * not is refused). `opaque`: a cursor only has to be one not asked before, as an opaque cursor is (the files' list).
   */
  readonly order: "rising" | "opaque";
  readonly bound?: PagingBound<T>;
  /** The most pages one read takes (`MAX_PAGES` when absent); a listing that names a next page past it is refused. */
  readonly pages?: number;
}

/** Whether `items` and `bytes` are past what `bound` lets a listing hold. */
function pastBound<T>(bound: PagingBound<T> | undefined, items: number, bytes: number): boolean {
  return (bound?.items !== undefined && items > bound.items) || (bound?.bytes !== undefined && bytes > bound.bytes.max);
}

/** Why the read must stop at a page that names the cursor `next` (asked from `from`, after `pages` pages), or undefined to read on. */
function refusalAt<T, C extends number | string>(
  read: Page<T, C> & { readonly next: C },
  from: C | undefined,
  asked: ReadonlySet<C>,
  pages: number,
  options: ReadPagesOptions<T, C>,
): PagingReason | undefined {
  if ((read.held ?? read.items.length) === 0) {
    return "empty";
  }
  if (pages >= (options.pages ?? MAX_PAGES)) {
    return "pages";
  }
  if (asked.has(read.next) || (options.order === "rising" && from !== undefined && read.next <= from)) {
    return "cursor";
  }
  return undefined;
}

/**
 * Every item of a listing, `page(from)` giving each page from the cursor `from` (undefined for the first). It ends when a page names no next
 * cursor. It throws `PagingRefused` for a cursor that does not move on or was asked before, for a page with no entries that names a next, for
 * more than `pages` pages, and for a listing past `bound`; whatever `page` throws goes on.
 */
export async function readPages<T, C extends number | string>(
  page: (from: C | undefined) => Promise<Page<T, C>>,
  options: ReadPagesOptions<T, C>,
): Promise<T[]> {
  const items: T[] = [];
  const asked = new Set<C>();
  let bytes = 0;
  let pages = 0;
  let from = options.start;
  for (;;) {
    if (from !== undefined) {
      asked.add(from);
    }
    const read = await page(from);
    pages += 1;
    items.push(...read.items);
    bytes += read.items.reduce((sum, item) => sum + (options.bound?.bytes?.of(item) ?? 0), 0);
    if (pastBound(options.bound, items.length, bytes)) {
      throw new PagingRefused("bound");
    }
    if (read.next === undefined) {
      return items;
    }
    const refusal = refusalAt({ ...read, next: read.next }, from, asked, pages, options);
    if (refusal !== undefined) {
      throw new PagingRefused(refusal);
    }
    from = read.next;
  }
}
