/**
 * Where an old Library address lands: Drive's own. The Library became Drive (the route `/drive`, its app id still `library`), and every address
 * ever handed out (an old message's link, a notification, the web address bar, a dev launch) keeps opening the same thing, for good: the route
 * files under src/app/library redirect here. The query rides along (`?filter=photos`, `?open=<id>`), so a deep link keeps its place.
 */

/** Drive's page, or one item's, with the query it was asked with: `/library/porter-k7q2?zoom=2` becomes `/drive/porter-k7q2?zoom=2`. */
export function driveHref(id?: string | string[], query: Readonly<Record<string, string | readonly string[] | undefined>> = {}): string {
  const item = Array.isArray(id) ? id.join("/") : id;
  const base = item ? `/drive/${item.split("/").map(encodeURIComponent).join("/")}` : "/drive";
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    for (const one of typeof value === "string" ? [value] : value) pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(one)}`);
  }
  return pairs.length > 0 ? `${base}?${pairs.join("&")}` : base;
}

/** A file's preview, a root route over the shell (src/app/file/[id].tsx), with the query it was asked with. */
export function fileHref(id?: string | string[], query: Readonly<Record<string, string | readonly string[] | undefined>> = {}): string {
  const item = Array.isArray(id) ? id.join("/") : id;
  if (!item) return driveHref(undefined, query);
  return driveHref(item, query).replace(/^\/drive\//, "/file/");
}

const OLD_LINK = /^(?:[a-z][a-z0-9+.-]*:\/\/)?\/?library(?=[/?#]|$)(.*)$/is;

/**
 * Drive's address for an old Library link the system opened the app with (`sylo://library/<id>?zoom=2`, `/library`), or undefined for any other link. The
 * router is handed this first (src/app/+native-intent.ts), so the old route never mounts on a phone: a root-level route that redirects would put a second app
 * over the first when the app is already open. The web reads its own address, where the route files in src/app/library redirect instead.
 */
export function driveLink(link: string): string | undefined {
  const match = link.match(OLD_LINK);
  return match === null ? undefined : `/drive${match[1]}`;
}
