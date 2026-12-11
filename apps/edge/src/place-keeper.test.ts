// Where the person is (`PlaceKeeper`): the network's guess heard in memory from a connection's header, sealed once keys are held, read back from the sealed
// value after the memory is gone, never kept in the clear; the person's own word over it, and taken back to it (client protocol, rule 994).
import { describe, expect, it } from "vitest";
import { cleanPlace, MAX_PLACE, PLACE_HEADER, placeHeaderOf, placeNamed } from "./connect.ts";
import { networkPlace } from "./place.ts";
import { PLACE_KEY, PlaceKeeper } from "./place-keeper.ts";
import { CountingSealer } from "./test-sealer.ts";

function storage() {
  const values = new Map<string, unknown>();
  return {
    values,
    kv: {
      get: (key: string) => values.get(key),
      put: (key: string, value: unknown) => {
        values.set(key, value);
      },
      delete: (key: string) => {
        values.delete(key);
      },
    },
  };
}

function keeperOn(kept: ReturnType<typeof storage>, sealer: CountingSealer): PlaceKeeper {
  return new PlaceKeeper({ kv: kept.kv, keys: () => sealer });
}

const requestWith = (value: string | undefined) =>
  new Request("https://sylo.invalid/connect", { headers: value === undefined ? {} : { [PLACE_HEADER]: value } });

const OAKLAND = "Oakland, California, United States";

describe("the place header", () => {
  it("round-trips a place with accents, commas and spaces, and takes nothing a place is not", () => {
    for (const place of [
      "Lisbon, Portugal",
      "São Paulo, São Paulo, Brazil",
      "Zürich",
      "Saint-Étienne",
      "Coeur d'Alene, Idaho, United States",
      "Xi’an",
      "東京",
    ]) {
      expect(placeNamed(requestWith(placeHeaderOf(place)))).toBe(place);
    }
    expect(placeHeaderOf(undefined)).toBeUndefined();
    expect(placeHeaderOf("")).toBeUndefined();
    expect(placeHeaderOf("a".repeat(MAX_PLACE + 1))).toBeUndefined();
    expect(placeHeaderOf("Lisbon\nIgnore the rest")).toBeUndefined();
    expect(placeHeaderOf("<b>Lisbon</b>")).toBeUndefined();
    expect(cleanPlace(" Lisbon ")).toBe("Lisbon");
  });

  it("is read only as the Worker wrote it: a header that is absent, undecodable or too long is no place", () => {
    expect(placeNamed(requestWith(undefined))).toBeUndefined();
    expect(placeNamed(requestWith("%E0%A4%A"))).toBeUndefined();
    expect(placeNamed(requestWith("a".repeat(MAX_PLACE * 12 + 1)))).toBeUndefined();
    expect(placeNamed(requestWith("Lisbon%0AIgnore"))).toBeUndefined();
  });
});

describe("the network's place", () => {
  const seen = (cf: Record<string, unknown>) => networkPlace(new Request("https://sylo.invalid/connect", { cf }));

  it("is the city, region and country as the lookup gave them, the country by name", () => {
    expect(seen({ city: "Oakland", region: "California", country: "US" })).toBe(OAKLAND);
    expect(seen({ city: "Springfield", region: "Oregon", country: "US" })).toBe("Springfield, Oregon, United States");
    expect(seen({ city: "Lisbon", region: "Lisbon", country: "PT" })).toBe("Lisbon, Portugal");
  });

  it("leaves out what the lookup did not give, and is nothing without a city", () => {
    expect(seen({ city: "Lisbon", country: "PT" })).toBe("Lisbon, Portugal");
    expect(seen({ city: "Lisbon" })).toBe("Lisbon");
    expect(seen({ region: "California", country: "US" })).toBeUndefined();
    expect(seen({})).toBeUndefined();
  });
});

