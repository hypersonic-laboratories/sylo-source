// `sylo web places` at the edge and the map code draws from what it held (client protocol, rule 1102), in workerd: the model reads names and addresses with no coordinate, `--near` text goes only
// to the geocoder and never to the provider, the held places are the turn's own and dropped with it, a reply with held places and no map commits exactly one Map with its anchor and every spot
// pinned, a model's own Map is pinned from them with no lookup, and with nothing held a message is returned as it is with no call.
// biome-ignore-all lint/security/noSecrets: addresses written out, which only look random.
import { CommandError } from "@sylo/cli/command";
import { findUiBlocks, type UiNode, uiMapPinned, validateUiBlock } from "@sylo/protocol/client/ui";
import { describe, expect, it, vi } from "vitest";
import { DayCap } from "../model/day-cap.ts";
import { type GeocodeFetch, Geocoder } from "../model/geocode.ts";
import { PLACES_PER_TURN, PlacesError, type PlacesFetch, PlacesSearch } from "../model/places.ts";
import type { SpendGuard } from "../model/spend.ts";
import { drawMaps, PlacesHeld, placeSearchOf } from "./places.ts";

const guard: SpendGuard = { allows: () => true, record: () => undefined };

/** A Photon answer for a lookup by name: the venue the query began with, found where the test says. */
const venueAnswer = (url: string, lng = -122.409, lat = 37.8) => ({
  features: [
    {
      geometry: { coordinates: [lng, lat] },
      properties: { type: "house", osm_key: "amenity", name: (new URL(url).searchParams.get("q") ?? "").split(",")[0] },
    },
  ],
});

const feature = (name: string, lng: number, lat: number, number: string, street: string) => ({
  geometry: { coordinates: [lng, lat] },
  properties: { name, street, housenumber: number, city: "San Francisco", state: "CA", osm_key: "amenity", osm_value: "bar" },
});
const BARS = [
  feature("Bodega Wine Bar", -122.41, 37.8, "700", "Columbus Avenue"),
  feature("ENO Wine Bar", -122.408, 37.788, "335", "Powell Street"),
  feature("Ora Wine Bar", -122.42, 37.79, "1519", "Polk Street"),
];

function host(over: { provider?: PlacesFetch; geo?: GeocodeFetch; near?: string | undefined; held?: PlacesHeld; scope?: string } = {}) {
  const held = over.held ?? new PlacesHeld();
  const provider = vi.fn<PlacesFetch>(over.provider ?? (async () => Response.json({ features: BARS })));
  const geo = vi.fn<GeocodeFetch>(over.geo ?? (async (url) => Response.json(venueAnswer(url))));
  const geocoder = new Geocoder({ env: {}, day: new DayCap(60), send: geo });
  const search = new PlacesSearch({ env: {}, day: new DayCap(30), send: provider });
  const scope = over.scope ?? "turn:t1";
  const places = placeSearchOf({ scope, held, search, geocoder: () => geocoder, guard: () => guard, ownPlace: async () => over.near });
  return { held, provider, geo, geocoder, places, scope };
}

const signal = new AbortController().signal;

function mapsOf(text: string): Extract<UiNode, { type: "Map" }>[] {
  const first = findUiBlocks(text, true)[0];
  const reading = first === undefined ? undefined : validateUiBlock(first.body);
  return reading?.kind === "ui" ? reading.root.children.filter((child): child is Extract<UiNode, { type: "Map" }> => child.type === "Map") : [];
}

