// The values a fill typed (the browser-box spec, rule 81): each password or code of 4 code points or more, wiped from every text the box
// writes from a page or from Chrome into a result, until the box stops. The broker is the one process of one person's box, so they are kept
// here, where every page's text is written (`writtenName`), and no result can take a path that skips them. Memory only.
import { SECRET } from "./mask.ts";

/** A value shorter than this is wiped nowhere: it would wipe too much of every page. */
const SHORTEST = 4;
/** A value of ASCII digits, with at most one space or hyphen between each two, is also wiped in its digits' other groupings. */
const DIGITS_VALUE = /^[0-9](?:[ -]?[0-9])*$/;
/** What may stand between two of its digits on a page: one separator of the device-host spec's rule 13, as the masking reads a card. */
const SEPARATOR = /[-‐‑\p{Zs}]?/u.source;

/** What a wiped account reads as: the same words as `YOUR_ACCOUNT` in packages/loop/src/account-ids.ts, which the box cannot import. */
const YOUR_ACCOUNT = "your account";
/** A letter or digit of any script: the edge of a whole word (as `wholeWord` in packages/loop/src/account-ids.ts). */
const WORD = String.raw`[\p{L}\p{N}]`;

function escaped(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

class FilledValues {
  readonly #values = new Set<string>();
  readonly #digits: RegExp[] = [];
  readonly #accounts = new Map<string, RegExp>();

  /** A password or code a fill typed: wiped from every result from now on. */
  add(value: string): void {
    if ([...value].length < SHORTEST || this.#values.has(value)) {
      return;
    }
    this.#values.add(value);
    if (DIGITS_VALUE.test(value)) {
      const digits = value.replace(/[ -]/g, "");
      if (digits.length >= SHORTEST) {
        this.#digits.push(new RegExp([...digits].join(SEPARATOR), "gu"));
      }
    }
  }

  /**
   * The username or email a login fill typed: wiped from every result from now on, as `your account`, so the task never reads which account the
   * person holds at a site. An address (one `@`, no white space) goes whole, and as its `%40` form, in any case; anything else goes as a whole word
   * (no letter or digit of any script right before or after it), in any case, its white space read as any white space. Under 4 code points nothing.
   */
  addAccount(username: string): void {
    const value = username.trim();
    if ([...value].length < SHORTEST || this.#accounts.has(value)) {
      return;
    }
    const at = value.indexOf("@");
    const pattern =
      at > 0 && at < value.length - 1 && value.indexOf("@", at + 1) < 0 && !/\s/u.test(value)
        ? `${escaped(value)}|${escaped(value.replace("@", "%40"))}`
        : `(?<!${WORD})${value.split(/\s+/u).map(escaped).join(String.raw`\s+`)}(?!${WORD})`;
    this.#accounts.set(value, new RegExp(pattern, "giu"));
  }

  /**
   * An emailed sign-in link (the browser-box spec, rule 190): the address as written, the path, query and fragment of it (also with every escape read,
   * `%2F` and `%3D` included), the query and fragment alone, each value of the query and of the fragment that is long and holds a digit, and a token-like
   * last path segment, each wiped as a typed value is, so a page that echoes any of them, in any spelling, hands it to no result.
   */
  addLink(link: string): void {
    this.add(link);
    try {
      const { href, pathname, search, hash } = new URL(link);
      const last = pathname.split("/").at(-1) ?? "";
      for (const part of [
        // the address as the browser reads it (a host in lower case, a default port gone, characters escaped), and as a page would write it unescaped
        href,
        decodedOf(href),
        `${pathname}${search}${hash}`,
        decodedOf(`${pathname}${search}${hash}`),
        search.slice(1),
        decodedOf(search.slice(1)),
        hash.slice(1),
        decodedOf(hash.slice(1)),
        /[0-9]/.test(last) && /[A-Za-z]/.test(last) && last.length >= 8 ? last : "",
        ...segmentsOf(pathname),
        ...valuesOf(search.slice(1)),
        ...valuesOf(hash.slice(1)),
      ]) {
        this.add(part);
      }
    } catch {
      // Not an address: it was wiped as written.
    }
  }

  /** `text` with each value, then each digit form, made `[secret]`, compared code point by code point. */
  wipe(text: string): string {
    let wiped = text;
    for (const value of this.#values) {
      wiped = wiped.split(value).join(SECRET);
    }
    for (const digits of this.#digits) {
      wiped = wiped.replace(digits, SECRET);
    }
    for (const account of this.#accounts.values()) {
      wiped = wiped.replace(account, YOUR_ACCOUNT);
    }
    return wiped;
  }

  get size(): number {
    return this.#values.size;
  }

  /** The box stops: nothing is wiped any more, as nothing it filled is left. */
  forget(): void {
    this.#values.clear();
    this.#digits.length = 0;
    this.#accounts.clear();
  }
}

/** This box's filled values: one box, one broker process. */
export const filledValues = new FilledValues();

/** `text` with every percent-escape read, the reserved ones too, or nothing when they are not well formed or there are none. */
function decodedOf(text: string): string {
  try {
    const decoded = decodeURIComponent(text);
    return decoded === text ? "" : decoded;
  } catch {
    return "";
  }
}

/** Whether a piece of an address could be a token: 8 characters or more with a digit among them, or 16 or more of any kind. */
function tokenLike(piece: string): boolean {
  return piece.length >= 16 || (piece.length >= 8 && /[0-9]/.test(piece));
}

/** The values of a query (or of a fragment written as one) that could be a token. Read, as a page reads them. */
function valuesOf(query: string): string[] {
  return [...new URLSearchParams(query).values()].filter(tokenLike);
}

/** Every segment of a path that could be a token, as written and read: a token is as often before a trailing slash or a word as it is last. */
function segmentsOf(pathname: string): string[] {
  const segments = pathname.split("/").filter(tokenLike);
  return [...segments, ...segments.map(decodedOf).filter(tokenLike)];
}