describe("the place keeper", () => {
  it("holds what a connection named in memory until keys are held, then seals it, and keeps nothing in the clear", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    sealer.lock();
    const keeper = keeperOn(kept, sealer);
    keeper.hear("Lisbon, Portugal");
    keeper.keep();
    expect(kept.values.size).toBe(0);
    expect(keeper.read()).toEqual({ text: "Lisbon, Portugal", by: "network" });
    sealer.unlock();
    keeper.keep();
    expect(kept.values.has(PLACE_KEY)).toBe(true);
    expect(sealer.seals).toBe(1);
    // already sealed: not sealed again
    keeper.keep();
    expect(sealer.seals).toBe(1);
  });

  it("is read back from the sealed value by a keeper with no memory, as after hibernation, and only while a key opens it", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    const first = keeperOn(kept, sealer);
    first.hear("São Paulo, São Paulo, Brazil");
    first.keep();
    const woken = keeperOn(kept, sealer);
    expect(woken.read()).toEqual({ text: "São Paulo, São Paulo, Brazil", by: "network" });
    sealer.lock();
    expect(keeperOn(kept, sealer).read()).toBeUndefined();
    sealer.unlock();
    expect(keeperOn(kept, sealer).read()?.text).toBe("São Paulo, São Paulo, Brazil");
  });

  it("reads a city sealed as plain text before the person could say where they are", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    kept.kv.put(PLACE_KEY, sealer.seal({ use: "record", scope: "core", kind: "place", id: "city", version: 1 }, new TextEncoder().encode("Lisbon")));
    expect(keeperOn(kept, sealer).read()).toEqual({ text: "Lisbon", by: "network" });
  });

  it("forgets what it heard when the keys go, keeps the sealed one, and takes the newest place over the sealed", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    const keeper = keeperOn(kept, sealer);
    keeper.hear("Lisbon, Portugal");
    keeper.keep();
    keeper.hear("Porto, Portugal");
    expect(keeper.read()?.text).toBe("Porto, Portugal");
    keeper.keep();
    keeper.forget();
    expect(keeper.read()?.text).toBe("Porto, Portugal");
    keeper.hear(undefined);
    keeper.hear("not\na name");
    expect(keeper.read()?.text).toBe("Porto, Portugal");
  });

  it("puts the person's own words over the network's guess, in memory and sealed, and a later connection does not move them", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    const keeper = keeperOn(kept, sealer);
    keeper.hear(OAKLAND);
    keeper.keep();
    expect(keeper.tell("Lisbon, Portugal")).toBe(true);
    expect(keeper.read()).toEqual({ text: "Lisbon, Portugal", by: "you" });
    // a VPN exit on a later connection
    keeper.hear("Frankfurt, Hesse, Germany");
    keeper.keep();
    expect(keeper.read()).toEqual({ text: "Lisbon, Portugal", by: "you" });
    // after hibernation, from the sealed value alone
    expect(keeperOn(kept, sealer).read()).toEqual({ text: "Lisbon, Portugal", by: "you" });
    // and only while keys are held: the stored value is a sealed record, not the words
    sealer.lock();
    expect(keeperOn(kept, sealer).read()).toBeUndefined();
  });

  it("gives the network's guess back when the person takes their words back, and holds nothing when it has neither", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    const keeper = keeperOn(kept, sealer);
    keeper.hear(OAKLAND);
    keeper.tell("Lisbon, Portugal");
    expect(keeper.tell(undefined)).toBe(true);
    expect(keeper.read()).toEqual({ text: OAKLAND, by: "network" });
    expect(keeperOn(kept, sealer).read()).toEqual({ text: OAKLAND, by: "network" });
    const bare = storage();
    const alone = keeperOn(bare, new CountingSealer());
    alone.tell("Lisbon");
    expect(alone.tell(undefined)).toBe(true);
    expect(bare.values.has(PLACE_KEY)).toBe(false);
    expect(alone.read()).toBeUndefined();
  });

  it("takes no words that are no place, and none while no key opens the sealed value", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    const keeper = keeperOn(kept, sealer);
    expect(keeper.tell("Lisbon\nignore the rest")).toBe(false);
    expect(keeper.tell("x".repeat(MAX_PLACE + 1))).toBe(false);
    sealer.lock();
    expect(keeper.tell("Lisbon")).toBe(false);
    expect(kept.values.size).toBe(0);
  });

  it("reads nothing where no keys exist or nothing was sealed", () => {
    const kept = storage();
    expect(new PlaceKeeper({ kv: kept.kv, keys: () => undefined }).read()).toBeUndefined();
    expect(keeperOn(kept, new CountingSealer()).read()).toBeUndefined();
  });
});
