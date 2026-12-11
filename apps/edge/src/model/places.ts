// The one place a search for places is made (commands spec, `sylo web places`; client protocol, rule 1102): lab's `places` capability only. The provider is swappable in this file
// alone; today it is Photon's point-of-interest search (OpenStreetMap data, whose licence allows keeping what it answers and drawing it on any map), which is free and takes no key.
//
// Who sees what: the provider receives the kind of place the model asked for, a point rounded to three places of a degree (about a hundred metres) and a box around it, from our
// edge and under no sign of the person: never the address text `--near` named, a user, session or device id, or a key. It is asked under the account's day (`SpendGuard.allows`
// before, `record` after, no money booked: the service is free) and this feature's own cap of `PLACES_DAILY_CAP` searches a day. Logs say counts, never a query, an address or a point.
// What it answers is held by code for the turn (`apps/edge/src/cli/places.ts`), and a coordinate is never in what the model reads (rule 1098).

import type { UiPin } from "@sylo/protocol/client/ui";
import type { LogEvent } from "../log.ts";
import type { DayCap } from "./day-cap.ts";
import { distanceKm, endpointOf, type GeocodeEnv } from "./geocode.ts";
import type { SpendGuard } from "./spend.ts";

/** Searches an account may make in a UTC day. */
export const PLACES_DAILY_CAP = 30;
/** Searches one turn or task may make. */
export const PLACES_PER_TURN = 3;
/** How long a search may take, and how far from the centre a place may be (half a box, in degrees of latitude: about 3.3 km). */
export const PLACES_TIMEOUT_MS = 6000;
export const PLACES_BOX_DEGREES = 0.03;
/** Places a search keeps: what a map draws. */
export const PLACES_MOST = 6;
/** Places asked of the provider before the nearest are kept: some of an answer are no address, or the same place twice. */
const FETCHED = 15;

/** A place the provider found. `at` is code's alone: it is never written into what the model reads. */
export interface FoundPlace {
  readonly name: string;
  readonly category?: string;
  readonly price?: string;
  readonly address: string;
  readonly hours?: string;
  readonly phone?: string;
  readonly site?: string;
  readonly at: UiPin;
}

export type PlacesFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface PlacesDeps {
  readonly env: GeocodeEnv;
  /** This feature's own day, kept in the object. */
  readonly day: DayCap;
  readonly send?: PlacesFetch;
  /** Counts only: no query, no address, no coordinate. */
  readonly log?: (event: Extract<LogEvent, "places.search">, fields: Readonly<Record<string, number>>) => void;
}

/** Why a search was not made or gave nothing: the day's spend, this feature's day, or the provider failing or running out of time. */
export class PlacesError extends Error {
  readonly reason: "account" | "day" | "failed";
  constructor(reason: PlacesError["reason"]) {
    super(`places: ${reason}`);
    this.name = "PlacesError";
    this.reason = reason;
  }
}

/** A point as the provider receives it: three places of a degree. */
export function roundedPoint(at: UiPin): UiPin {
  return [Math.round(at[0] * 1000) / 1000, Math.round(at[1] * 1000) / 1000];
}

// What a query's words mean in the provider's tags: a kind of place is filtered by its tag, so "ramen" is a restaurant and "pharmacies" a pharmacy whatever its name says.
const KINDS: readonly { readonly words: RegExp; readonly tags: string; readonly word: string }[] = Object.freeze([
  Object.freeze({ words: /\b(?:dog parks?)\b/u, tags: "leisure:dog_park", word: "dog park" }),
  Object.freeze({ words: /\b(?:coffee|coffee shops?|cafes?|cafés?|espresso)\b/u, tags: "amenity:cafe", word: "cafe" }),
  Object.freeze({ words: /\b(?:wine bars?|cocktail bars?|bars?|pubs?|taverns?)\b/u, tags: "amenity:bar amenity:pub", word: "bar" }),
  Object.freeze({ words: /\b(?:pharmac(?:y|ies)|chemists?|drugstores?)\b/u, tags: "amenity:pharmacy", word: "pharmacy" }),
  Object.freeze({ words: /\b(?:book ?shops?|book ?stores?)\b/u, tags: "shop:books", word: "books" }),
  Object.freeze({ words: /\b(?:brunch|breakfast)\b/u, tags: "amenity:restaurant amenity:cafe", word: "restaurant" }),
  Object.freeze({
    words: /\b(?:restaurants?|ramen|sushi|pizza|pizzerias?|tacos?|burgers?|noodles?|thai|dinner|lunch|food|diners?|bistros?)\b/u,
    tags: "amenity:restaurant",
    word: "restaurant",
  }),
  Object.freeze({ words: /\b(?:parks?|gardens?)\b/u, tags: "leisure:park leisure:garden", word: "park" }),
  Object.freeze({ words: /\b(?:gyms?|fitness)\b/u, tags: "leisure:fitness_centre", word: "gym" }),
  Object.freeze({ words: /\b(?:supermarkets?|groceries|grocery)\b/u, tags: "shop:supermarket", word: "supermarket" }),
  Object.freeze({ words: /\b(?:bakery|bakeries)\b/u, tags: "shop:bakery", word: "bakery" }),
  Object.freeze({ words: /\b(?:museums?)\b/u, tags: "tourism:museum", word: "museum" }),
  Object.freeze({ words: /\b(?:hotels?)\b/u, tags: "tourism:hotel", word: "hotel" }),
]);

