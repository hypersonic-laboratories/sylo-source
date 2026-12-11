// A picture for each new public page, from Wikipedia (`@sylo/loop/page-wikipedia`): after the article pass has written its pages, this pass looks up, for
// at most `PICTURES_A_PASS` pages of a kind anyone may look up that hold no picture and were not looked up lately, the page named by the title (never a
// person, a pet, the person's own page or their Sylo's), and keeps the thumbnail as a picked picture is kept: made again by the picture cleaner, sealed in
// the picture store, told to every full device. It costs no model call and no search: four plain requests to Wikipedia and Wikimedia, from this
// object, so the title of a public page is all that leaves, and never from the device. No count of a day holds lookups back: a pause Wikipedia asks
// for (`wikipedia-rest.ts`) ends a pass. A page with no confident match is not looked up again for `PICTURE_MISS_MS`, and one that failed for the
// service's or the network's sake for `PICTURE_RETRY_MS`. A picture the person picked is never replaced (the store adds only to a page with none), and one they took away is not fetched again.
// Nothing here keeps or logs a title, an address or a word: the log holds counts, codes and durations, and what is kept beside the store is page ids and times.
import type { GuardedFetch } from "@sylo/cli/guarded-fetch";
import { beingsOf } from "@sylo/loop/page-public";
import { electPictures, PICTURE_MISS_MS, PICTURES_A_PASS, type PictureCandidate } from "@sylo/loop/page-wikipedia";
import { hasRoomForPicture, type PictureAdd, type PictureCredit, type PictureRef } from "@sylo/loop/picture-store";
import { type KeepingRead, MAX_NOTES, MAX_PAGES, type Note, type NoteStore, type Page, type PageStore } from "@sylo/loop/store";
import { type Log, logEvent } from "./log.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { type Looked, lookUpPicture, lookupSignal } from "./wikipedia-picture.ts";

