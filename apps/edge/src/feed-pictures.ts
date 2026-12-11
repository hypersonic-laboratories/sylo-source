// The feed's pictures, the edge half: for a post that was checked and is about to be kept, fetch the pictures code chose for it, check and
// transcode them, and hand back the bytes to seal. The model has no part in this. It never saw an address a picture came from (the candidates
// were read from the page's markup into the run's `ReadLog`, apart from the text the model got), and a post names none.
//
// - Choice: `chooseImages` over the post's cited pages only, with the run's `SiteImageTracker`, so a page that was read and not cited gives
//   nothing and a logo that two pages of one site share is left out.
// - Fetch: the same guarded fetch as a page read (public addresses, no cookies, no `Referer`, the Sylo user agent), 5 MiB and 8 seconds each,
//   two at a time, at most `PICTURE_FETCHES_A_POST_MAX` a post and `PICTURE_FETCHES_A_RUN_MAX` a run. The guard follows redirects to any public
//   address, so every hop, the first address included, is held to the page's address rules (`checkImageUrl`) as well, at most three hops, and a picture
//   whose chain fails one is left out.
// - Check and transcode: `processImage`, with the engine of `./images.ts`. Each transcode is counted in the day's spend before it is asked for.
// - Best effort: nothing here throws. A failure costs that picture, and a post is kept without it.
// The log gets reason codes and counts, never an address, a host, an id or a byte.
import { FETCH_LIMITS, FetchError, type GuardedFetch, type GuardedFetchParts, guardedFetch } from "@sylo/cli/guarded-fetch";
import { type FeedBudget, PICTURE_FEE_USD, PICTURE_FETCHES_A_POST_MAX } from "@sylo/loop/feed-budget";
import {
  IMAGE_BYTES_MAX,
  type ImageEngine,
  type ImageRefusal,
  isFlat,
  lookAlike,
  pictureKey,
  processImage,
  thumbnailOf,
  webpSize,
} from "@sylo/loop/feed-image-check";
import { checkImageUrl, chooseImages, type PostPage, type SiteImageTracker } from "@sylo/loop/feed-media";
import type { Log } from "./log.ts";
import type { PictureJudge, PictureVerdict } from "./model/picture-judge.ts";

const ACCEPT = "image/avif,image/webp,image/jpeg,image/png,image/gif;q=0.8";
const FETCH_MS = 8000;
const AT_A_TIME = 2;
/** The most redirects a picture's address may pass through. */
export const PICTURE_HOPS_MAX = 3;

/** The guarded fetch a picture is read with: the page reads' own, with room for a picture (`IMAGE_BYTES_MAX`) instead of a page's 2 MiB. */
export function pictureFetch(parts: Omit<GuardedFetchParts, "limits">): GuardedFetch {
  return guardedFetch({ ...parts, limits: { ...FETCH_LIMITS, maxBytes: IMAGE_BYTES_MAX } });
}
/** The guard's refusals that, past the first address, mean the picture's redirects led somewhere it won't go. */
const REDIRECT_CODES = [
  "host_not_allowed",
  "address_not_allowed",
  "scheme_not_allowed",
  "credentials_in_url",
  "invalid_redirect",
  "too_many_redirects",
] as const;

export interface PictureHost {
  readonly fetch: GuardedFetch;
  /** None where the Images binding isn't wired: posts then have no pictures. */
  readonly images: ImageEngine | undefined;
  readonly log: Log;
  /** Whether the store can still be written: false once the keys went. */
  readonly ready: () => boolean;
  /** The most one call to the image engine may take; `ENGINE_CALL_MS` where not given. */
  readonly callMs?: number | undefined;
  /** Books a transform's fee against the person's account (their Sparks), as the Feed's own budget counts it. */
  readonly book?: ((usd: number) => void) | undefined;
  /** Whether a picture shows the post's story (./model/picture-judge.ts); without it a picture passes on the cheap checks alone. */
  readonly judge?: PictureJudge | undefined;
}

/** The most pictures one run asks the judge about; past it a picture passes on the cheap checks, as with no judge. */
export const JUDGED_A_RUN_MAX = 10;

function hostOf(address: string): string {
  try {
    return new URL(address).hostname;
  } catch {
    return "";
  }
}

