// The address of an item's page on the web app, the link Share hands over (./share.ts).

/** The link to an item's page on `origin` (an origin with no scheme and path), or undefined where there is no web app to open it. */
export function hubLink(id: string, origin: string | undefined): string | undefined {
  return origin === undefined ? undefined : `${origin.replace(/\/+$/, "")}/hub/page?id=${encodeURIComponent(id)}`;
}