describe("sylo web places at the edge", () => {
  it("lists names, kinds and addresses with no coordinate in anything the model reads, and holds the pins in code", async () => {
    const mine = host();
    const found = await mine.places.find({ query: "wine bars", near: "775 Filbert St, San Francisco", limit: 6 }, signal);
    expect(found).toMatchObject({ near: "775 Filbert St, San Francisco", own: false });
    const hits = found.places;
    expect(hits.map((hit) => hit.handle)).toEqual(["p1", "p2", "p3"]);
    expect(hits[0]).toMatchObject({ name: "Bodega Wine Bar", address: "700 Columbus Avenue, San Francisco, CA", category: "Bar" });
    expect(JSON.stringify(hits)).not.toMatch(/-?\d{1,3}\.\d{3,}/u);
    expect(mine.held.heldOf(mine.scope)?.places.map((place) => place.at)).toContainEqual([37.8, -122.41]);
    expect(mine.held.heldOf(mine.scope)?.anchor).toMatchObject({ name: "775 Filbert St", address: "775 Filbert St, San Francisco" });
  });

  it("sends the provider a rounded point and the kind, and the address text only to the geocoder", async () => {
    const mine = host();
    await mine.places.find({ query: "wine bars", near: "775 Filbert St, San Francisco", limit: 6 }, signal);
    const asked = String(mine.provider.mock.calls[0]?.[0]);
    expect(asked).not.toMatch(/filbert|775|san.francisco/iu);
    expect(new URL(asked).searchParams.get("lat")).toBe("37.8");
    expect(String(mine.geo.mock.calls[0]?.[0])).toMatch(/filbert/iu);
  });

  it("uses the person's own place when --near is left out and says so, and says what to give when nothing places it, while the model can still act", async () => {
    const own = host({ near: "San Francisco, CA" });
    expect(await own.places.find({ query: "coffee", limit: 6 }, signal)).toMatchObject({ near: "San Francisco, CA", own: true });
    expect(String(own.geo.mock.calls[0]?.[0])).toMatch(/san\+francisco/iu);
    expect(await own.places.find({ query: "coffee", near: "Reno, NV", limit: 6 }, signal)).toMatchObject({ near: "Reno, NV", own: false });
    const none = host({ near: undefined });
    await expect(none.places.find({ query: "coffee", limit: 6 }, signal)).rejects.toMatchObject({
      error: { code: "invalid_flag_value", message: "Couldn't place --near." },
    });
    expect(none.provider).not.toHaveBeenCalled();
    const lost = host({ geo: async () => Response.json({ features: [] }) });
    await expect(lost.places.find({ query: "coffee", near: "Qwxz", limit: 6 }, signal)).rejects.toBeInstanceOf(CommandError);
    expect(lost.provider).not.toHaveBeenCalled();
  });

  it("tells the model when the day or the provider has no answer, with no map to draw", async () => {
    const down = host({ provider: async () => new Response("no", { status: 503 }), near: "Soho, London" });
    await expect(down.places.find({ query: "ramen", limit: 6 }, signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
    expect(down.held.heldOf(down.scope)).toBeUndefined();
    expect(new PlacesError("day").reason).toBe("day");
  });

  it("makes any number of searches in a turn, and a scope's places are its own and go when it ends", async () => {
    const mine = host();
    for (let i = 0; i < PLACES_PER_TURN + 2; i += 1) {
      await mine.places.find({ query: "bars", near: "Soho, London", limit: 6 }, signal);
    }
    expect(mine.held.heldOf("turn:other")).toBeUndefined();
    mine.held.drop(mine.scope);
    expect(mine.held.heldOf(mine.scope)).toBeUndefined();
  });

  it("holds at most a few scopes, the oldest first", () => {
    const held = new PlacesHeld();
    for (let i = 0; i < 12; i += 1) {
      held.begin(`turn:${i}`);
      held.keep(`turn:${i}`, { places: [{ name: "A", address: "1 A St", at: [1, 1] }], anchor: undefined, title: undefined });
    }
    expect(held.heldOf("turn:0")).toBeUndefined();
    expect(held.heldOf("turn:11")).toBeDefined();
  });
});

describe("the map committed with a reply", () => {
  async function held(near = "775 Filbert St, San Francisco") {
    const mine = host();
    await mine.places.find({ query: "wine bars", near, limit: 6 }, signal);
    mine.geo.mockClear();
    return mine;
  }

  it("commits exactly one Map with its anchor and every spot pinned, from the held places, with no lookup", async () => {
    const mine = await held();
    const text = await drawMaps("ENO Wine Bar is cosy, Ora Wine Bar is quiet.", mine.scope, guard, { held: mine.held, geocoder: () => mine.geocoder });
    const maps = mapsOf(text);
    expect(maps).toHaveLength(1);
    expect(maps[0]?.anchor?.at).toBeDefined();
    expect(maps[0]?.spots.map((spot) => spot.name)).toEqual(["ENO Wine Bar", "Ora Wine Bar"]);
    expect(maps[0]?.spots.every((spot) => spot.at !== undefined)).toBe(true);
    expect(uiMapPinned(text)).toEqual({ anchor: true, spots: [true, true] });
    expect(mine.geo).not.toHaveBeenCalled();
  });

  it("draws a second message of the same turn no second map, and removes a table that repeats the first", async () => {
    const mine = await held();
    const table = ["Here:", "```sylo-ui", "root = Stack([t])", 't = Table([["Bar"], ["Bodega Wine Bar"], ["ENO Wine Bar"], ["Ora Wine Bar"]])', "```"].join(
      "\n",
    );
    const first = await drawMaps(table, mine.scope, guard, { held: mine.held, geocoder: () => mine.geocoder });
    expect(mapsOf(first)).toHaveLength(1);
    expect(first).not.toContain("Table(");
    const second = await drawMaps("Anything else?", mine.scope, guard, { held: mine.held, geocoder: () => mine.geocoder });
    expect(second).toBe("Anything else?");
  });

  it("pins a Map the model wrote from the held places with no lookup, and looks up only a spot nothing held, by its name and address", async () => {
    const mine = await held();
    const written = [
      "```sylo-ui",
      "root = Stack([m])",
      'm = Map([Spot("ENO Wine Bar", "335 Powell St, San Francisco, CA"), Spot("Chez Nobody", "North Beach, San Francisco, CA")], "Bars", Anchor("Chez Brando", "775 Filbert St, San Francisco"))',
      "```",
    ].join("\n");
    const text = await drawMaps(written, mine.scope, guard, { held: mine.held, geocoder: () => mine.geocoder });
    expect(mapsOf(text)).toHaveLength(1);
    expect(mine.geo).toHaveBeenCalledTimes(1);
    expect(new URL(String(mine.geo.mock.calls[0]?.[0])).searchParams.get("q")).toBe("chez nobody, north beach, san francisco, ca");
    expect(uiMapPinned(text)?.spots).toEqual([true, true]);
  });

  it("returns a message with nothing held and no map as it is, and never builds a geocoder", async () => {
    const geocoder = vi.fn(() => {
      throw new Error("not asked");
    });
    const text = "Hello there.";
    expect(await drawMaps(text, "turn:none", guard, { held: new PlacesHeld(), geocoder })).toBe(text);
    expect(geocoder).not.toHaveBeenCalled();
  });
});

describe("the map a table of places gets when the reply drew none", () => {
  const Bbq = [
    "Here are good Korean BBQ spots:",
    "",
    "| Name | Neighborhood | Notes |",
    "|---|---|---|",
    "| **Gen Korean BBQ** | Santa Clara, CA | all you can eat |",
    "| Hanjip | Oakland, CA | upscale |",
    "| Daeho Kalbijjim | Berkeley, CA | stew |",
  ].join("\n");
  const uiTable = [
    "```sylo-ui",
    "root = Stack([t])",
    't = Table([["Name", "Address"], ["Hanjip", "1 A St, Oakland, CA"], ["Gen", "2 B St, Santa Clara, CA"]])',
    "```",
  ].join("\n");

  function drawn(text: string) {
    const geo = vi.fn<GeocodeFetch>(async (url) => Response.json(venueAnswer(url, -122.27)));
    const geocoder = new Geocoder({ env: {}, day: new DayCap(60), send: geo });
    return { geo, run: () => drawMaps(text, "turn:t1", guard, { held: new PlacesHeld(), geocoder: () => geocoder }) };
  }

  it("adds one Map from a markdown table of named places, pinned by the geocoder, and keeps the table", async () => {
    const mine = drawn(Bbq);
    const text = await mine.run();
    const maps = mapsOf(text);
    expect(maps).toHaveLength(1);
    expect(maps[0]?.spots.map((spot) => spot.name)).toEqual(["Gen Korean BBQ", "Hanjip", "Daeho Kalbijjim"]);
    expect(maps[0]?.spots.every((spot) => spot.at !== undefined)).toBe(true);
    // the three spots and the table's area, asked once
    expect(mine.geo).toHaveBeenCalledTimes(4);
    expect(text).toContain("| Hanjip |");
  });

  it("adds a Map to a Table block, in the same block", async () => {
    const text = await drawn(uiTable).run();
    expect(mapsOf(text)).toHaveLength(1);
    expect(text).toContain("Table(");
  });

  it("adds none to a table of flights, a table with no where-column, one place, or a reply that has its own Map", async () => {
    const flights = "| Airline | Departure | Price |\n|---|---|---|\n| UA | 8am | $300 |\n| AA | 9am | $280 |";
    const noWhere = "| Name | Notes |\n|---|---|\n| Hanjip | good |\n| Gen | ok |";
    const one = "| Name | Address |\n|---|---|\n| Hanjip | 1 A St, Oakland, CA |";
    const own = ["```sylo-ui", "root = Stack([m])", 'm = Map([Spot("Hanjip", "1 A St, Oakland, CA"), Spot("Gen", "2 B St, Santa Clara, CA")])', "```"].join(
      "\n",
    );
    for (const text of [flights, noWhere, one]) {
      const mine = drawn(text);
      expect(await mine.run()).toBe(text);
      expect(mine.geo).not.toHaveBeenCalled();
    }
    expect(mapsOf(await drawn(own).run())).toHaveLength(1);
  });

  it("asks no more than seven addresses of a long table", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => `| Place ${i} | ${i} Main St, Oakland, CA |`).join("\n");
    const mine = drawn(`| Name | Address |\n|---|---|\n${rows}`);
    expect(mapsOf(await mine.run())[0]?.spots).toHaveLength(6);
    expect(mine.geo.mock.calls.length).toBeLessThanOrEqual(7);
  });
});
