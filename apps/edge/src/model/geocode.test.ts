// The geocoder (client protocol, rules 1098 to 1100), in workerd: the account's day is asked before a lookup and told after, this feature's own day caps it, a placed address
// is not asked for again, a lookup that is late or finds no address or place is no pin, a match far from the anchor is none, and no log line holds an address.
// biome-ignore-all lint/security/noSecrets: addresses written out, which only look random.
import { describe, expect, it, vi } from "vitest";
import { DayCap } from "./day-cap.ts";
import {
  addressIn,
  GEOCODE_DAILY_CAP,
  GEOCODE_TIMEOUT_MS,
  type GeocodeFetch,
  Geocoder,
  localityOf,
  nearEnough,
  normalizedAddress,
  pinOfAnswer,
  sameVenue,
} from "./geocode.ts";
import type { SpendGuard } from "./spend.ts";

const house = (lng: number, lat: number, type = "house") => ({ features: [{ geometry: { coordinates: [lng, lat] }, properties: { type, osm_key: "place" } }] });
const answer = (body: unknown) => Response.json(body);

function guard(room = true): SpendGuard & { readonly recorded: { usd: number; calls: number | undefined }[]; readonly order: string[] } {
  const recorded: { usd: number; calls: number | undefined }[] = [];
  const order: string[] = [];
  return {
    recorded,
    order,
    allows: () => {
      order.push("allows");
      return room;
    },
    record: (usd, calls) => {
      order.push("record");
      recorded.push({ usd, calls });
    },
  };
}

function geocoder(
  send: GeocodeFetch,
  over: { day?: DayCap; log?: (event: "geocode.place", fields: Readonly<Record<string, number>>) => void; now?: () => number } = {},
) {
  return new Geocoder({
    env: {},
    day: over.day ?? new DayCap(GEOCODE_DAILY_CAP),
    send,
    ...(over.log === undefined ? {} : { log: over.log }),
    ...(over.now === undefined ? {} : { now: over.now }),
  });
}

