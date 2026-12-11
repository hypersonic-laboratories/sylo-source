// The picture at the head of a page document (the client protocol, rules on pictures and on pages): when a page is written whole and cites an article on
// English Wikipedia among its sources, that article's lead picture is fetched the way a Mepedia page's is (`wikipedia-picture.ts`: the summary, the
// thumbnail, the licence; plain GETs held to Wikipedia's two hosts, no model, no search, at most five requests, one deadline), made again by the picture
// cleaner, kept sealed under the document's id (the picture store, `picture` to every full device) and credited on the page. A page with no such source,
// a person's article, an article without a free picture or a lookup that fails gets none, and the page keeps the drawing it always has. Nothing here
// keeps or logs a title, an address or a byte: the host's log holds counts, a code and a duration.

import type { GuardedFetch } from "@sylo/cli/guarded-fetch";
import { citedArticleTitle } from "@sylo/loop/page-wikipedia";
import type { PictureStore } from "@sylo/loop/picture-store";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { readPage } from "@sylo/protocol/client/doc-page";
import type { PictureFrame } from "@sylo/protocol/client/frames";
import { MAX_PICTURES } from "@sylo/protocol/client/pictures";
import { type Log, logEvent } from "./log.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { lookUpCitedPicture, lookupSignal } from "./wikipedia-picture.ts";

/** Pictures of pages never take the last of the person's room: Mepedia's pages keep at least this many of the `MAX_PICTURES`. */
export const PAGES_ROOM = 40;

export interface DocumentPicturesHost {
  readonly log?: Log;
  /** The document with this id, whole; undefined for one that is gone. */
  readonly document: (id: string) => Promise<{ readonly text: string; readonly state: string } | undefined>;
  readonly pictures: PictureStore;
  /** The fetch, held to Wikipedia's hosts on every hop; undefined where there is none, when nothing is looked up. */
  readonly fetch: () => GuardedFetch | undefined;
  /** Whether the person's words can be opened now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Whether the person asked your Sylo to keep nothing about them (the keeping's `remember`), which nothing here is fetched for. */
  readonly forgets: () => Promise<boolean>;
  readonly broadcast: (frame: PictureFrame) => void;
  /** The deadline of one lookup; `lookupSignal()` when not given. */
  readonly deadline?: () => AbortSignal;
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
}

export class DocumentPictures {
  readonly #host: DocumentPicturesHost;
  readonly #log: Log;
  /** The documents being looked up, so a second write of the same page doesn't start another. */
  readonly #busy = new Set<string>();

  constructor(host: DocumentPicturesHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** The document with this id was written whole. Looks up its picture and keeps it; never rejects, and never waits for the network inside a store's step. */
  async written(id: string): Promise<void> {
    if (this.#busy.has(id)) {
      return;
    }
    this.#busy.add(id);
    try {
      await this.#lookUp(id);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    } finally {
      this.#busy.delete(id);
    }
  }

  async #lookUp(id: string): Promise<void> {
    const { fetch, pictures } = this.#host;
    const get = fetch();
    if (get === undefined || !this.#host.ready()) {
      return;
    }
    const doc = await this.#host.document(id);
    const read = doc === undefined || doc.state !== "ready" ? undefined : readPage(doc.text);
    const source = read?.page.sources.map((one) => citedArticleTitle(one.url)).find((title) => title !== undefined);
    if (source === undefined) {
      return;
    }
    const held = await pictures.refs();
    if (held.some((ref) => ref.key === id) || held.length >= MAX_PICTURES - PAGES_ROOM || (await this.#host.forgets())) {
      return;
    }
    const began = this.#host.now();
    const looked = await lookUpCitedPicture(get, source, (this.#host.deadline ?? lookupSignal)());
    const took = this.#host.now() - began;
    if (looked.outcome !== "found") {
      this.#log("pages.document_picture", { outcome: looked.outcome, reason: looked.reason, requests: looked.requests, duration_ms: took });
      return;
    }
    // the document may have been deleted, or the keys let go, while the requests were out
    if ((await this.#host.document(id)) === undefined || !this.#host.ready()) {
      return;
    }
    const kept = await pictures.add({ key: id, bytes: looked.bytes, at: this.#host.now(), credit: looked.credit });
    this.#log("pages.document_picture", { outcome: kept.outcome, requests: looked.requests, bytes: looked.bytes.length, duration_ms: took });
    if (kept.outcome === "kept") {
      this.#host.broadcast({ type: "picture", key: id, version: kept.v, data: encodeBase64url(looked.bytes) });
    }
  }

  /** The document with this id is gone (deleted or erased): its picture goes with it, and every device is told. */
  async gone(id: string): Promise<void> {
    try {
      if (await this.#host.pictures.remove(id)) {
        this.#log("picture.removed", {});
        this.#host.broadcast({ type: "picture", key: id });
      }
    } catch (error) {
      this.#host.failed(error);
    }
  }
}