/** A picture made for a post: its still WebP, which of the post's sources it came from, and its size in pixels. */
export interface MadePicture {
  readonly bytes: Uint8Array;
  /** An index into the post's `sources`. */
  readonly source: number;
  readonly width: number;
  readonly height: number;
}

// The same picture twice in a post (two outlets running one press shot) keeps one.
async function withoutRepeats(results: readonly (MadePicture | undefined)[]): Promise<MadePicture[]> {
  const kept: MadePicture[] = [];
  const seen = new Set<string>();
  for (const picture of results) {
    const key = picture === undefined ? undefined : await pictureKey(picture.bytes);
    if (picture !== undefined && key !== undefined && !seen.has(key)) {
      seen.add(key);
      kept.push(picture);
    }
  }
  return kept;
}

/** One run's pictures: the budget they count against, the picture fetches already made, and the engine. */
export class Pictures {
  readonly #host: PictureHost;
  readonly #budget: FeedBudget;
  readonly #tracker: SiteImageTracker;
  #judged = 0;

  constructor(host: PictureHost, budget: FeedBudget, tracker: SiteImageTracker) {
    this.#host = host;
    this.#budget = budget;
    this.#tracker = tracker;
  }

  /** Whether pictures can be made at all in this environment. */
  get available(): boolean {
    return this.#host.images !== undefined;
  }

  /** The pictures of one post, still WebPs in the order drawn, each with the source it came from and its size; none where nothing could be had; at most `max` (the module's own limit where not given). Never throws. */
  async forPost(
    pages: readonly PostPage[],
    signal: AbortSignal,
    max?: number,
    story?: { readonly title: string; readonly body: string },
  ): Promise<MadePicture[]> {
    const engine = this.#host.images;
    if (engine === undefined || pages.length === 0) {
      return [];
    }
    try {
      const made = await this.#make(engine, pages, signal, max);
      return story === undefined ? made : await this.#ofTheStory(made, story, signal);
    } catch {
      // A bug or a failure of the engine's costs the post its pictures and nothing else.
      this.#refuse("transcode");
      return [];
    }
  }