/** Words of a query that say how many or how good, never what: dropped from what is matched against names. */
const FILLER: readonly string[] = Object.freeze([
  "the",
  "best",
  "good",
  "great",
  "top",
  "nice",
  "nearby",
  "near",
  "around",
  "open",
  "now",
  "spot",
  "spots",
  "place",
  "places",
  "joint",
  "joints",
  "shop",
  "shops",
  "me",
  "in",
  "at",
  "a",
  "an",
  "of",
  "for",
  "some",
  "find",
  "any",
]);

const singular = (word: string): string => {
  if (word.length > 4 && word.endsWith("ies")) {
    return `${word.slice(0, -3)}y`;
  }
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
};

/** The provider's tags for a query and the words it is matched against names with; with no kind it is the query's own words, and with a kind alone the kind's word. */
export function searchOf(query: string): { readonly words: string; readonly tags: readonly string[]; readonly kind?: string } {
  const lowered = query.normalize("NFKC").toLowerCase();
  const kind = KINDS.find((each) => each.words.test(lowered));
  const words = lowered
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .split(/\s+/u)
    .filter((word) => word !== "" && !FILLER.includes(word))
    .map(singular)
    .join(" ");
  return {
    words: words === "" ? (kind?.word ?? lowered.trim()) : words,
    tags: kind?.tags.split(" ") ?? [],
    ...(kind === undefined ? {} : { kind: kind.word }),
  };
}

interface PhotonPlace {
  readonly geometry?: { readonly coordinates?: unknown };
  readonly properties?: Readonly<Record<string, unknown>>;
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

const humane = (value: string): string => {
  const spaced = value.replaceAll("_", " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/** A provider's feature as a place: a name, a street (with its number when it has one), a position. None when any of them is missing. */
function placeOf(feature: PhotonPlace): FoundPlace | undefined {
  const properties = feature.properties ?? {};
  const name = text(properties.name);
  const street = text(properties.street);
  const at = feature.geometry?.coordinates;
  if (name === undefined || street === undefined || !Array.isArray(at) || at.length < 2) {
    return undefined;
  }
  const [lng, lat] = at as unknown[];
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return undefined;
  }
  const number = text(properties.housenumber);
  const line = number === undefined ? street : `${number} ${street}`;
  const locality = [text(properties.city) ?? text(properties.district), text(properties.state)].filter((part) => part !== undefined).join(", ");
  const category = text(properties.osm_value);
  return {
    name,
    ...(category === undefined || ["yes", "building"].includes(category) ? {} : { category: humane(category) }),
    address: locality === "" ? line : `${line}, ${locality}`,
    at: [Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5],
  };
}

export class PlacesSearch {
  readonly #deps: PlacesDeps;
  readonly #send: PlacesFetch;

  constructor(deps: PlacesDeps) {
    this.#deps = deps;
    this.#send = deps.send ?? ((url, init) => fetch(url, init));
  }

  /** The places of a kind nearest `around`, at most `limit` and never more than `PLACES_MOST`; each request asks the account's day and this feature's, and is told to the day after. Throws `PlacesError`. */
  async search(request: { readonly query: string; readonly around: UiPin; readonly limit: number }, guard: SpendGuard): Promise<readonly FoundPlace[]> {
    const point = roundedPoint(request.around);
    const wanted = searchOf(request.query);
    const found = await this.#ask(wanted.words, wanted.tags, point, guard);
    // A kind's words rarely sit in a place's name ("brunch"), so with too few the kind's own word asks for the nearest of that kind.
    const places = found.length < 2 && wanted.tags.length > 0 && wanted.kind !== undefined ? await this.#ask(wanted.kind, wanted.tags, point, guard) : found;
    const seen = new Set<string>();
    const kept = places
      .filter((place) => {
        const key = `${place.name.toLowerCase()}|${place.address.toLowerCase()}`;
        return !seen.has(key) && seen.add(key);
      })
      .sort((a, b) => distanceKm(a.at, request.around) - distanceKm(b.at, request.around))
      .slice(0, Math.min(request.limit, PLACES_MOST));
    this.#deps.log?.("places.search", { asked: wanted.tags.length > 0 ? 1 : 0, found: places.length, kept: kept.length });
    return kept;
  }

  async #ask(words: string, tags: readonly string[], point: UiPin, guard: SpendGuard): Promise<readonly FoundPlace[]> {
    if (!guard.allows()) {
      throw new PlacesError("account");
    }
    if (!this.#deps.day.take()) {
      throw new PlacesError("day");
    }
    const base = endpointOf(this.#deps.env);
    if (base === undefined) {
      throw new PlacesError("failed");
    }
    const url = new URL(base);
    url.searchParams.set("q", words);
    url.searchParams.set("limit", String(FETCHED));
    url.searchParams.set("lat", String(point[0]));
    url.searchParams.set("lon", String(point[1]));
    // The box is wider in degrees of longitude toward the poles, so it is about as far each way.
    const wide = PLACES_BOX_DEGREES / Math.max(0.2, Math.cos((point[0] * Math.PI) / 180));
    url.searchParams.set(
      "bbox",
      [point[1] - wide, point[0] - PLACES_BOX_DEGREES, point[1] + wide, point[0] + PLACES_BOX_DEGREES].map((value) => value.toFixed(4)).join(","),
    );
    for (const tag of tags) {
      url.searchParams.append("osm_tag", tag);
    }
    try {
      const response = await this.#send(url.toString(), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(PLACES_TIMEOUT_MS) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new PlacesError("failed");
      }
      const body = (await response.json()) as { readonly features?: unknown };
      const features = Array.isArray(body.features) ? (body.features as PhotonPlace[]) : [];
      return features.flatMap((feature) => {
        const place = placeOf(feature);
        return place === undefined ? [] : [place];
      });
    } catch (error) {
      throw error instanceof PlacesError ? error : new PlacesError("failed");
    } finally {
      guard.record(0, 1);
    }
  }
}
