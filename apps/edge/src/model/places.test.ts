// The places search (commands spec, `sylo web places`; client protocol, rule 1102), in workerd: the account's day is asked before a request and told after, this feature's own day caps it, the
// provider receives only a rounded point and the kind of place (never the address text `--near` named), results are nearest first and carry the street, and no log line holds a query or an address.
// biome-ignore-all lint/security/noSecrets: addresses written out, which only look random.
import { describe, expect, it, vi } from "vitest";
import { DayCap } from "./day-cap.ts";
import { PLACES_DAILY_CAP, PlacesError, type PlacesFetch, PlacesSearch, roundedPoint, searchOf } from "./places.ts";
import type { SpendGuard } from "./spend.ts";

const feature = (name: string, lng: number, lat: number, extra: Record<string, unknown> = {}) => ({
  geometry: { coordinates: [lng, lat] },
  properties: {
    name,
    street: "Columbus Avenue",
    housenumber: "700",
    city: "San Francisco",
    state: "California",
    osm_key: "amenity",
    osm_value: "bar",
    ...extra,
  },
});
const answer = (...features: unknown[]) => Response.json({ features });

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

function search(send: PlacesFetch, over: { day?: DayCap; log?: (event: "places.search", fields: Readonly<Record<string, number>>) => void } = {}) {
  return new PlacesSearch({ env: {}, day: over.day ?? new DayCap(PLACES_DAILY_CAP), send, ...(over.log === undefined ? {} : { log: over.log }) });
}

const AROUND: [number, number] = [37.79712, -122.40634];

describe("the places search", () => {
  it("asks the account's day before the request and books it after, with no money", async () => {
    const spend = guard();
    const send = vi.fn<PlacesFetch>(async () => answer(feature("Bodega Wine Bar", -122.41, 37.8), feature("ENO Wine Bar", -122.408, 37.788)));
    const found = await search(send).search({ query: "wine bars", around: AROUND, limit: 6 }, spend);
    expect(found.map((place) => place.name)).toEqual(["Bodega Wine Bar", "ENO Wine Bar"]);
    expect(spend.order).toEqual(["allows", "record"]);
    expect(spend.recorded).toEqual([{ usd: 0, calls: 1 }]);
  });

  it("holds to this feature's own day: the request after the cap is never sent", async () => {
    const send = vi.fn<PlacesFetch>(async () => answer(feature("A", -122.4, 37.79), feature("B", -122.41, 37.8)));
    const day = new DayCap(2);
    const places = search(send, { day });
    await places.search({ query: "bars", around: AROUND, limit: 6 }, guard());
    await places.search({ query: "bars", around: AROUND, limit: 6 }, guard());
    send.mockClear();
    const spend = guard();
    await expect(places.search({ query: "bars", around: AROUND, limit: 6 }, spend)).rejects.toMatchObject({ reason: "day" });
    expect(send).not.toHaveBeenCalled();
    expect(spend.recorded).toEqual([]);
  });

  it("is refused before anything is sent when the account's day has no room", async () => {
    const send = vi.fn<PlacesFetch>(async () => answer());
    await expect(search(send).search({ query: "bars", around: AROUND, limit: 6 }, guard(false))).rejects.toBeInstanceOf(PlacesError);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a point rounded to three places and the kind of place, never an address text, a key or an id", async () => {
    const send = vi.fn<PlacesFetch>(async () => answer(feature("A", -122.4, 37.79), feature("B", -122.41, 37.8)));
    await search(send).search({ query: "wine bars", around: AROUND, limit: 6 }, guard());
    const [url, init] = send.mock.calls[0] ?? [];
    const sent = new URL(String(url));
    expect(sent.searchParams.get("lat")).toBe("37.797");
    expect(sent.searchParams.get("lon")).toBe("-122.406");
    expect(sent.searchParams.get("q")).toBe("wine bar");
    expect(sent.searchParams.getAll("osm_tag")).toEqual(["amenity:bar", "amenity:pub"]);
    expect(String(url)).not.toContain("37.79712");
    expect(String(url)).not.toContain("122.40634");
    expect(JSON.stringify(init)).not.toMatch(/authorization|cookie|x-api-key/iu);
    expect(Object.keys((init?.headers ?? {}) as Record<string, string>)).toEqual(["accept"]);
    expect(roundedPoint(AROUND)).toEqual([37.797, -122.406]);
  });

  it("lists the nearest first, only places with a name and a street, each once, with the street number and the kind", async () => {
    const send = vi.fn<PlacesFetch>(async () =>
      answer(
        feature("Far", -122.45, 37.82),
        feature("Near", -122.4064, 37.7972, { osm_value: "wine_bar" }),
        feature("Near", -122.4064, 37.7972, { osm_value: "wine_bar" }),
        { geometry: { coordinates: [-122.4, 37.79] }, properties: { name: "No street" } },
        { geometry: { coordinates: ["x", 1] }, properties: { name: "Bad point", street: "Main" } },
      ),
    );
    const found = await search(send).search({ query: "bars", around: AROUND, limit: 6 }, guard());
    expect(found.map((place) => place.name)).toEqual(["Near", "Far"]);
    expect(found[0]).toMatchObject({ address: "700 Columbus Avenue, San Francisco, California", category: "Wine bar", at: [37.7972, -122.4064] });
    expect((await search(send).search({ query: "bars", around: AROUND, limit: 1 }, guard())).length).toBe(1);
  });

  it("asks once more for the kind alone when the words found fewer than two, and says so to the day each time", async () => {
    const send = vi.fn<PlacesFetch>(async (url) =>
      new URL(url).searchParams.get("q") === "restaurant" ? answer(feature("A", -122.4, 37.79), feature("B", -122.41, 37.8)) : answer(),
    );
    const spend = guard();
    const found = await search(send).search({ query: "brunch spots", around: AROUND, limit: 6 }, spend);
    expect(found).toHaveLength(2);
    expect(send).toHaveBeenCalledTimes(2);
    expect(spend.recorded).toEqual([
      { usd: 0, calls: 1 },
      { usd: 0, calls: 1 },
    ]);
  });

  it("throws a failure the model can be told, books it, and logs counts only", async () => {
    const lines: Record<string, number>[] = [];
    const spend = guard();
    await expect(search(async () => new Response("no", { status: 503 })).search({ query: "bars", around: AROUND, limit: 6 }, spend)).rejects.toMatchObject({
      reason: "failed",
    });
    expect(spend.recorded).toEqual([{ usd: 0, calls: 1 }]);
    await search(async () => answer(feature("Secret Bar", -122.4, 37.79)), { log: (_event, fields) => lines.push({ ...fields }) }).search(
      { query: "secret bars at 775 Filbert St", around: AROUND, limit: 6 },
      guard(),
    );
    expect(lines).toHaveLength(1);
    expect(Object.values(lines[0] ?? {}).every((value) => typeof value === "number")).toBe(true);
    expect(JSON.stringify(lines)).not.toMatch(/Secret|Filbert|37\.79/u);
  });

  it("reads a query as a kind: tags for the kinds it knows, its own words otherwise", () => {
    expect(searchOf("ramen")).toMatchObject({ words: "ramen", tags: ["amenity:restaurant"] });
    expect(searchOf("pharmacies open now")).toMatchObject({ words: "pharmacy", tags: ["amenity:pharmacy"] });
    expect(searchOf("dog parks")).toMatchObject({ tags: ["leisure:dog_park"] });
    expect(searchOf("bookshops")).toMatchObject({ tags: ["shop:books"] });
    expect(searchOf("a quiet place to read")).toMatchObject({ tags: [] });
  });
});
