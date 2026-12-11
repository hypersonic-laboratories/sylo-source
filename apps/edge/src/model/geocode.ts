// The one place an address becomes a pin (client protocol, rules 1098 to 1100): lab's map blocks only. The loop commits a message whose `Map` lists spots by street address;
// this layer asks Photon (OpenStreetMap data, whose licence allows keeping what it answers) where each one is, and the edge writes the answers into the block as `at`.
// The device never geocodes and never sends an address anywhere, and a coordinate a model wrote is dropped before this runs (`committedText`).
//
// Who sees what: Photon sees the address, from our edge and under no sign of the person (no key, no user or session id, no device address); the edge and the model's
// provider had already seen the address. It is asked once for each address the person's own object has not placed in the last 30 days, under the account's day
// (`SpendGuard.allows` before, `record` after, no money booked: the service is free) and this feature's own cap of `GEOCODE_DAILY_CAP` lookups a day. The cache lives
// in the person's own object and is never shared across accounts; it is memory only, since nothing plaintext about a person reaches persistent storage, so it lasts
// while the object is awake. Logs say counts, never an address or a coordinate (rule 276).
//
// A street line alone ("700 Columbus Ave") matches the best-known street of that name anywhere (Columbus, Ohio), so each lookup is held to where the block is: an address
// with no locality is asked with the block's own (its anchor's, else its first spot's that has one, else the person's own place as they set it or their notes state it), and
// where a pin of this block is already known (the anchor's, else a spot's) every lookup is biased toward it and takes the match nearest it.

import type { UiPin } from "@sylo/protocol/client/ui";
import type { LogEvent } from "../log.ts";
import type { DayCap } from "./day-cap.ts";
import type { SpendGuard } from "./spend.ts";

/** Where Photon answers when a deployment names no address of its own (`GeocodeEnv.GEOCODER_URL`, for a Photon of ours). The provider is swappable in this file alone. */
export const PHOTON_URL = "https://photon.komoot.io/api/";

export interface GeocodeEnv {
  /** The address of a Photon's search endpoint, `https` only; the public instance when absent. */
  readonly GEOCODER_URL?: string;
}

/** Lookups an account may make in a UTC day, past which spots have no pins. */
export const GEOCODE_DAILY_CAP = 60;
/** The most addresses one block asks for: its six spots and its anchor. */
export const GEOCODE_MOST = 7;
/**
 * The whole of one block's lookups, in parallel: what is not placed by then has no pin, and the message is committed without waiting longer. The public Photon takes 2 to
 * 4 s to answer an address, so a shorter budget places none; the words have already gone out, so only the committed message's pins wait for it.
 */
export const GEOCODE_TIMEOUT_MS = 6000;
/** How long a lookup the service turned away as busy (429, or a 5xx such as the 503 it gives a burst) waits before its one more try, within the same budget. */
export const GEOCODE_RETRY_MS = 300;
/** How long a placed address is remembered, and how many are. */
export const GEOCODE_CACHE_MS = 30 * 86_400_000;
export const GEOCODE_CACHE_MOST = 500;
/** A match farther than this from the anchor (or from the other spots' middle) is a different place with the same name. */
export const GEOCODE_FAR_KM = 50;

/** What of a message's `Map` is asked for: the anchor's address and each spot's, in order. */
export interface PlacesAsked {
  readonly anchor?: string;
  readonly spots: readonly string[];
  /** The spots' names, in the same order: a spot whose address names no house number (a neighbourhood, a city) is asked for by its name and that address instead. */
  readonly names?: readonly string[];
  /** The person's own place (`forecastPlace` with no zone), asked for only when no address of the block names a locality. */
  readonly near?: () => Promise<string | undefined>;
  /** Where the block is, when code already knows (the search it was drawn from centred on it): the spots are held to it with no lookup of its own. */
  readonly around?: UiPin | undefined;
}

/** Where each was found, in the same order; undefined where it was not placed. */
export interface PlacesFound {
  readonly anchor?: UiPin;
  readonly spots: readonly (UiPin | undefined)[];
}

export type GeocodeFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface GeocodeDeps {
  readonly env: GeocodeEnv;
  /** This feature's own day, kept in the object. */
  readonly day: DayCap;
  readonly send?: GeocodeFetch;
  readonly now?: () => number;
  /** Counts only: no address, no coordinate. */
  readonly log?: (event: Extract<LogEvent, "geocode.place">, fields: Readonly<Record<string, number>>) => void;
}

