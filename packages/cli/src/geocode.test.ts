import { describe, expect, test } from "vitest";
import { geocode } from "./geocode.ts";

const LISBON = { name: "Lisbon", latitude: 38.7, longitude: -9.1, country: "Portugal", country_code: "PT" };
const MOZAMBIQUE = { name: "Lisboa", latitude: -25.9, longitude: 32.6, country: "Mozambique", country_code: "MZ" };
const NEW_YORK = { name: "New York", latitude: 40.7, longitude: -74, admin1: "New York", country: "United States", country_code: "US" };
const NEW_YORK_ARGENTINA = { name: "New York", latitude: -34, longitude: -58, admin1: "Buenos Aires", country: "Argentina", country_code: "AR" };

/** A geocoder that knows one city's results, whatever the case of the name asked, and records the asks. */
function geocoder(city: string, results: unknown[] = []) {
  const asked: string[] = [];
  const get = async (url: string) => {
    const query = new URL(url).searchParams;
    asked.push(`${query.get("name")}#${query.get("count")}`);
    return { results: query.get("name")?.toLowerCase() === city.toLowerCase() ? results : undefined };
  };
  return { get, asked };
}

describe("geocode", () => {
  test("a place named in its own language is found by its city and country", async () => {
    const { get, asked } = geocoder("Lisboa", [MOZAMBIQUE, LISBON]);
    expect(await geocode(get, "Lisboa, Portugal")).toMatchObject({ name: "Lisbon", country: "Portugal" });
    expect(asked).toEqual(["Lisboa, Portugal#1", "Lisboa#10"]);
    expect(await geocode(geocoder("Lisboa", [MOZAMBIQUE, LISBON]).get, "Lisboa, PT")).toMatchObject({ name: "Lisbon" });
    expect(await geocode(geocoder("Lisboa", [MOZAMBIQUE, LISBON]).get, "lisboa, PORTUGAL")).toMatchObject({ name: "Lisbon" });
  });

  test("a bare name is left to the geocoder, as before", async () => {
    const { get, asked } = geocoder("Lisboa", [MOZAMBIQUE]);
    expect(await geocode(get, "Lisboa")).toMatchObject({ country: "Mozambique" });
    expect(asked).toEqual(["Lisboa#1"]);
  });

  test("a state between the city and the country picks its place", async () => {
    expect(await geocode(geocoder("New York", [NEW_YORK_ARGENTINA, NEW_YORK]).get, "New York, New York, United States")).toMatchObject({
      admin1: "New York",
      country: "United States",
    });
    expect(await geocode(geocoder("New York", [NEW_YORK_ARGENTINA, NEW_YORK]).get, "New York, NY, United States")).toMatchObject({
      admin1: "New York",
      country: "United States",
    });
  });

  test("accents are ignored in the country", async () => {
    const { get } = geocoder("Moscou", [{ name: "Moscow", latitude: 55.7, longitude: 37.6, country: "Rússia" }]);
    expect(await geocode(get, "Moscou, Russia")).toMatchObject({ name: "Moscow" });
  });

  test("none when no result is in the named country", async () => {
    const { get } = geocoder("Lisboa", [MOZAMBIQUE]);
    expect(await geocode(get, "Lisboa, Portugal")).toBeUndefined();
    expect(await geocode(geocoder("").get, "Nowhere, Atlantis")).toBeUndefined();
  });
});
