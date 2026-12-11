// The pages a page-view count may name: a fixed list, so a path a visitor types (an id, an address, a token) never becomes a stored value.
// A path off the list, with its query and fragment already gone, counts as "other".

/** The site's languages other than English, which are served under a prefix of their own (`/ko/pricing`). */
const LOCALES = ["ko", "ja", "es", "zh-tw", "de", "fr", "pt-br"];
/** The pages every language has. */
const TRANSLATED = ["/", "/pricing", "/download"];
const PAGES = [
  "/affiliates",
  "/privacy",
  "/terms",
  "/security",
  "/about",
  "/blog",
  "/legal/privacy",
  "/legal/terms",
  "/legal/support",
  "/legal/delete-account",
];
const APP_PAGES = ["/app/privacy", "/app/terms"];

export const OTHER_PATH = "other";
export const BLOG_POSTS = "/blog/*";

const KNOWN: ReadonlySet<string> = new Set([
  ...TRANSLATED,
  ...PAGES,
  ...APP_PAGES,
  ...LOCALES.flatMap((code) => TRANSLATED.map((page) => (page === "/" ? `/${code}` : `/${code}${page}`))),
]);

/** The page a path is, by the list: the path without a query, a fragment, a trailing slash or capitals, `/blog/*` for any post, else "other". */
export function pageOf(path: string): string {
  const bare = (path.split(/[?#]/, 1)[0] ?? "").toLowerCase();
  if (!bare.startsWith("/") || bare.length > 200) {
    return OTHER_PATH;
  }
  const page = bare.length > 1 ? bare.replace(/\/+$/, "") : bare;
  if (page.startsWith("/blog/")) {
    return BLOG_POSTS;
  }
  return KNOWN.has(page) ? page : OTHER_PATH;
}
