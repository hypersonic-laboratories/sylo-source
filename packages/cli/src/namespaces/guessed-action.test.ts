// A word the model writes where a one-action namespace's action belongs, and `sylo <namespace> help`: slips the Dec 1 daily bench refused with the
// wrong problem named (`--place is given 2 times`) or as no action at all, each retry a step.
import { describe, expect, test } from "vitest";
import type { Web } from "../testing.ts";
import { COMMAND_LINE, session } from "./session.fixture.ts";
import { FORECAST_URL, GEOCODING_URL } from "./weather.ts";

const LISBON = { name: "Lisbon", latitude: 38.71667, longitude: -9.13333, admin1: "Lisbon", country: "Portugal", timezone: "Europe/Lisbon" };
const GEOCODE_LISBON = `${GEOCODING_URL}?name=Lisbon&count=1&language=en&format=json`;
const FORECAST_LISBON =
  `${FORECAST_URL}?latitude=38.71667&longitude=-9.13333` +
  "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max" +
  "&current=temperature_2m,weather_code&timezone=auto&forecast_days=1";
const FORECAST = {
  timezone: "Europe/Lisbon",
  current: { temperature_2m: 19.4, weather_code: 2 },
  daily: {
    time: ["2026-10-06"],
    weather_code: [61],
    temperature_2m_max: [22.1],
    temperature_2m_min: [15.3],
    precipitation_probability_max: [70],
    precipitation_sum: [3.2],
    wind_speed_10m_max: [24.5],
  },
};
const json = (value: unknown) => ({ contentType: "application/json", body: JSON.stringify(value) });
const BERLIN_NOW = "2026-10-06T14:00:00+02:00 (Europe/Berlin)\nTuesday, 6 October 2026, 14:00";

// Breaks if a one-action namespace goes back to reading the guessed word as the main flag's value when the line gives that flag too.
describe("a guessed action word in a one-action namespace, with the main flag given", () => {
  test("runs a read action without the word: sylo weather now --place is the forecast", async () => {
    const web: Web = [
      [GEOCODE_LISBON, json({ results: [LISBON] })],
      [FORECAST_LISBON, json(FORECAST)],
    ];
    const run = session({ web });
    expect(await run.run("sylo weather now --place Lisbon --days 1")).toBe(
      [
        "Lisbon, Portugal (Europe/Lisbon)",
        "Now: 19.4°C, partly cloudy",
        "Tue 2026-10-06: light rain, 15.3 to 22.1°C, rain 70%, 3.2 mm, wind up to 24.5 km/h",
      ].join("\n"),
    );
    expect(run.fetched).toEqual([GEOCODE_LISBON, FORECAST_LISBON]);
  });

  test("and sylo time zone --zone is the time there", async () => {
    expect(await session().run("sylo time zone --zone Europe/Berlin")).toBe(BERLIN_NOW);
  });

  test("names it as the action it runs, for the steps and the loop's checks", () => {
    expect(COMMAND_LINE.canonical("sylo weather now --place Lisbon")).toBe("sylo weather forecast --place Lisbon");
    expect(COMMAND_LINE.canonical("sylo time zone --zone Europe/Berlin")).toBe("sylo time now --zone Europe/Berlin");
  });

  test("never runs a write with the word dropped: it is an action the namespace doesn't have, with the usage", async () => {
    const text = await session().run("sylo image draw --prompt 'a cat'");
    expect(text).toMatch(/^error unknown_action: sylo image has no action named draw\.\nhint: Usage: sylo image make --prompt <text>/u);
    expect(COMMAND_LINE.canonical("sylo image draw --prompt 'a cat'")).toBe("sylo image draw --prompt 'a cat'");
  });

  // Review 1: breaks if a guessed word that is quoted words, not one name, runs (its canonical line then named no action), or if a single quoted
  // name runs under a line that doesn't name the action.
  test("only one plain word is dropped: quoted words are an action the namespace doesn't have, and the line names what runs", async () => {
    const text = await session().run('sylo time "in berlin" --zone Europe/Berlin');
    expect(text).toMatch(/^error unknown_action: sylo time has no action of that name\.\nhint: Usage: sylo time now/u);
    expect(COMMAND_LINE.canonical('sylo time "in berlin" --zone Europe/Berlin')).toBe('sylo time "in berlin" --zone Europe/Berlin');
    expect(await session().run("sylo time 'zone' --zone Europe/Berlin")).toBe(BERLIN_NOW);
    expect(COMMAND_LINE.canonical("sylo time 'zone' --zone Europe/Berlin")).toBe("sylo time now --zone Europe/Berlin");
  });

  // Rails, true before and after: a bare word with its flag not given is still the value.
  test("rails: a bare value with no flag given is still the value", async () => {
    expect(COMMAND_LINE.canonical("sylo weather Lisbon")).toBe("sylo weather forecast Lisbon");
    expect(await session().run("sylo time --zone Europe/Berlin")).toBe(BERLIN_NOW);
  });
});

// Breaks if `sylo <namespace> help` stops reading as `sylo help <namespace>`.
describe("sylo <namespace> help", () => {
  test("prints the namespace's page, and an action's manual after it", async () => {
    expect(await session().run("sylo weather help")).toBe(
      [
        "sylo weather: Forecasts.",
        "",
        "Actions:",
        "  forecast [read]: Current weather and the daily forecast for a place.",
        "    sylo weather forecast --place <text> [--days <n>] [--day <text>] [--units <metric|imperial>]",
        "",
        "sylo help weather <action> prints an action's manual.",
      ].join("\n"),
    );
    expect(await session().run("sylo weather help forecast")).toMatch(/^sylo weather forecast: Current weather and the daily forecast for a place\.\n/u);
  });

  test("leaves a namespace that has an action named help to run it", async () => {
    expect(await session().run("sylo app help")).not.toMatch(/^sylo app: /u);
  });
});
