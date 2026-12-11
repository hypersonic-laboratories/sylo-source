// The pictures of the person's Mepedia pages (client protocol, rules 618 to 632). A device sends a small square JPEG with `picture_put`; this
// desk checks that the page is there, has the picture made again by the server's own encoder (@sylo/loop/picture-clean), keeps it sealed (the picture
// store) and tells every full device what the page now holds. A device learns which pictures there are, and at which version, in its sync, and
// asks (`picture_get`) for those it lacks. A picture is the person's content: it goes only to their own devices and into their sealed store, and
// what is logged is a count, a size and a code, never a key or a byte.
import { cleanPicture } from "@sylo/loop/picture-clean";
import { hasRoomForPicture, type PictureAdd, type PictureCredit, type PictureRef, type PictureStore } from "@sylo/loop/picture-store";
import type { KeptValues } from "@sylo/loop/reaction-turns";
import { type NoteSubject, type PageStore, YOU_PAGE_ADDRESS } from "@sylo/loop/store";
import { SYLO_PAGE_ADDRESS } from "@sylo/mepedia/seed";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { PictureFrame, PictureGetFrame, PicturePutFrame, PictureRemoveFrame, PicturesFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { PICTURE_KEY, PICTURE_KEY_SYLO, PICTURE_KEY_YOU, type PictureRefusal } from "@sylo/protocol/client/pictures";
import { type Log, logEvent } from "./log.ts";
import { Allowance } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** The most pictures kept in any minute, all the person's connections together (rule 625): a loop guard, never a limit a person meets. */
export const PICTURE_PUTS_A_MINUTE = 30;
/** The most `picture_get` answered in any minute, all the person's connections together (rule 621): 25 of eight make a first sync of every picture there can be. */
export const PICTURE_GETS_A_MINUTE = 120;
/** Where the page each of the person's own two pictures belongs to is kept, by key: the pages' ids, which a store tells of a removal and their addresses are not. */
const PAGES_KEY = "mepedia.pictures.pages";
/** Where the removals still to be checked are kept: ids of pages that were removed while no keys were held, to find out whether they are gone. */
const GONE_KEY = "mepedia.pictures.gone";
/** The most removals waited for: older ones are let go, the page's picture then outliving it only until the person next removes it. */
const GONE_MAX = 64;

/**
 * Whether the page with this id holds a picture the person gave it: a fetched one carries a credit, and is no choice of theirs. Opens the picture,
 * so it needs keys (`SealedStoreLocked` where there are none). Fails closed: a picture that is listed but can't be opened or read keeps its page.
 */
export async function personPicked(pictures: PictureStore, page: string): Promise<boolean> {
  if (!(await pictures.refs()).some((ref) => ref.key === page)) {
    return false;
  }
  try {
    const picture = await pictures.get(page);
    return picture === undefined || picture.credit === undefined;
  } catch (error) {
    if (error instanceof SealedStoreLocked) {
      throw error;
    }
    return true;
  }
}

export interface PictureDeskHost {
  readonly log?: Log;
  readonly pictures: PictureStore;
  /** The pages, to find out whether the page of a picture is there. */
  readonly pages: Pick<PageStore, "get">;
  /**
   * The id of the page for a subject the person's notes name, made bare (no article yet) when your Sylo keeps none, so a picture can be given
   * to a page from the moment a note names it; none for a subject no kept note names, or one the store refuses.
   */
  readonly makePage: (subject: NoteSubject) => Promise<string | undefined>;
  /** This object's own small values: the pages' ids behind `you` and `sylo`, and the removals to check. Plain numbers and ids, no word. */
  readonly kept: KeptValues;
  readonly now: () => number;
  /** The person put a picture on the page with this id, or took its picture away: told so that no picture is fetched for the page after. */
  readonly settled?: (page: string) => void;
  /** Whether the person's words can be opened now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Tells every full device that takes pictures, as the minor of each reads it. */
  readonly broadcast: (frame: PictureFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
}

/** `{ you: pageId, sylo: pageId }` as kept: the ids of the pages the two pictures of the person's own were given to. */
function pagesOf(kept: KeptValues): Record<string, string> {
  const value = kept.get(PAGES_KEY);
  if (typeof value !== "object" || value === null) {
    return {};
  }
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function goneOf(kept: KeptValues): string[] {
  const value = kept.get(GONE_KEY);
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

export class PictureDesk {
  readonly #host: PictureDeskHost;
  readonly #log: Log;
  readonly #puts = new Allowance(PICTURE_PUTS_A_MINUTE);
  readonly #gets = new Allowance(PICTURE_GETS_A_MINUTE);

  constructor(host: PictureDeskHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** `picture_put` (rule 619): a refusal goes to the connection that sent it alone; a kept picture to every device. */
  async put(socket: WebSocket, frame: PicturePutFrame): Promise<void> {
    const refuse = (code: PictureRefusal) => {
      this.#log("picture.refused", { code });
      if (frame.key !== undefined) {
        this.#host.sendTo(socket, { type: "picture", key: frame.key, code });
      } else if (frame.subject !== undefined) {
        this.#host.sendTo(socket, { type: "picture", subject: frame.subject, code });
      }
    };
    if (!this.#host.ready()) {
      this.#host.rekey();
      refuse("no_keys");
      return;
    }
    if (!this.#puts.take(this.#host.now())) {
      refuse("busy");
      return;
    }
    const sent = decodeBase64url(frame.data);
    if (sent === undefined || sent.length === 0) {
      refuse("invalid");
      return;
    }
    try {
      const found = await this.#found(frame, sent);
      if (typeof found === "string") {
        refuse(found);
        return;
      }
      const { key, page, clean } = found;
      const kept = await this.#host.pictures.put({ key, bytes: clean, at: this.#host.now() });
      if (kept.outcome !== "kept") {
        refuse(kept.outcome);
        return;
      }
      this.#remember(key, page);
      this.#host.settled?.(page);
      this.#log("picture.kept", { bytes: clean.length, resent: sent.length });
      this.#host.broadcast({ type: "picture", key, version: kept.v, data: encodeBase64url(clean) });
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        this.#host.rekey();
        refuse("no_keys");
        return;
      }
      throw error;
    }
  }

  /**
   * The page, its key and the picture made again for a `picture_put`, or why not. The page first: a picture for a page that is not there is no work
   * to do. A page named by its subject (rule 619) is made when it is not there, once the picture is known to be one: a refused picture makes no page.
   */
  async #found(frame: PicturePutFrame, sent: Uint8Array): Promise<{ key: string; page: string; clean: Uint8Array } | PictureRefusal> {
    if (frame.key !== undefined) {
      const page = await this.#page(frame.key);
      const clean = page === undefined ? undefined : cleanPicture(sent);
      if (page === undefined) {
        return "no_page";
      }
      return clean === undefined ? "invalid" : { key: frame.key, page, clean };
    }
    const clean = cleanPicture(sent);
    if (clean === undefined) {
      return "invalid";
    }
    // a picture the person has no room for makes no page: it would stay behind with nothing in it
    if (!hasRoomForPicture((await this.#host.pictures.refs()).length)) {
      return "full";
    }
    const page = frame.subject === undefined ? undefined : await this.#host.makePage(frame.subject);
    return page === undefined ? "no_page" : { key: await this.#keyOf(page), page, clean };
  }

  /** The key a picture of the page `id` is kept under: `you` and `sylo` for the person's own two pages, which a subject can name too, else the page's id. */
  async #keyOf(id: string): Promise<string> {
    const address = (await this.#host.pages.get({ id }))?.address;
    if (address === YOU_PAGE_ADDRESS) {
      return PICTURE_KEY_YOU;
    }
    return address === SYLO_PAGE_ADDRESS ? PICTURE_KEY_SYLO : id;
  }

  /** The pictures the person's pages hold now, for the article pass to find the pages that hold none. Opens nothing. */
  async held(): Promise<readonly PictureRef[]> {
    return this.#host.pictures.refs();
  }

  /**
   * A picture fetched for a public page (`@sylo/loop/page-wikipedia`), already made again by the picture cleaner: kept sealed beside the page, with
   * its credit, and told to every full device as a picked one is. Only while the page holds none, decided in the store's own step: a picture the
   * person picked, or one they removed and picked again, is never replaced. `no_page` for a page that is gone or is one of the person's own two, which
   * have their pictures from the person alone.
   */
  async keepFetched(page: string, clean: Uint8Array, credit: PictureCredit): Promise<PictureAdd | { readonly outcome: "no_keys" | "no_page" }> {
    if (!this.#host.ready()) {
      return { outcome: "no_keys" };
    }
    try {
      const there = await this.#host.pages.get({ id: page });
      if (there === undefined || (await this.#keyOf(page)) !== page) {
        return { outcome: "no_page" };
      }
      const kept = await this.#host.pictures.add({ key: page, bytes: clean, at: this.#host.now(), credit });
      if (kept.outcome === "kept") {
        this.#log("picture.kept", { bytes: clean.length, fetched: true });
        this.#host.broadcast({ type: "picture", key: page, version: kept.v, data: encodeBase64url(clean) });
      }
      return kept;
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return { outcome: "no_keys" };
      }
      throw error;
    }
  }

  /** `picture_remove` (rule 620): told to all, whether or not the page had one, so a device that still shows it lets go. */
  async remove(socket: WebSocket, frame: PictureRemoveFrame): Promise<void> {
    if (!this.#host.ready()) {
      this.#host.rekey();
      this.#host.sendTo(socket, { type: "picture", key: frame.key, code: "no_keys" });
      return;
    }
    const had = await this.#host.pictures.remove(frame.key);
    this.#forget(frame.key);
    if (frame.key !== PICTURE_KEY_YOU && frame.key !== PICTURE_KEY_SYLO) {
      this.#host.settled?.(frame.key);
    }
    this.#log("picture.removed", { had });
    this.#host.broadcast({ type: "picture", key: frame.key });
  }

  /**
   * `picture_get` (rule 621): each picture asked for, to the connection that asked alone: `picture` with its data and `version`, or with neither for a page
   * that has none now. Without keys, or past the allowance, each is refused with the code.
   */
  async get(socket: WebSocket, frame: PictureGetFrame): Promise<void> {
    const refuse = (code: PictureRefusal) => {
      this.#log("picture.refused", { code });
      for (const key of frame.keys) {
        this.#host.sendTo(socket, { type: "picture", key, code });
      }
    };
    if (!this.#host.ready()) {
      this.#host.rekey();
      refuse("no_keys");
      return;
    }
    if (!this.#gets.take(this.#host.now())) {
      refuse("busy");
      return;
    }
    try {
      for (const key of frame.keys) {
        const held = await this.#host.pictures.get(key);
        this.#host.sendTo(
          socket,
          held === undefined ? { type: "picture", key } : { type: "picture", key, version: held.at, data: encodeBase64url(held.bytes) },
        );
      }
      this.#log("picture.read", { count: frame.keys.length });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      this.#host.rekey();
      refuse("no_keys");
    }
  }

  /**
   * A page was removed (rule 626): the picture it had goes with it, and every device is told. A page's picture is kept under its id; the person's own
   * page and your Sylo's under `you` and `sylo`, which the page's id is remembered for when its picture is put. A store tells of a removal from inside
   * the step that does it, which may be undone after, so the page is read again; where it can't be read for want of keys, the removal waits (`sweep`).
   */
  async pageGone(id: string): Promise<void> {
    const named = [...(PICTURE_KEY.test(id) ? [id] : []), ...Object.entries(pagesOf(this.#host.kept)).flatMap(([key, page]) => (page === id ? [key] : []))];
    // only a page whose picture is held has anything to do; nothing is read of any other
    const held = new Set((await this.#host.pictures.refs()).map((ref) => ref.key));
    const keys = named.filter((key) => held.has(key));
    if (keys.length === 0) {
      this.#unwait(id);
      return;
    }
    let there: boolean;
    try {
      there = (await this.#host.pages.get({ id })) !== undefined;
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      this.#host.kept.put(GONE_KEY, [...goneOf(this.#host.kept).filter((waiting) => waiting !== id), id].slice(-GONE_MAX));
      this.#log("picture.gone_waits", {});
      return;
    }
    this.#unwait(id);
    if (there) {
      return;
    }
    for (const key of keys) {
      if (await this.#host.pictures.remove(key)) {
        this.#log("picture.removed", { had: true, with: "page" });
        this.#host.broadcast({ type: "picture", key });
      }
      this.#forget(key);
    }
  }

  #unwait(id: string): void {
    const waiting = goneOf(this.#host.kept);
    if (waiting.includes(id)) {
      this.#host.kept.put(
        GONE_KEY,
        waiting.filter((one) => one !== id),
      );
    }
  }

  /** Once keys are held: the removals that waited for them are checked. Queued by whoever calls it, never waited for. */
  async sweep(): Promise<void> {
    for (const id of goneOf(this.#host.kept)) {
      await this.pageGone(id);
    }
  }

  /** The pictures a connection's sync holds (rule 621): which there are and at which version, none of them opened; none without keys, which the sync waits for. */
  async syncFrames(): Promise<PicturesFrame[]> {
    if (!this.#host.ready()) {
      return [];
    }
    const held = await this.#host.pictures.refs();
    this.#log("picture.listed", { count: held.length });
    return [{ type: "pictures", held: held.map(({ key, v }) => ({ key, version: v })) }];
  }

  /** The id of the page a key names, or undefined when there is none: `you` and `sylo` by their addresses, any other key by its id. */
  async #page(key: string): Promise<string | undefined> {
    const addresses: Record<string, string> = { [PICTURE_KEY_YOU]: YOU_PAGE_ADDRESS, [PICTURE_KEY_SYLO]: SYLO_PAGE_ADDRESS };
    const address = addresses[key];
    return (await this.#host.pages.get(address === undefined ? { id: key } : { address }))?.id;
  }

  #remember(key: string, page: string): void {
    if (key === PICTURE_KEY_YOU || key === PICTURE_KEY_SYLO) {
      this.#host.kept.put(PAGES_KEY, { ...pagesOf(this.#host.kept), [key]: page });
    }
  }

  #forget(key: string): void {
    const { [key]: _gone, ...rest } = pagesOf(this.#host.kept);
    this.#host.kept.put(PAGES_KEY, rest);
  }
}
