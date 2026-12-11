// Where the pictures of the person's Mepedia pages are kept (client protocol, rules 618 to 632): one sealed record for each page that has one,
// holding the small square JPEG the server made of what a device sent. Every store implements it, the sealed one for an account and the plaintext
// one for local development. What a store keeps in the clear is content-free: the page's key, a time and a size.
import { MAX_PICTURE_BYTES, MAX_PICTURES, PICTURE_KEY } from "@sylo/protocol/client/pictures";

/** Where a picture fetched for a page is from, kept sealed with it and shown with the page's sources. A picture a person picked has none. */
export interface PictureCredit {
  /** The article it is from, `https://en.wikipedia.org/wiki/…`. */
  readonly page: string;
  /** The licence the file is under, as its page says: `CC BY-SA 4.0`, `Public domain`. */
  readonly licence: string;
  /** Who made it, when the file's page names them. */
  readonly author?: string;
}

/** A picture as a store holds it. */
export interface PagePicture {
  /** `you`, `sylo`, or the id of any other page. */
  readonly key: string;
  /** The JPEG, with nothing in it but pixels. */
  readonly bytes: Uint8Array;
  /**
   * When it was kept, in milliseconds, and its version too: a store keeps a page's next picture at least one more than the one it replaces, so no two
   * pictures a page has held share one while it holds any.
   */
  readonly at: number;
  /** Where it is from, for one fetched from Wikipedia; none for one the person picked. */
  readonly credit?: PictureCredit;
}

/** Which picture a page holds and its version (`PagePicture.at`), with none of it opened. */
export interface PictureRef {
  readonly key: string;
  readonly v: number;
}

/** What keeping a picture came to: kept, at a version, or not kept for the reason. */
export type PicturePut = { readonly outcome: "kept"; readonly v: number } | { readonly outcome: "full" | "invalid" };

/** What adding a picture came to: as `PicturePut`, or `present` (nothing kept) for a page that holds one already. */
export type PictureAdd = PicturePut | { readonly outcome: "present" };

export interface PictureStore {
  /** Keeps a page's picture, replacing the one it had: `full` (and nothing kept) for a new page's when the person holds `MAX_PICTURES` already. */
  put(picture: PagePicture): Promise<PicturePut>;
  /** Keeps a page's picture only while it holds none, in one step with the look: a picture the person picked is never replaced by a fetched one. */
  add(picture: PagePicture): Promise<PictureAdd>;
  /** Which pictures the person's pages hold, at which version, oldest first. Opens nothing, so it needs no key. */
  refs(): Promise<readonly PictureRef[]>;
  /** A page's picture, opened; undefined for a page with none. Needs the key. */
  get(key: string): Promise<PagePicture | undefined>;
  /** Takes a page's picture away; false for a page with none. Needs no key: nothing is opened. */
  remove(key: string): Promise<boolean>;
}

const CREDIT_PAGE = /^https:\/\/en\.wikipedia\.org\/wiki\/[^\s?#<>"'`\\[\]|]{1,200}$/u;
/** The most code points of a credit's licence and of its author. */
export const CREDIT_LICENCE_MAX = 60;
export const CREDIT_AUTHOR_MAX = 80;

function isPlain(text: unknown, most: number): boolean {
  return typeof text === "string" && text !== "" && text === text.trim() && Array.from(text).length <= most && !/[\p{Cc}\p{Cf}\u2028\u2029|"<>[\]]/u.test(text);
}

/** Whether a credit is one a store may keep: an English Wikipedia article's address, a plain licence, and an author that is plain when there is one. */
export function isCredit(credit: unknown): credit is PictureCredit {
  if (typeof credit !== "object" || credit === null) {
    return false;
  }
  const { page, licence, author } = credit as Record<string, unknown>;
  return (
    typeof page === "string" && CREDIT_PAGE.test(page) && isPlain(licence, CREDIT_LICENCE_MAX) && (author === undefined || isPlain(author, CREDIT_AUTHOR_MAX))
  );
}

/** Whether a picture is one a store may keep: a key that names a page, bytes within the cap, and a credit that is one when it has any. */
export function isPicture(picture: PagePicture): boolean {
  return (
    PICTURE_KEY.test(picture.key) &&
    picture.bytes.length > 0 &&
    picture.bytes.length <= MAX_PICTURE_BYTES &&
    Number.isFinite(picture.at) &&
    (picture.credit === undefined || isCredit(picture.credit))
  );
}

/** Whether one more page can have a picture beside `held` others. */
export function hasRoomForPicture(held: number): boolean {
  return held < MAX_PICTURES;
}