/** An address as the cache and the request read it: no case, no extra spaces. */
export function normalizedAddress(address: string): string {
  return address.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

/** What an address says after its street line ("San Francisco, CA" of "1609 Powell St, San Francisco, CA"); none for an address that is a street line or a name alone. */
export function localityOf(address: string): string | undefined {
  const comma = address.indexOf(",");
  const rest = comma < 0 ? "" : address.slice(comma + 1).trim();
  return /\p{L}/u.test(rest) ? rest : undefined;
}

/** The address as it is asked for: with the block's locality after it when it names none of its own. */
export function addressIn(address: string, locality: string | undefined): string {
  return locality === undefined || localityOf(address) !== undefined || address.trim() === "" ? address : `${address.trim()}, ${locality}`;
}

/** The great-circle distance between two pins, in kilometres. */
export function distanceKm(a: UiPin, b: UiPin): number {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** Photon's `osm_key` values that name a place someone goes to, beside the two types that name an address. */
const PLACE_KEYS: readonly string[] = Object.freeze([
  "amenity",
  "shop",
  "tourism",
  "leisure",
  "office",
  "craft",
  "historic",
  "building",
  "man_made",
  "public_transport",
]);
const ADDRESS_TYPES: readonly string[] = Object.freeze(["house", "street"]);
/** Photon's types of an area: a best match of one means the words named a neighbourhood or a town, and a stop or a shop further down the answer is not the place. */
const AREA_TYPES: readonly string[] = Object.freeze(["locality", "district", "city", "county", "state", "country"]);

interface PhotonFeature {
  readonly geometry?: { readonly coordinates?: unknown };
  readonly properties?: { readonly type?: unknown; readonly osm_key?: unknown; readonly name?: unknown };
}

/** Words a venue shares with every venue of its kind: they never make two names the same place. */
const KIND_WORDS: readonly string[] = Object.freeze([
  "the",
  "and",
  "restaurant",
  "cafe",
  "coffee",
  "bar",
  "bbq",
  "korean",
  "japanese",
  "ramen",
  "hotel",
  "pub",
  "kitchen",
  "house",
  "shop",
  "roasters",
  "bakery",
]);

const venueWords = (text: string): string[] =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "" && !KIND_WORDS.includes(word));

/**
 * Whether the name an answer gives is the venue asked for: the words of one without its kind's words are all among the other's, and make at least three letters. A reply's "Moxy NYC Lower
 * East Side" and the map's "Moxy Lower East Side" are the same hotel; a city's word added or left out does not make a different place.
 */
export function sameVenue(given: unknown, asked: string): boolean {
  const a = typeof given === "string" ? venueWords(given) : [];
  const b = venueWords(asked);
  const inside = (small: readonly string[], big: readonly string[]): boolean => small.join("").length >= 3 && small.every((word) => big.includes(word));
  return inside(a, b) || inside(b, a);
}

/** Where a feature is, when it is an address or a place (never a district, a city or a country, unless `areas`) and its coordinates are a position. */
function pinOfFeature(feature: PhotonFeature | undefined, areas = false): UiPin | undefined {
  const type = feature?.properties?.type;
  const key = feature?.properties?.osm_key;
  const placeLevel =
    (typeof type === "string" && ADDRESS_TYPES.includes(type)) ||
    (typeof key === "string" && PLACE_KEYS.includes(key) && type !== "city" && type !== "state") ||
    (areas && typeof type === "string" && AREA_TYPES.includes(type) && type !== "country");
  const at = feature?.geometry?.coordinates;
  if (!placeLevel || !Array.isArray(at) || at.length < 2) {
    return undefined;
  }
  const [lng, lat] = at as unknown[];
  if (typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
    // Five places of a degree are about a metre: more says nothing the data knows.
    return [Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5];
  }
  return undefined;
}

/**
 * The pin of the first feature that is an address or a place, or with `near` the one of those nearest it; undefined when none is, or when the best match is an area
 * (a stop or a shop listed below a neighbourhood is not the place the words named). With `areas` (where a search is centred) a neighbourhood or a town is a match too.
 */
export function pinOfAnswer(answer: unknown, near?: UiPin, areas = false, name?: string): UiPin | undefined {
  const listed =
    typeof answer === "object" && answer !== null && Array.isArray((answer as { features?: unknown }).features)
      ? ((answer as { features: unknown[] }).features as PhotonFeature[])
      : [];
  // A place asked for by name is pinned only where the answer's own name is that place's: a venue the data lacks is no pin, never the street or the town the words also name.
  const features = name === undefined ? listed : listed.filter((feature) => sameVenue(feature.properties?.name, name));
  if (!areas && AREA_TYPES.includes(String(features[0]?.properties?.type))) {
    return undefined;
  }
  const pins = features
    .slice(0, 3)
    .map((feature) => pinOfFeature(feature, areas))
    .filter((pin) => pin !== undefined);
  if (near === undefined) {
    return pins[0];
  }
  return pins.reduce<UiPin | undefined>((best, pin) => (best === undefined || distanceKm(pin, near) < distanceKm(best, near) ? pin : best), undefined);
}

/**
 * The pins that are within `GEOCODE_FAR_KM` of the anchor, or, with no anchor, of `around` (a pin of this block known before its lookups) or else of the middle of the
 * others: a name that matched a place in another city is no pin.
 */
export function nearEnough(found: PlacesFound, around?: UiPin): PlacesFound {
  const spots = found.spots;
  const pins = spots.filter((pin): pin is UiPin => pin !== undefined);
  const within = (pin: UiPin, centre: UiPin | undefined): boolean => centre === undefined || distanceKm(pin, centre) <= GEOCODE_FAR_KM;
  const middleOf = (others: readonly UiPin[]): UiPin | undefined =>
    others.length >= 2 ? [median(others.map((pin) => pin[0])), median(others.map((pin) => pin[1]))] : undefined;
  // An anchor stands unless three or more spots agree on another city: with fewer, there is no middle to tell a wrong match from a right one.
  const anchor = found.anchor !== undefined && (pins.length < 3 || within(found.anchor, middleOf(pins))) ? found.anchor : undefined;
  return {
    ...(anchor === undefined ? {} : { anchor }),
    spots: spots.map((pin) => {
      if (pin === undefined) {
        return undefined;
      }
      return within(pin, anchor ?? around ?? middleOf(pins.filter((other) => other !== pin))) ? pin : undefined;
    }),
  };
}

/** The addresses of a block placed by Photon, with this person's own object's cache and caps; each call is booked on the guard it is given, the turn's or the task's own. */
export class Geocoder {
  readonly #deps: GeocodeDeps;
  readonly #send: GeocodeFetch;
  readonly #now: () => number;
  /** The normalized address to where it was found and until when. A person's own object holds its own: never shared across accounts. */
  readonly #cache = new Map<string, { readonly at: UiPin; readonly until: number }>();

  constructor(deps: GeocodeDeps) {
    this.#deps = deps;
    this.#send = deps.send ?? ((url, init) => fetch(url, init));
    this.#now = deps.now ?? Date.now;
  }

  /** Where each address is, as far as it is known within the time: never throws, and an address not placed has no pin. */
  async place(asked: PlacesAsked, guard: SpendGuard): Promise<PlacesFound> {
    const all = [...(asked.anchor === undefined ? [] : [asked.anchor]), ...asked.spots].slice(0, GEOCODE_MOST);
    // A street address says its locality best: an area-level address ("San Francisco, CA") names only a region after its comma.
    const own = [...all.filter((address) => /\d/u.test(address)), ...all].map(localityOf).find((named) => named !== undefined);
    const lacking = all.some((address) => localityOf(address) === undefined);
    const locality = own ?? (lacking && asked.near !== undefined ? await asked.near().catch(() => undefined) : undefined);
    // The cache is keyed by what was asked, so a street line placed in one city is not taken for the same line in another.
    const keyOf = (address: string): string => normalizedAddress(addressIn(address, locality));
    // A spot whose address names no house number is asked for by its name and what its address says: a neighbourhood or a city alone is no pin.
    const spotQuery = (address: string, index: number): string => {
      const name = asked.names?.[index]?.trim() ?? "";
      return name === "" || /\d/u.test(address) ? address : `${name}, ${addressIn(address, locality)}`;
    };
    const queries = asked.spots.map(spotQuery);
    const keys = new Set(
      [...(asked.anchor === undefined ? [] : [asked.anchor]), ...queries.slice(0, GEOCODE_MOST - (asked.anchor === undefined ? 0 : 1))]
        .map(keyOf)
        .filter((key) => key !== ""),
    );
    const deadline = AbortSignal.timeout(GEOCODE_TIMEOUT_MS);
    const pins = new Map<string, UiPin>();
    const missing = [...keys].filter((key) => {
      const hit = this.#hit(key);
      if (hit !== undefined) {
        pins.set(key, hit);
      }
      return hit === undefined;
    });
    // The anchor is asked first and alone, so that the spots are asked with the area it names: asked together there is nothing to hold a name-only spot to.
    const anchorKey = asked.anchor === undefined ? undefined : keyOf(asked.anchor);
    let called = 0;
    const anchorAt = anchorKey === undefined ? -1 : missing.indexOf(anchorKey);
    if (anchorKey !== undefined && anchorAt >= 0) {
      missing.splice(anchorAt, 1);
      called += await this.#placeInto(pins, [anchorKey], guard, undefined, deadline, true);
    }
    const venues = venuesOf(asked, (index) => keyOf(queries[index] ?? ""));
    // The block's area: its anchor's pin, else a pin of a spot already known, else the locality its addresses share (or the person's own place), asked once and remembered.
    let reference =
      asked.around ??
      [asked.anchor, ...queries].flatMap((address) => (address === undefined ? [] : [pins.get(keyOf(address))])).find((pin) => pin !== undefined);
    let area = 0;
    if (reference === undefined && locality !== undefined && missing.some((key) => venues.has(key) || own === undefined)) {
      const found = await this.#areaOf(locality, guard, deadline);
      called += found.called;
      reference = found.at;
      area = Number(reference !== undefined);
    }
    called += await this.#placeInto(pins, missing, guard, reference, deadline, false, venues);
    const pinOf = (address: string): UiPin | undefined => pins.get(keyOf(address));
    const anchor = asked.anchor === undefined ? undefined : pinOf(asked.anchor);
    const placed = { ...(anchor === undefined ? {} : { anchor }), spots: queries.map(pinOf) };
    const found = nearEnough(placed, reference);
    this.#deps.log?.("geocode.place", {
      asked: keys.size,
      cached: keys.size - missing.length,
      called,
      located: localitySource(own, locality),
      biased: Number(reference !== undefined),
      area,
      placed: pinsIn(found),
      dropped: pinsIn(placed) - pinsIn(found),
    });
    return found;
  }

  /** Asks for `keys` and writes what is found into `pins` and the cache; the number of requests made. */
  async #placeInto(
    pins: Map<string, UiPin>,
    keys: readonly string[],
    guard: SpendGuard,
    near: UiPin | undefined,
    deadline: AbortSignal,
    areas: boolean,
    venues?: ReadonlyMap<string, string>,
  ): Promise<number> {
    const looked = await this.#lookUp(keys, guard, near, deadline, areas, venues);
    for (const [key, pin] of looked) {
      pins.set(key, pin);
      this.#remember(key, pin);
    }
    return looked.called;
  }

  /** Where a block's locality is, asked once and remembered, within the block's budget. */
  async #areaOf(locality: string, guard: SpendGuard, deadline: AbortSignal): Promise<{ readonly at?: UiPin; readonly called: number }> {
    const text = normalizedAddress(locality);
    const kept = this.#hit(`near:${text}`);
    if (kept !== undefined) {
      return { at: kept, called: 0 };
    }
    const found = await this.#lookUp([text], guard, undefined, deadline, true);
    const at = found.get(text);
    if (at !== undefined) {
      this.#remember(`near:${text}`, at);
    }
    return { ...(at === undefined ? {} : { at }), called: found.called };
  }

  /**
   * Where `text` is, as the centre of a search: a street address, a place or a town, asked once and remembered like an address. Undefined when it is not placed (or the day or the account's
   * day has no room), and the caller says so to the model while it can still act on it.
   */
  async locate(text: string, guard: SpendGuard): Promise<UiPin | undefined> {
    const query = normalizedAddress(text);
    const key = `near:${query}`;
    const hit = this.#hit(key);
    if (hit !== undefined || query === "") {
      return hit;
    }
    const looked = await this.#lookUp([query], guard, undefined, AbortSignal.timeout(GEOCODE_TIMEOUT_MS), true);
    const pin = looked.get(query);
    this.#deps.log?.("geocode.place", { asked: 1, cached: 0, called: looked.called, located: 0, biased: 0, placed: pin === undefined ? 0 : 1 });
    if (pin !== undefined) {
      this.#remember(key, pin);
    }
    return pin;
  }

  #hit(key: string): UiPin | undefined {
    const kept = this.#cache.get(key);
    if (kept === undefined || kept.until <= this.#now()) {
      this.#cache.delete(key);
      return undefined;
    }
    return kept.at;
  }

  #remember(key: string, at: UiPin): void {
    this.#cache.delete(key);
    this.#cache.set(key, { at, until: this.#now() + GEOCODE_CACHE_MS });
    for (const oldest of this.#cache.keys()) {
      if (this.#cache.size <= GEOCODE_CACHE_MOST) {
        break;
      }
      this.#cache.delete(oldest);
    }
  }

  /** Where the service places one address, or none: a busy answer is tried once more while the budget, the account's day and the feature's cap last. Throws when the request fails or runs out of time. */
  async #ask(url: string, deadline: AbortSignal, guard: SpendGuard, near: UiPin | undefined, areas: boolean, venue?: string): Promise<UiPin | undefined> {
    let response = await askOnce(this.#send, url, deadline, guard);
    // The retry is a request of its own: it asks the account's day and takes from the feature's cap like the first.
    if (busy(response.status) && guard.allows() && this.#deps.day.take()) {
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, GEOCODE_RETRY_MS));
      deadline.throwIfAborted();
      response = await askOnce(this.#send, url, deadline, guard);
    }
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    return pinOfAnswer(await response.json(), near, areas, venue);
  }

  /** One request for each address the day has room for, together, within `GEOCODE_TIMEOUT_MS`; biased toward `near` when the block has a pin already. */
  async #lookUp(
    keys: readonly string[],
    guard: SpendGuard,
    near: UiPin | undefined,
    deadline: AbortSignal,
    areas = false,
    venues?: ReadonlyMap<string, string>,
  ): Promise<Map<string, UiPin> & { called: number }> {
    const found = Object.assign(new Map<string, UiPin>(), { called: 0 });
    if (keys.length === 0 || !guard.allows()) {
      return found;
    }
    const url = endpointOf(this.#deps.env);
    if (url === undefined) {
      return found;
    }
    // The feature's own day holds in every mode, lab's included: a free service is still one we keep to a fair use of.
    const taken = keys.filter(() => this.#deps.day.take());
    found.called = taken.length;
    await Promise.all(
      taken.map(async (key) => {
        try {
          const query = new URL(url);
          query.searchParams.set("q", key);
          query.searchParams.set("limit", "3");
          // English names, so a venue is matched by the name the reply gave it, not the one the local map holds.
          query.searchParams.set("lang", "en");
          if (near !== undefined) {
            query.searchParams.set("lat", String(near[0]));
            query.searchParams.set("lon", String(near[1]));
            // A box of about 50 km round the area, so a same-named place in another city is not an answer at all.
            const dLat = GEOCODE_FAR_KM / 111;
            const dLng = dLat / Math.max(0.2, Math.cos((near[0] * Math.PI) / 180));
            query.searchParams.set("bbox", [near[1] - dLng, near[0] - dLat, near[1] + dLng, near[0] + dLat].map((n) => n.toFixed(4)).join(","));
          }
          const pin = await this.#ask(query.toString(), deadline, guard, near, areas, venues?.get(key));
          if (pin !== undefined) {
            found.set(key, pin);
          }
        } catch {
          // a lookup that failed or ran out of time leaves its address with no pin: the message is never held for it
        }
      }),
    );
    return found;
  }
}

const pinsIn = (each: PlacesFound): number => [each.anchor, ...each.spots].filter((pin) => pin !== undefined).length;

/** The names of the spots asked for by name (an address with no house number), by the key their lookup has. */
function venuesOf(asked: PlacesAsked, keyAt: (index: number) => string): Map<string, string> {
  const venues = new Map<string, string>();
  asked.spots.forEach((address, index) => {
    const name = asked.names?.[index]?.trim() ?? "";
    if (name !== "" && !/\d/u.test(address)) {
      venues.set(keyAt(index), name);
    }
  });
  return venues;
}

/** One address asked of the service, and asked once more after `GEOCODE_RETRY_MS` when it was turned away as busy; each request is told to the day, with no cost (it is free). */
async function askOnce(send: GeocodeFetch, url: string, deadline: AbortSignal, guard: SpendGuard): Promise<Response> {
  try {
    return await send(url, { headers: { accept: "application/json" }, signal: deadline });
  } finally {
    guard.record(0, 1);
  }
}

/** For the log, which locality the lookups were asked with: 1 the block's own, 2 the person's place, 0 none. */
function localitySource(own: string | undefined, used: string | undefined): number {
  if (own !== undefined) {
    return 1;
  }
  return used === undefined ? 0 : 2;
}

const busy = (status: number): boolean => status === 429 || status >= 500;

/** The search endpoint: the deployment's own when it names an `https` one, else the public instance. */
export function endpointOf(env: GeocodeEnv): string | undefined {
  const named = env.GEOCODER_URL;
  if (named === undefined || named === "") {
    return PHOTON_URL;
  }
  return named.startsWith("https://") ? named : undefined;
}
