// The lookup of a public page's picture on Wikipedia (`@sylo/loop/page-wikipedia`): the summary of the page named by the title, the thumbnail it names
// with the article's categories (a person's page is none), and the licence of the file, four plain GETs through the guarded fetch with the allowed hosts held on every hop, each with its own byte cap and all
// three inside one deadline. The picture is then made again by the picture cleaner, as a picked one is. Nothing here keeps or logs a title, an
// address or a byte of a page: the answer is a code, and the host's log holds counts and durations.
import { FetchError, type FetchResult, type GuardedFetch } from "@sylo/cli/guarded-fetch";
import {
  categoriesUrl,
  citedMatch,
  confidentMatch,
  creditOf,
  INFO_MAX_BYTES,
  infoUrl,
  isAllowedAddress,
  PICTURE_LOOKUP_MS,
  type PictureCandidate,
  personByCategories,
  SUMMARY_MAX_BYTES,
  summaryUrl,
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_WIDTHS,
  thumbnailUrl,
  type WikipediaMatch,
} from "@sylo/loop/page-wikipedia";
import { cleanPicture } from "@sylo/loop/picture-clean";
import type { PictureCredit } from "@sylo/loop/picture-store";

/**
 * How a lookup ended. `found`: a picture, cleaned, with its credit. `none`: nothing confident or usable, left alone for a month. `again`: a failure
 * that says nothing about the page (the service or the network), left alone for a few hours.
 */
export type Looked =
  | { readonly outcome: "found"; readonly bytes: Uint8Array; readonly credit: PictureCredit; readonly requests: number }
  | { readonly outcome: "none" | "again"; readonly reason: LookedReason; readonly requests: number };

export type LookedReason =
  | "no_page"
  | "no_match"
  | "a_person"
  | "no_thumbnail"
  | "no_credit"
  | "too_big"
  | "not_clean"
  | "bad_answer"
  | "refused"
  | "unavailable";

const JSON_ACCEPT = "application/json";
const JPEG_ACCEPT = "image/jpeg";

/** The guarded fetch held to the two hosts on every hop, with the fetch's own redirect and timeout limits. */
function vetted(fetch: GuardedFetch): GuardedFetch {
  return (url, options) => fetch(url, { ...options, vet: (address) => isAllowedAddress(address) });
}

function json(result: FetchResult): unknown {
  try {
    // biome-ignore lint/style/useNamingConvention: the decoder's own option names
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(result.body));
  } catch {
    return undefined;
  }
}

/** One lookup's requests, counted, each held to its type, its byte cap and the lookup's deadline. */
class Requests {
  count = 0;
  readonly #fetch: GuardedFetch;
  readonly #signal: AbortSignal;

  constructor(fetch: GuardedFetch, signal: AbortSignal) {
    this.#fetch = vetted(fetch);
    this.#signal = signal;
  }

  /** The answer, or why there is none: a page that is not there, an answer too big or of another type, a refusal of the guard, a failure of the service or the network. */
  async get(url: string, accept: string, maxBytes: number): Promise<FetchResult | LookedReason> {
    this.count += 1;
    let result: FetchResult;
    try {
      result = await this.#fetch(url, { signal: this.#signal, accept, maxBytes });
    } catch (error) {
      return error instanceof FetchError && error.code !== "timeout" && error.code !== "network" ? "refused" : "unavailable";
    }
    if (result.status === 404) {
      return "no_page";
    }
    if (result.status !== 200) {
      return "unavailable";
    }
    if (result.truncated) {
      return "too_big";
    }
    return (result.contentType ?? "").toLowerCase().startsWith(accept) ? result : "bad_answer";
  }
}

/** The thumbnail the summary names, made again by the cleaner: at 250 points wide, else 120 when that is too many bytes or a size not served. */
async function pictureOf(requests: Requests, source: string): Promise<Uint8Array | LookedReason> {
  for (const width of THUMBNAIL_WIDTHS) {
    const thumbnail = thumbnailUrl(source, width);
    if (thumbnail === undefined) {
      return "no_thumbnail";
    }
    const image = await requests.get(thumbnail.url, JPEG_ACCEPT, THUMBNAIL_MAX_BYTES);
    if (typeof image !== "string") {
      const clean = cleanPicture(image.body);
      if (clean !== undefined) {
        return clean;
      }
    } else if (image !== "no_page" && image !== "too_big") {
      return image;
    }
  }
  return "not_clean";
}

/** Looks up a picture for `page`: its summary, then the thumbnail it names with the article's categories, then the file's licence. At most five requests (a thumbnail is asked at a second width only when the first is too big). */
export function lookUpPicture(fetch: GuardedFetch, page: Pick<PictureCandidate, "title" | "kind">, signal: AbortSignal): Promise<Looked> {
  return lookUp(fetch, page.title, (summary) => confidentMatch(summary, page), signal);
}

/**
 * Looks up the picture of an article a document cites as a source (`citedMatch`): the same requests and checks as for a page, with the article's
 * title as the document named it in place of a kind to agree with.
 */
export function lookUpCitedPicture(fetch: GuardedFetch, title: string, signal: AbortSignal): Promise<Looked> {
  return lookUp(fetch, title, (summary) => citedMatch(summary, title), signal);
}

async function lookUp(fetch: GuardedFetch, title: string, matchOf: (summary: unknown) => WikipediaMatch | undefined, signal: AbortSignal): Promise<Looked> {
  const requests = new Requests(fetch, signal);
  const ended = (reason: LookedReason): Looked => ({ outcome: reason === "unavailable" ? "again" : "none", reason, requests: requests.count });

  const asked = summaryUrl(title);
  const summary = asked === undefined ? "no_match" : await requests.get(asked, JSON_ACCEPT, SUMMARY_MAX_BYTES);
  if (typeof summary === "string") {
    return ended(summary);
  }
  const match = matchOf(json(summary));
  if (match === undefined) {
    return ended("no_match");
  }
  // the picture and the article's categories are asked together: a page in a person's categories is no picture, whatever its short description says
  const about = categoriesUrl(match.title);
  const [clean, categories] = await Promise.all([
    pictureOf(requests, match.thumbnail),
    about === undefined ? ("no_match" as const) : requests.get(about, JSON_ACCEPT, INFO_MAX_BYTES),
  ]);
  if (typeof categories === "string") {
    return ended(categories === "no_page" ? "no_match" : categories);
  }
  if (personByCategories(json(categories), match.title) !== "not") {
    return ended("a_person");
  }
  if (typeof clean === "string") {
    return ended(clean);
  }
  const licence = infoUrl(match.file);
  const info = licence === undefined ? "no_credit" : await requests.get(licence, JSON_ACCEPT, INFO_MAX_BYTES);
  if (typeof info === "string") {
    return ended(info === "no_page" ? "no_credit" : info);
  }
  const credit = creditOf(json(info), match);
  return credit === undefined ? ended("no_credit") : { outcome: "found", bytes: clean, credit, requests: requests.count };
}

/** The deadline of one lookup. */
export function lookupSignal(): AbortSignal {
  return AbortSignal.timeout(PICTURE_LOOKUP_MS);
}
