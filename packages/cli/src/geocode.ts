// Open-Meteo's place search, shared by `sylo weather` and the morning brief. Its geocoder matches names in English, while a phone names a place in the local
// language ("Lisboa, Portugal"), so a whole string that finds nothing is retried by its city and the country it names.
export const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";

export interface GeoPlace {
  name: string;
  latitude: number;
  longitude: number;
  admin1?: string;
  country?: string;
  countryCode?: string;
}

const RETRY_COUNT = 10;

const search = (name: string, count: number) => `${GEOCODING_URL}?name=${encodeURIComponent(name)}&count=${count}&language=en&format=json`;

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function placesOf(body: unknown): GeoPlace[] {
  const results = (body as { results?: unknown } | null)?.results;
  if (results === undefined) {
    return [];
  }
  if (!Array.isArray(results)) {
    throw new TypeError("the geocoder's answer has the wrong shape");
  }
  return results.map((each: unknown) => {
    const found = each as Record<string, unknown> | null;
    const text = (value: unknown) => (typeof value === "string" ? value : undefined);
    const { latitude, longitude } = found ?? {};
    if (
      typeof found?.name !== "string" ||
      typeof latitude !== "number" ||
      typeof longitude !== "number" ||
      Math.abs(latitude) > 90 ||
      Math.abs(longitude) > 180
    ) {
      throw new TypeError("the geocoder's answer has the wrong shape");
    }
    const [admin1, country, countryCode] = [text(found.admin1), text(found.country), text(found.country_code)];
    return {
      name: found.name,
      latitude,
      longitude,
      ...(admin1 === undefined ? {} : { admin1 }),
      ...(country === undefined ? {} : { country }),
      ...(countryCode === undefined ? {} : { countryCode }),
    };
  });
}

/**
 * The place a name points at: the first match of the whole string, else, for "City, ..., Country", the first of the city's matches whose country is the last part
 * (by name or code, ignoring case and accents). None when nothing matches, never a guess from another country; throws when an answer has the wrong shape. `get` fetches a URL's JSON.
 */
export async function geocode(get: (url: string) => Promise<unknown>, place: string): Promise<GeoPlace | undefined> {
  const whole = placesOf(await get(search(place, 1)))[0];
  if (whole !== undefined) {
    return whole;
  }
  const parts = place.split(",").map((part) => part.trim());
  const country = parts.length > 1 ? fold(parts[parts.length - 1] ?? "") : "";
  if (parts[0] === undefined || parts[0] === "" || country === "") {
    return undefined;
  }
  const middle = parts.slice(1, -1).map(fold);
  const matches = placesOf(await get(search(parts[0], RETRY_COUNT))).filter(
    (each) => fold(each.country ?? "") === country || fold(each.countryCode ?? "") === country,
  );
  const named = matches.find((each) => middle.length === 0 || middle.includes(fold(each.admin1 ?? "")));
  return named ?? matches[0];
}
