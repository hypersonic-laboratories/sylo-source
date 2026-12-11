/**
 * Where an old Remote address lands: Code's own. Remote became Code (the route `/code`, its app id still `remote`), and every address ever handed out (an old
 * notification, a Journal link, a bookmark, a dev launch) keeps opening the same thing, for good: the route files under src/app/remote redirect here. The query
 * and the hash ride along, so a deep link keeps its place.
 */

/** Code's page, a session's or one of its pages, with the query and hash it was asked with: `/remote/run1?x=1#h` becomes `/code/run1?x=1#h`. */
export function codeHref(rest?: string | readonly string[], query: Readonly<Record<string, string | readonly string[] | undefined>> = {}, hash = ""): string {
  const parts = typeof rest === "string" ? [rest] : (rest ?? []);
  const path = parts.flatMap((part) => part.split("/")).filter((part) => part !== "");
  const base = path.length > 0 ? `/code/${path.map(encodeURIComponent).join("/")}` : "/code";
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    for (const one of typeof value === "string" ? [value] : value) pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(one)}`);
  }
  const tail = hash === "" || hash === "#" ? "" : hash.startsWith("#") ? hash : `#${hash}`;
  return `${base}${pairs.length > 0 ? `?${pairs.join("&")}` : ""}${tail}`;
}

const OLD_LINK = /^(?:[a-z][a-z0-9+.-]*:\/\/)?\/?remote(?=[/?#]|$)(.*)$/is;

/**
 * Code's address for an old Remote link the system opened the app with (`sylo://remote/<id>?fixture=twin`, `/remote`), or undefined for any other link. The router
 * is handed this first (src/app/+native-intent.ts), so the old route never mounts on a phone. The web reads its own address, where src/app/remote redirects instead.
 */
export function codeLink(link: string): string | undefined {
  const match = link.match(OLD_LINK);
  return match === null ? undefined : `/code${match[1]}`;
}
