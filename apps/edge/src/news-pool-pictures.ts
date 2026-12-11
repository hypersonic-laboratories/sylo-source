// The shared pool's picture for a story whose feed offered none: the lead picture its page names in its head (Open Graph, Twitter card, or a link). This is the
// parsing half, over text the pool fetched once for everyone; fetching and the per-run limits are in news-pool.ts. The page is untrusted: it is read with fixed
// patterns, nothing in it is followed, and an address it names is only kept, never requested here (a person's copy is fetched later under the guarded fetch's
// rules, redirects included).
//
// What is kept is an https address on a public name, of a file that can be a photo, not a logo or an icon, and not declared small. The page's own site is not
// required: the lead picture of most outlets lives on their image host. `keptAddress` is the one rule for every address the pool stores, a feed's included
// (news-pool-fetch.ts), and it holds an address to what a person's copy will accept of it, so an address no copy can use is never counted as a picture.

import { publicHost } from "@sylo/cli/guarded-fetch";
import { checkImageUrl, IMAGE_MIN_HEIGHT, IMAGE_MIN_WIDTH, notTheStory } from "@sylo/loop/feed-media";
import { decode } from "./news-pool-text.ts";

/** How much of a page is read for its head: the head ends in the first tens of kilobytes on nearly every site, and one that does not has none worth waiting for. */
export const HEAD_BYTES_MAX = 160_000;
/** The text the read stops after. */
export const HEAD_END = "</head>";
const ADDRESS_MAX = 2000;
const NOT_A_PHOTO = /\.(?:svg|ico|gif|bmp)(?:$|\?)/iu;

/** The names a page gives its lead picture under, best first. */
const NAMES = ["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"] as const;

/**
 * A tag's attributes, read by a pattern with the longest name (64) and value (8192) it takes, as `ATTRIBUTE_NAME_MAX` and `VALUE_MAX` in feed-media.ts. A name begins
 * after white space (or the quote that closed the last value) and has a bounded length, so a start can run no further than 64 letters before it fails: a match that could begin at every letter of a
 * long run, and run on to the end of the run each time, cost the square of the run (150,000 letters in one tag took about 25 seconds).
 */
function attributes(tag: string): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const each of tag.matchAll(/(?<=[\s"'])([a-z][a-z0-9:_-]{0,63})\s*=\s*(?:"([^"]{0,8192})"|'([^']{0,8192})')/giu)) {
    const name = (each[1] ?? "").toLowerCase();
    if (!found.has(name)) {
      found.set(name, each[2] ?? each[3] ?? "");
    }
  }
  return found;
}

function size(value: string | undefined): number | undefined {
  const parsed = value === undefined ? Number.NaN : Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Markup characters: an address holding one was escaped markup or a broken attribute, not a link. */
const MARKUP = /[<>"]/u;

/**
 * The address `raw` names on the page at `pageUrl`, if it may be kept: https, a public name (no IP literal, no port, no credentials), a file a photo can be, not a
 * logo, and no markup in it. It must also pass `checkImageUrl`, the rule a person's copy applies to the address before it fetches it, so every kept address is one
 * a copy can use.
 */
export function keptAddress(raw: string, pageUrl: string): string | undefined {
  const cleaned = decode(raw).trim();
  if (cleaned === "" || cleaned.length > ADDRESS_MAX || MARKUP.test(cleaned)) {
    return undefined;
  }
  let address: URL;
  try {
    address = new URL(cleaned, pageUrl);
  } catch {
    return undefined;
  }
  if (address.protocol !== "https:" || address.username !== "" || address.password !== "" || address.port !== "" || !publicHost(address.hostname)) {
    return undefined;
  }
  const href = address.href;
  if (href.length > ADDRESS_MAX || NOT_A_PHOTO.test(address.pathname) || notTheStory(href)) {
    return undefined;
  }
  // the picture's own host is the one a person's copy trusts for it (`pickedPost` passes it so), so only the address itself is judged here
  const checked = checkImageUrl(href, href, [address.hostname]);
  return checked === undefined || checked.length > ADDRESS_MAX ? undefined : checked;
}

interface Named {
  /** The addresses the head gives under the names in `NAMES`, as written. */
  readonly named: ReadonlyMap<string, string>;
  /** The `image_src` link's address, as written. */
  readonly linked: string | undefined;
  /** The Open Graph picture's declared size. */
  readonly width: number | undefined;
  readonly height: number | undefined;
}

function headOf(html: string): string {
  const end = html.search(/<\/head\s*>/iu);
  return html.slice(0, end === -1 ? HEAD_BYTES_MAX : end);
}

interface Found {
  named: Map<string, string>;
  linked: string | undefined;
  width: number | undefined;
  height: number | undefined;
}

/** Takes what one `<meta>` or `<link>` tag says into `into`, the first of each kind winning. */
function take(tag: string, kind: string, into: Found): void {
  const found = attributes(tag);
  if (kind === "link") {
    if (into.linked === undefined && /(?:^|\s)image_src(?:\s|$)/iu.test(found.get("rel") ?? "")) {
      into.linked = found.get("href");
    }
    return;
  }
  const key = (found.get("property") ?? found.get("name") ?? "").toLowerCase();
  const content = found.get("content");
  if (content === undefined) {
    return;
  }
  if (key === "og:image:width") {
    into.width ??= size(content);
  } else if (key === "og:image:height") {
    into.height ??= size(content);
  } else if ((NAMES as readonly string[]).includes(key) && !into.named.has(key)) {
    into.named.set(key, content);
  }
}

function namedIn(head: string): Named {
  const into: Found = { named: new Map(), linked: undefined, width: undefined, height: undefined };
  for (const tag of head.matchAll(/<(meta|link)\s[^<>]*>/giu)) {
    take(tag[0], (tag[1] ?? "").toLowerCase(), into);
  }
  return into;
}

/**
 * The lead picture a page's head names, or undefined. A picture the page declares smaller than a card can use (the width and height its markup gives, when it
 * gives them) is passed over for the next name, as is an address the rules above refuse. Reads no further than the head's end.
 */
export function leadPicture(html: string, pageUrl: string): string | undefined {
  const { named, linked, width, height } = namedIn(headOf(html));
  const small = (width !== undefined && width < IMAGE_MIN_WIDTH) || (height !== undefined && height < IMAGE_MIN_HEIGHT);
  const order = NAMES.flatMap((name) => {
    const raw = named.get(name);
    // the declared size belongs to the Open Graph picture; a Twitter card's picture is its own file
    return raw === undefined || (small && name.startsWith("og:")) ? [] : [raw];
  });
  for (const raw of linked === undefined ? order : [...order, linked]) {
    const kept = keptAddress(raw, pageUrl);
    if (kept !== undefined) {
      return kept;
    }
  }
  return undefined;
}