  // A picture the judge says does not show the story leaves the post, which then has its site's card. A judge that can't say, or a run past its
  // count or its money, keeps the picture: the cheap checks have passed it.
  async #ofTheStory(pictures: readonly MadePicture[], story: { readonly title: string; readonly body: string }, signal: AbortSignal): Promise<MadePicture[]> {
    const judge = this.#host.judge;
    if (judge === undefined || pictures.length === 0) {
      return [...pictures];
    }
    const kept: MadePicture[] = [];
    let off = 0;
    for (const picture of pictures) {
      if (signal.aborted || this.#judged >= JUDGED_A_RUN_MAX || this.#budget.capReached()) {
        kept.push(picture);
        continue;
      }
      this.#judged += 1;
      let shows: boolean | undefined;
      try {
        const asked: Promise<PictureVerdict> = judge({ bytes: picture.bytes, mimeType: "image/webp" }, story, signal);
        const verdict = await asked;
        this.#budget.charge(verdict.costUsd);
        shows = verdict.shows;
      } catch {
        shows = undefined;
      }
      if (shows === false) {
        off += 1;
        continue;
      }
      kept.push(picture);
    }
    if (off > 0) {
      this.#refuse("off_story", off);
    }
    return kept;
  }

  #refuse(reason: ImageRefusal, count = 1): void {
    this.#host.log("image.refused", { reason, count });
  }

  async #make(engine: ImageEngine, pages: readonly PostPage[], signal: AbortSignal, max?: number): Promise<MadePicture[]> {
    await this.#countDefaults(pages);
    const chosen = await chooseImages(pages, this.#tracker, max);
    const results: (MadePicture | undefined)[] = chosen.map(() => undefined);
    let next = 0;
    let attempts = 0;
    const work = async (): Promise<void> => {
      for (;;) {
        const index = next++;
        const picture = chosen[index];
        const page = picture === undefined ? undefined : pages[picture.source];
        if (picture === undefined || page === undefined || signal.aborted || !this.#host.ready()) {
          return;
        }
        if (attempts >= PICTURE_FETCHES_A_POST_MAX || !this.#budget.canFetch() || !this.#budget.canPicture()) {
          this.#refuse("budget");
          return;
        }
        attempts += 1;
        this.#budget.fetched();
        results[index] = this.#sized(await this.#one(engine, picture.url, page.url, signal), picture.source);
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_A_TIME, chosen.length) }, work));
    const kept = await this.#withoutLookalikes(engine, await withoutRepeats(results), signal);
    this.#host.log("image.kept", { count: kept.length, chosen: chosen.length });
    return kept;
  }

  // Two pictures of a post that are one photo (the lead picture again as an in-article one, or two outlets' copies of one shot) keep the first, and a flat
  // one (a site's logo on a plain ground, a chart) is not the story's and leaves the post, which then has the card with its site's name. They are judged by a
  // 16 pixel square of each, which the engine makes for a fee; where it can't, or the day's money is near spent, every picture stays.
  async #withoutLookalikes(engine: ImageEngine, pictures: readonly MadePicture[], signal: AbortSignal): Promise<MadePicture[]> {
    if (pictures.length === 0 || engine.thumbnail === undefined) {
      return [...pictures];
    }
    const kept: { picture: MadePicture; grey: number[] | undefined }[] = [];
    let repeats = 0;
    let flat = 0;
    for (const picture of pictures) {
      let grey: number[] | undefined;
      if (!signal.aborted && this.#budget.canThumbnail()) {
        this.#budget.thumbnail();
        this.#host.book?.(PICTURE_FEE_USD);
        grey = await thumbnailOf(engine, picture.bytes, { signal, callMs: this.#host.callMs });
      }
      if (grey !== undefined && isFlat(grey)) {
        flat += 1;
        continue;
      }
      if (grey !== undefined && kept.some((held) => held.grey !== undefined && lookAlike(held.grey, grey))) {
        repeats += 1;
        continue;
      }
      kept.push({ picture, grey });
    }
    if (repeats > 0) {
      this.#refuse("duplicate", repeats);
    }
    if (flat > 0) {
      this.#refuse("flat", flat);
    }
    return kept.map((held) => held.picture);
  }

  // A made picture with the size its own bytes say; bytes that say none are refused as a failed transcode.
  #sized(bytes: Uint8Array | undefined, source: number): MadePicture | undefined {
    if (bytes === undefined) {
      return undefined;
    }
    const size = webpSize(bytes);
    if (size === undefined) {
      this.#refuse("transcode");
      return undefined;
    }
    // The reference schema holds a side to 1..10000; a header that says more is clamped rather than costing the post its put.
    return { bytes, source, width: Math.min(Math.max(size.width, 1), 10000), height: Math.min(Math.max(size.height, 1), 10000) };
  }

  // The candidates left out as a site's default, counted for the log.
  async #countDefaults(pages: readonly PostPage[]): Promise<void> {
    let defaults = 0;
    for (const page of pages) {
      for (const candidate of page.candidates) {
        defaults += (await this.#tracker.isDefault(page.url, candidate)) ? 1 : 0;
      }
    }
    if (defaults > 0) {
      this.#refuse("default", defaults);
    }
  }

  async #one(engine: ImageEngine, address: string, pageUrl: string, signal: AbortSignal): Promise<Uint8Array | undefined> {
    // The candidate passed the address rules against its page; its redirects may leave only for the same site or the candidate's own host.
    const trusted = [hostOf(address)];
    const vet = (hop: string, count: number): boolean => count <= PICTURE_HOPS_MAX && checkImageUrl(hop, pageUrl, trusted) !== undefined;
    let fetched: Awaited<ReturnType<GuardedFetch>>;
    try {
      fetched = await this.#host.fetch(address, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_MS)]),
        accept: ACCEPT,
        maxBytes: IMAGE_BYTES_MAX,
        vet,
      });
    } catch (error) {
      this.#refuse(error instanceof FetchError && error.hop > 0 && (REDIRECT_CODES as readonly string[]).includes(error.code) ? "redirect" : "fetch");
      return undefined;
    }
    const done = await processImage({ status: fetched.status, contentType: fetched.contentType, body: fetched.body, truncated: fetched.truncated }, engine, {
      signal,
      callMs: this.#host.callMs,
      charge: () => {
        if (!this.#budget.canPicture()) {
          return false;
        }
        this.#budget.picture();
        this.#host.book?.(PICTURE_FEE_USD);
        return true;
      },
    });
    if (!done.ok) {
      this.#refuse(done.reason);
      return undefined;
    }
    return done.bytes;
  }
}