describe("the geocoder", () => {
  it("asks the account's day before the call and books it after, with no money", async () => {
    const spend = guard();
    const send = vi.fn<GeocodeFetch>(async () => answer(house(-122.41, 37.79)));
    const found = await geocoder(send).place({ spots: ["1609 Powell St, San Francisco"] }, spend);
    expect(found.spots).toEqual([[37.79, -122.41]]);
    expect(spend.order).toEqual(["allows", "record"]);
    expect(spend.recorded).toEqual([{ usd: 0, calls: 1 }]);
  });

  it("makes no call when the day has no room, and the spots have no pins", async () => {
    const send = vi.fn<GeocodeFetch>(async () => answer(house(1, 1)));
    const found = await geocoder(send).place({ spots: ["1 Main St"] }, guard(false));
    expect(send).not.toHaveBeenCalled();
    expect(found.spots).toEqual([undefined]);
  });

  it("stops at the feature's own day: past 60 lookups a day there are no pins", async () => {
    const send = vi.fn<GeocodeFetch>(async () => answer(house(-122.41, 37.79)));
    const day = new DayCap(GEOCODE_DAILY_CAP);
    const place = geocoder(send, { day });
    for (let at = 0; at < 10; at += 1) {
      await place.place({ spots: Array.from({ length: 6 }, (_, spot) => `${at * 10 + spot} Main St`) }, guard());
    }
    expect(send).toHaveBeenCalledTimes(GEOCODE_DAILY_CAP);
    const past = await place.place({ spots: ["999 Main St"] }, guard());
    expect(past.spots).toEqual([undefined]);
    expect(send).toHaveBeenCalledTimes(GEOCODE_DAILY_CAP);
  });

  it("makes no call for an address it placed, whatever its case and spacing, and none shared with another account", async () => {
    const send = vi.fn<GeocodeFetch>(async () => answer(house(-122.41, 37.79)));
    const mine = geocoder(send);
    await mine.place({ spots: ["1609 Powell St, San Francisco"] }, guard());
    const again = await mine.place({ spots: ["  1609  POWELL st, San Francisco "] }, guard());
    expect(again.spots).toEqual([[37.79, -122.41]]);
    expect(send).toHaveBeenCalledTimes(1);
    // another person's object has its own geocoder and so its own cache
    await geocoder(send).place({ spots: ["1609 Powell St, San Francisco"] }, guard());
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("forgets a placed address after 30 days", async () => {
    let now = 0;
    const send = vi.fn<GeocodeFetch>(async () => answer(house(-122.41, 37.79)));
    const place = geocoder(send, { now: () => now });
    await place.place({ spots: ["1 Main St"] }, guard());
    now = 29 * 86_400_000;
    await place.place({ spots: ["1 Main St"] }, guard());
    expect(send).toHaveBeenCalledTimes(1);
    now = 31 * 86_400_000;
    await place.place({ spots: ["1 Main St"] }, guard());
    expect(send).toHaveBeenCalledTimes(2);
  });

  it(
    "gives no pin for a lookup that times out, fails, or finds only a district or a city",
    async () => {
      const slow = vi.fn<GeocodeFetch>(
        (_url, init) => new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
      );
      const started = Date.now();
      const timed = await geocoder(slow).place({ spots: ["1 Main St"] }, guard());
      expect(timed.spots).toEqual([undefined]);
      expect(Date.now() - started).toBeLessThan(GEOCODE_TIMEOUT_MS + 1500);
      const down = await geocoder(async () => new Response("no", { status: 503 })).place({ spots: ["1 Main St"] }, guard());
      expect(down.spots).toEqual([undefined]);
      const city = await geocoder(async () => answer(house(-122.4, 37.7, "city"))).place({ spots: ["San Francisco"] }, guard());
      expect(city.spots).toEqual([undefined]);
      expect(pinOfAnswer({ features: [{ geometry: { coordinates: [200, 0] }, properties: { type: "house" } }] })).toBeUndefined();
      expect(pinOfAnswer("nonsense")).toBeUndefined();
    },
    GEOCODE_TIMEOUT_MS + 5000,
  );

  it("places an address the public service answers in 2 to 4 s, as it does from the edge", async () => {
    const slow: GeocodeFetch = (_url, init) =>
      new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(answer(house(-122.41, 37.8))), 2500);
        init.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      });
    const found = await geocoder(slow).place({ spots: ["775 Filbert St, San Francisco"] }, guard());
    expect(found.spots).toEqual([[37.8, -122.41]]);
  });

  it("asks once more when the service turns a lookup away as busy, and tells the day of each request", async () => {
    const spend = guard();
    const send = vi
      .fn<GeocodeFetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValue(answer(house(-122.41, 37.8)));
    const found = await geocoder(send).place({ spots: ["775 Filbert St, San Francisco"] }, spend);
    expect(found.spots).toEqual([[37.8, -122.41]]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(spend.recorded).toEqual([
      { usd: 0, calls: 1 },
      { usd: 0, calls: 1 },
    ]);
    // a refusal that is not busy is not asked again
    const refused = vi.fn<GeocodeFetch>(async () => new Response("no", { status: 403 }));
    expect((await geocoder(refused).place({ spots: ["1 Main St"] }, guard())).spots).toEqual([undefined]);
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it("takes the retry from the feature's cap and the account's day, and makes none when either is spent", async () => {
    const busyOnce = () =>
      vi
        .fn<GeocodeFetch>()
        .mockResolvedValueOnce(new Response("busy", { status: 503 }))
        .mockResolvedValue(answer(house(1, 1)));
    const capped = busyOnce();
    expect((await geocoder(capped, { day: new DayCap(1) }).place({ spots: ["1 Main St"] }, guard())).spots).toEqual([undefined]);
    expect(capped).toHaveBeenCalledTimes(1);
    const day = new DayCap(2);
    await geocoder(busyOnce(), { day }).place({ spots: ["2 Main St"] }, guard());
    expect(day.take()).toBe(false);
  });

  it("matches a venue whose name differs by a city's word", () => {
    expect(sameVenue("Moxy Lower East Side", "Moxy NYC Lower East Side")).toBe(true);
    expect(sameVenue("Moxy Chelsea", "Moxy NYC Lower East Side")).toBe(false);
  });

  it("drops a match more than 50 km from the anchor, or from the other spots' middle", async () => {
    const at: Readonly<Record<string, readonly [number, number]>> = { anchor: [37.79, -122.41], near: [37.8, -122.42], far: [34.05, -118.24] };
    const send: GeocodeFetch = async (url) => {
      const q = new URL(url).searchParams.get("q") ?? "";
      const [lat, lng] = at[q] ?? [0, 0];
      return answer(house(lng, lat));
    };
    const anchored = await geocoder(send).place({ anchor: "anchor", spots: ["near", "far"] }, guard());
    expect(anchored.anchor).toEqual([37.79, -122.41]);
    expect(anchored.spots).toEqual([[37.8, -122.42], undefined]);
    const around = nearEnough({
      spots: [
        [37.8, -122.42],
        [37.81, -122.4],
        [37.79, -122.43],
        [34.05, -118.24],
      ],
    });
    expect(around.spots.map((pin) => pin !== undefined)).toEqual([true, true, true, false]);
  });

  it("asks for at most seven addresses and writes no address or coordinate in a log line", async () => {
    const lines: string[] = [];
    const send = vi.fn<GeocodeFetch>(async () => answer(house(-122.41, 37.79)));
    const spots = Array.from({ length: 9 }, (_, at) => `${at} Secret Lane, San Francisco`);
    await geocoder(send, { log: (event, fields) => lines.push(JSON.stringify({ event, ...fields })) }).place({ anchor: "Home Address 1", spots }, guard());
    expect(send.mock.calls.length).toBeLessThanOrEqual(7);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/Secret|Home|37\.79|122\.41|Lane/u);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ event: "geocode.place" });
  });

  // What the public Photon answered for the spots of a block that came back with no pin on dev (a street line alone, no city, no anchor), with no bias: the best-known
  // Columbus Ave and Washington St, in Ohio and in Washington, DC; asked with the city, the bar on Columbus Ave in San Francisco.
  const photon: GeocodeFetch = async (url) => {
    const asked = new URL(url);
    const q = asked.searchParams.get("q") ?? "";
    const near = asked.searchParams.get("lat") !== null;
    const feature = (lng: number, lat: number, type = "house", key = "amenity") => ({
      geometry: { coordinates: [lng, lat] },
      properties: { type, osm_key: key },
    });
    const sf = { columbus: feature(-122.41145, 37.80054), washington: feature(-122.40322, 37.79632) };
    const elsewhere = { columbus: feature(-82.97812, 39.95085, "house", "highway"), washington: feature(-77.01273, 38.89692, "house", "building") };
    const which = (["columbus", "washington"] as const).find((street) => q.includes(street));
    if (which === undefined) {
      return answer({ features: [feature(-122.40916, 37.80063, "locality", "place")] });
    }
    if (q.includes("san francisco")) {
      return answer({ features: [sf[which]] });
    }
    // the bias lifts the right one into the answer, beneath the better-known match elsewhere
    return answer({ features: near ? [elsewhere[which], sf[which]] : [elsewhere[which]] });
  };

  it("asks a street line with no city with the block's own locality, so it is placed near the others and not in another state", async () => {
    const send = vi.fn<GeocodeFetch>(photon);
    const found = await geocoder(send).place({ anchor: "775 Filbert St, San Francisco, CA", spots: ["700 Columbus Ave", "550 Washington St"] }, guard());
    expect(found.spots).toEqual([
      [37.80054, -122.41145],
      [37.79632, -122.40322],
    ]);
    const asked = send.mock.calls.map(([url]) => new URL(url).searchParams.get("q"));
    expect(asked).toContain("700 columbus ave, san francisco, ca");
    expect(asked).toContain("550 washington st, san francisco, ca");
    expect(localityOf("1609 Powell St, San Francisco, CA")).toBe("San Francisco, CA");
    expect(localityOf("North Beach")).toBeUndefined();
    expect(addressIn("North Beach, Oakland", "San Francisco")).toBe("North Beach, Oakland");
  });

  it("with no anchor and no city in the block, asks with the person's own place, and only when an address needs it", async () => {
    const send = vi.fn<GeocodeFetch>(photon);
    const near = vi.fn(async () => "San Francisco");
    const found = await geocoder(send).place({ spots: ["North Beach", "700 Columbus Ave", "550 Washington St"], near }, guard());
    // a neighbourhood alone is still no pin: only an address or a place counts
    expect(found.spots).toEqual([undefined, [37.80054, -122.41145], [37.79632, -122.40322]]);
    expect(near).toHaveBeenCalledTimes(1);
    // nor is a stop the service lists below the neighbourhood it matched first
    const area = {
      features: [{ geometry: { coordinates: [-122.409, 37.801] }, properties: { type: "locality", osm_key: "place" } }, house(-122.417, 37.807).features[0]],
    };
    expect(pinOfAnswer(area)).toBeUndefined();
    const named = vi.fn(async () => "Paris");
    await geocoder(vi.fn<GeocodeFetch>(photon)).place({ spots: ["700 Columbus Ave, San Francisco", "550 Washington St"], near: named }, guard());
    expect(named).not.toHaveBeenCalled();
    // with no place at all, the street lines go as they were written, and land where the service puts them
    const blind = await geocoder(vi.fn<GeocodeFetch>(photon)).place({ spots: ["700 Columbus Ave", "550 Washington St"] }, guard());
    expect(blind.spots).toEqual([
      [39.95085, -82.97812],
      [38.89692, -77.01273],
    ]);
  });

  it("biases every lookup toward a pin the block already has, takes the match nearest it, and drops one far from it", async () => {
    // the anchor was placed by an earlier block: this one's lookups lean toward it
    const anchored = vi.fn<GeocodeFetch>(async (url) =>
      new URL(url).searchParams.get("q")?.startsWith("chez") === true ? answer(house(-122.41252, 37.80085)) : photon(url, {}),
    );
    const mine = geocoder(anchored);
    await mine.place({ anchor: "Chez Brando, SF", spots: [] }, guard());
    const found = await mine.place({ anchor: "Chez Brando, SF", spots: ["700 Columbus Ave, Ohio", "550 Washington St, DC"] }, guard());
    const urls = anchored.mock.calls.slice(1).map(([url]) => new URL(url));
    expect(urls.length).toBe(2);
    for (const url of urls) {
      expect([url.searchParams.get("lat"), url.searchParams.get("lon")]).toEqual(["37.80085", "-122.41252"]);
    }
    expect(found.anchor).toEqual([37.80085, -122.41252]);
    expect(found.spots).toEqual([
      [37.80054, -122.41145],
      [37.79632, -122.40322],
    ]);
    expect(pinOfAnswer({ features: [house(-82.97, 39.95).features[0], house(-122.41, 37.8).features[0]] }, [37.8, -122.41])).toEqual([37.8, -122.41]);
    expect(nearEnough({ spots: [[39.95, -82.97]] }, [37.8, -122.41]).spots).toEqual([undefined]);
  });

  it("sends the address alone: no key, no cookie, no person", async () => {
    const send = vi.fn<GeocodeFetch>(async () => answer(house(1, 1)));
    await geocoder(send).place({ spots: ["1 Main St"] }, guard());
    const [url, init] = send.mock.calls[0] ?? ["", {}];
    expect(new URL(url).origin).toBe("https://photon.komoot.io");
    expect([...new URL(url).searchParams.keys()].sort()).toEqual(["lang", "limit", "q"]);
    expect(Object.keys((init.headers ?? {}) as Record<string, string>)).toEqual(["accept"]);
    expect(normalizedAddress("  A  B ")).toBe("a b");
  });

  it("asks for a spot whose address names no house number by its name and that address, and keeps a numbered address as it is", async () => {
    const send = vi.fn<GeocodeFetch>(async () => answer(house(-122.41, 37.8)));
    await geocoder(send).place(
      { spots: ["North Beach", "San Francisco, CA", "355 11th St, San Francisco, CA"], names: ["Chez Brando", "Waystone", "Bar Agricole"] },
      guard(),
    );
    const asked = send.mock.calls.map(([url]) => new URL(url).searchParams.get("q")).sort();
    // The block's area is asked once as well, so the named spots are held to it.
    expect(asked).toEqual([
      "355 11th st, san francisco, ca",
      "chez brando, north beach, san francisco, ca",
      "san francisco, ca",
      "waystone, san francisco, ca",
    ]);
  });

  it("places five name-only spots in one city inside it, though the service's best global match for each is elsewhere", async () => {
    const lower = { lat: 40.72, lng: -73.99 };
    const names = ["Moxy Lower East Side", "Hotel Indigo", "Hotel Hendrix", "Bowery House", "Orchard Street Hotel"];
    const log = vi.fn();
    const send = vi.fn<GeocodeFetch>(async (url) => {
      const params = new URL(url).searchParams;
      const q = params.get("q") ?? "";
      if (q === "new york, ny") {
        return answer({ features: [{ geometry: { coordinates: [-74, 40.71] }, properties: { type: "city", osm_key: "place", name: "New York" } }] });
      }
      const name = names.find((each) => q.startsWith(each.toLowerCase())) ?? "";
      // Without the area, the service's first answer is a namesake in Texas; with it, the one inside the box.
      const inBox = params.has("lat") && params.has("bbox");
      const feature = (lng: number, lat: number) => ({ geometry: { coordinates: [lng, lat] }, properties: { type: "house", osm_key: "tourism", name } });
      return answer({ features: inBox ? [feature(lower.lng, lower.lat)] : [feature(-97.7, 30.2), feature(lower.lng, lower.lat)] });
    });
    const found = await geocoder(send, { log }).place({ spots: names.map(() => "LES"), names, near: async () => "New York, NY" }, guard());
    expect(found.spots).toHaveLength(5);
    for (const pin of found.spots) {
      expect(pin).toEqual([lower.lat, lower.lng]);
    }
    expect(log).toHaveBeenCalledWith("geocode.place", expect.objectContaining({ area: 1, placed: 5, dropped: 0 }));
  });

  it("leaves a pin unplaced rather than wrong: one found far from the block's area is dropped, and counted", async () => {
    const log = vi.fn();
    const send: GeocodeFetch = async (url) => {
      const q = new URL(url).searchParams.get("q") ?? "";
      if (q.startsWith("new york")) {
        return answer(house(-74, 40.71, "city"));
      }
      const [lng, lat] = q.startsWith("bravo,") ? [-97.7, 30.2] : [-73.99, 40.72];
      return answer({ features: [{ geometry: { coordinates: [lng, lat] }, properties: { type: "house", osm_key: "tourism", name: q.split(",")[0] } }] });
    };
    const found = await geocoder(send, { log }).place({ spots: ["LES", "LES"], names: ["Alpha", "Bravo"], near: async () => "New York, NY" }, guard());
    expect(found.spots).toEqual([[40.72, -73.99], undefined]);
    expect(log).toHaveBeenCalledWith("geocode.place", expect.objectContaining({ placed: 1, dropped: 1 }));
  });

  it("places where a search is centred: a town or a neighbourhood is a match, once, and is remembered", async () => {
    const town = { features: [{ geometry: { coordinates: [-122.4194, 37.7749] }, properties: { type: "city", osm_key: "place" } }] };
    const send = vi.fn<GeocodeFetch>(async () => answer(town));
    const mine = geocoder(send);
    expect(await mine.locate("San Francisco", guard())).toEqual([37.7749, -122.4194]);
    expect(await mine.locate("San Francisco", guard())).toEqual([37.7749, -122.4194]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(pinOfAnswer(town)).toBeUndefined();
    expect(await geocoder(async () => answer({ features: [] })).locate("Nowhere at all", guard())).toBeUndefined();
  });
});