/** How long a page whose lookup failed for the service's or the network's sake is left alone. */
export const PICTURE_RETRY_MS = 6 * 60 * 60_000;
/** A page looked up with no match is forgotten after this, whatever else: the table holds ids, but never grows past the pages there are. */
const FORGET_MS = 90 * 24 * 60 * 60_000;
/** A pass starts no page with less than this left of the alarm's slice. */
const ROOM_MS = 30_000;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS page_pictures_looked (
    page TEXT PRIMARY KEY,
    outcome TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  DROP TABLE IF EXISTS page_picture_lookups;
`;

/** The notes and pages a step just read, handed in by the articles pass when nothing changed since: the pass reads them again only without. */
export interface PicturesRead {
  readonly notes: readonly Note[];
  readonly pages: readonly Page[];
}

/** How a pass ended: why it stopped, as the articles' pass says it. */
export type PicturesEnded = "done" | "more" | "busy" | "locked" | "moved" | "off" | "unavailable";

export interface WikipediaPicturesHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "sql">;
  readonly notes: NoteStore;
  readonly pages: PageStore;
  readonly keeping: () => Promise<KeepingRead>;
  readonly marker: () => string;
  /** Runs `task` in the order frames are handled: every read of the stores and the keeping of a picture go through it, and no request does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** The fetch for one pass, held to Wikipedia's hosts on every hop; undefined where there is none or during a pause Wikipedia asked for. */
  readonly fetch: () => GuardedFetch | undefined;
  /** The pictures the pages hold now (nothing opened), and the keeping of a fetched one (the picture desk's). */
  readonly pictures: {
    readonly held: () => Promise<readonly PictureRef[]>;
    readonly keep: (page: string, clean: Uint8Array, credit: PictureCredit) => Promise<PictureAdd | { readonly outcome: "no_keys" | "no_page" }>;
  };
  /** The deadline of one lookup; `PICTURE_LOOKUP_MS` from now when not given. */
  readonly deadline?: () => AbortSignal;
  readonly busy: () => boolean;
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
}

interface Counts {
  elected: number;
  lookups: number;
  requests: number;
  found: number;
  missed: number;
  failed: number;
  present: number;
}

/** Which count a keeping adds to. */
const RESULT = { kept: "found", present: "present", full: "missed", invalid: "failed", no_page: "failed", no_keys: "failed" } as const;

export class WikipediaPictures {
  readonly #host: WikipediaPicturesHost;
  readonly #log: Log;

  constructor(host: WikipediaPicturesHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    host.storage.sql.exec(SCHEMA);
  }

  /** One pass: the pages elected, from `read` when given, looked up one by one. Logs its counts. Says why it ended. */
  async pass(endsAt: number, read?: PicturesRead): Promise<PicturesEnded> {
    const fetch = this.#host.fetch();
    if (fetch === undefined) {
      return "done";
    }
    const started = this.#host.now();
    const counts: Counts = { elected: 0, lookups: 0, requests: 0, found: 0, missed: 0, failed: 0, present: 0 };
    const ended = await this.#pass(fetch, endsAt, counts, read);
    if (counts.elected > 0 || ended !== "done") {
      this.#log("pages.wikipedia_pictures", { outcome: ended, ...counts, duration_ms: this.#host.now() - started });
    }
    return ended;
  }

  async #pass(fetch: GuardedFetch, endsAt: number, counts: Counts, read: PicturesRead | undefined): Promise<PicturesEnded> {
    const store = this.#host.marker();
    const due = await this.#read(store, read);
    if (typeof due === "string") {
      return due;
    }
    counts.elected = due.length;
    for (const [at, candidate] of due.entries()) {
      if (at >= PICTURES_A_PASS || this.#host.now() > endsAt - ROOM_MS) {
        return "more";
      }
      if (this.#host.busy()) {
        return "busy";
      }
      // a pause Wikipedia asked for during the pass: the pages left are not marked, and are looked up once it ends
      if (this.#host.fetch() === undefined) {
        return "done";
      }
      counts.lookups += 1;
      const ended = await this.#one(fetch, candidate, store, counts);
      if (ended !== "done") {
        return ended;
      }
    }
    return "done";
  }

  /**
   * The pages to look up, read in one step with the setting (the notes and pages from `read` when given): none with remembering off, none under
   * another store's marker.
   */
  async #read(store: string, read: PicturesRead | undefined): Promise<PictureCandidate[] | PicturesEnded> {
    try {
      return await this.#host.serialize(async () => {
        if (this.#host.marker() !== store) {
          return "moved" as const;
        }
        const keeping = await this.#host.keeping();
        if (keeping.state === "unavailable") {
          return "unavailable" as const;
        }
        if (keeping.state === "set" && !keeping.keeping.remember) {
          return "off" as const;
        }
        const notes = read?.notes ?? (await this.#host.notes.list({ limit: MAX_NOTES }));
        const pages = read?.pages ?? (await this.#host.pages.list({ limit: MAX_PAGES }));
        const held = new Set((await this.#host.pictures.held()).map((ref) => ref.key));
        await this.#forgetGone(pages);
        // a person with no room for another picture has nothing to look up for: no lookup is spent to find that out
        if (!hasRoomForPicture(held.size)) {
          return [];
        }
        return electPictures(pages, keeping.state === "set" ? keeping.keeping.leaveOut : [], held, this.#tried(), beingsOf(pages, notes));
      });
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return "locked";
      }
      throw error;
    }
  }

  /** One page's lookup, and the keeping of what it found. */
  async #one(fetch: GuardedFetch, candidate: PictureCandidate, store: string, counts: Counts): Promise<PicturesEnded> {
    let looked: Looked;
    try {
      looked = await lookUpPicture(fetch, candidate, (this.#host.deadline ?? lookupSignal)());
    } catch (error) {
      // a throw is no answer about the page: reported without its request, tried again later
      this.#host.failed(error);
      looked = { outcome: "again", reason: "unavailable", requests: 0 };
    }
    counts.requests += looked.requests;
    // a lookup that met a pause Wikipedia asked for says nothing of the page: it is left unmarked, as the pages the pass did not reach are
    if (looked.outcome === "again" && this.#host.fetch() === undefined) {
      counts.failed += 1;
      return "done";
    }
    if (looked.outcome !== "found") {
      this.#remember(candidate.page.id, looked.outcome);
      counts[looked.outcome === "none" ? "missed" : "failed"] += 1;
      return "done";
    }
    const { bytes, credit } = looked;
    try {
      // the person may have put a picture on the page and taken it away while the lookup went: the page is theirs then, and nothing is kept
      const kept = await this.#host.serialize(async () => {
        if (this.#host.marker() !== store) {
          return { outcome: "no_page" as const };
        }
        return this.#isKept(candidate.page.id) ? { outcome: "present" as const } : this.#host.pictures.keep(candidate.page.id, bytes, credit);
      });
      if (kept.outcome === "no_keys") {
        return "locked";
      }
      // one that holds a picture is the person's to keep; a store full of pictures is as good as no match (a month, not hours); a page that is
      // gone, or a picture the store refused, is looked at again
      this.#remember(candidate.page.id, WikipediaPictures.#after(kept.outcome));
      counts[RESULT[kept.outcome]] += 1;
      return "done";
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return "locked";
      }
      throw error;
    }
  }

  static #after(outcome: keyof typeof RESULT): "kept" | "none" | "again" {
    if (outcome === "kept" || outcome === "present") {
      return "kept";
    }
    return outcome === "full" ? "none" : "again";
  }

  /**
   * The person put a picture on a page, or took its picture away (the picture desk tells): the page is theirs now, and no picture is fetched for it,
   * though it never held one while a pass looked.
   */
  settle(page: string): void {
    this.#remember(page, "kept");
  }

  /**
   * What is kept of a page that is no longer there is forgotten, so the table never holds more than the pages there are. Not when the list is shorter
   * than the pages the store holds (it was cut short, or a page would not open): that page may be there still.
   */
  async #forgetGone(pages: readonly { readonly id: string }[]): Promise<void> {
    if (pages.length >= MAX_PAGES || pages.length !== (await this.#host.pages.count())) {
      return;
    }
    const there = new Set(pages.map((page) => page.id));
    const { sql } = this.#host.storage;
    for (const row of sql.exec("SELECT page FROM page_pictures_looked").toArray()) {
      if (!there.has(String(row.page))) {
        sql.exec("DELETE FROM page_pictures_looked WHERE page = ?", String(row.page));
      }
    }
  }

  #isKept(page: string): boolean {
    return this.#host.storage.sql.exec("SELECT 1 FROM page_pictures_looked WHERE page = ? AND outcome = 'kept'", page).toArray().length > 0;
  }

  /** The pages not to look up now: those with a picture fetched (or the person's), a miss not yet a month old, a failure not yet hours old. */
  #tried(): Set<string> {
    const now = this.#host.now();
    const { sql } = this.#host.storage;
    sql.exec("DELETE FROM page_pictures_looked WHERE outcome != 'kept' AND at <= ?", now - FORGET_MS);
    return new Set(
      sql
        .exec(
          "SELECT page FROM page_pictures_looked WHERE outcome = 'kept' OR (outcome = 'none' AND at > ?) OR (outcome = 'again' AND at > ?)",
          now - PICTURE_MISS_MS,
          now - PICTURE_RETRY_MS,
        )
        .toArray()
        .map((row) => String(row.page)),
    );
  }

  #remember(page: string, outcome: "kept" | "none" | "again"): void {
    this.#host.storage.sql.exec(
      "INSERT INTO page_pictures_looked (page, outcome, at) VALUES (?, ?, ?) ON CONFLICT (page) DO UPDATE SET outcome = excluded.outcome, at = excluded.at",
      page,
      outcome,
      this.#host.now(),
    );
  }
}