describe("a venue asked for by name", () => {
  const found = (name: string, osmKey = "amenity") => ({
    features: [{ geometry: { coordinates: [-122.2, 37.8] }, properties: { type: "house", osm_key: osmKey, name } }],
  });

  it("is pinned only where the answer's own name is the venue's", () => {
    expect(pinOfAnswer(found("Hanjip"), undefined, false, "Hanjip")).toEqual([37.8, -122.2]);
    expect(pinOfAnswer(found("Gen Korean BBQ"), undefined, false, "Gen")).toEqual([37.8, -122.2]);
    expect(pinOfAnswer(found("Jang Su Jang Korean BBQ"), undefined, false, "Ssam Korean BBQ")).toBeUndefined();
    expect(pinOfAnswer(found("Culver City"), undefined, false, "Hanjip")).toBeUndefined();
    expect(pinOfAnswer(found("Culver City"))).toEqual([37.8, -122.2]);
  });

  it("never matches on a kind's word alone", () => {
    expect(sameVenue("Blue Bottle Coffee", "Blue Bottle")).toBe(true);
    expect(sameVenue("Verve Coffee Roasters", "Verve Coffee")).toBe(true);
    expect(sameVenue("Philz Coffee", "Blue Bottle Coffee")).toBe(false);
    expect(sameVenue("Korean BBQ", "Hanjip Korean BBQ")).toBe(false);
  });
});
