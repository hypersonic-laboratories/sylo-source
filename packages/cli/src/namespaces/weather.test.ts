import { describe, expect, test } from "vitest";
import type { Web } from "../testing.ts";
import { session } from "./session.fixture.ts";
import { FORECAST_URL, GEOCODING_URL } from "./weather.ts";

const LISBON = { name: "Lisbon", latitude: 38.71667, longitude: -9.13333, admin1: "Lisbon", country: "Portugal", timezone: "Europe/Lisbon" };

const GEOCODE_LISBON = `${GEOCODING_URL}?name=Lisbon&count=1&language=en&format=json`;
const FORECAST_LISBON =
  `${FORECAST_URL}?latitude=38.71667&longitude=-9.13333` +
  "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max" +
  "&current=temperature_2m,weather_code&timezone=auto&forecast_days=2";

const FORECAST = {
  timezone: "Europe/Lisbon",
  current: { temperature_2m: 19.4, weather_code: 2 },
  daily: {
    time: ["2026-10-06", "2026-10-07"],
    weather_code: [61, null],
    temperature_2m_max: [22.1, 21],
    temperature_2m_min: [15.3, 14.8],
    precipitation_probability_max: [70, null],
    precipitation_sum: [3.2, null],
    wind_speed_10m_max: [24.5, 18],
  },
};

const TORONTO = { name: "Toronto", latitude: 43.70643, longitude: -79.39864, admin1: "Ontario", country: "Canada", country_code: "CA" };
const GEOCODE_TORONTO = `${GEOCODING_URL}?name=Toronto%2C%20Ontario&count=1&language=en&format=json`;

const json = (value: unknown) => ({ contentType: "application/json", body: JSON.stringify(value) });

describe("sylo weather forecast", () => {
  test("finds the place, then gives the weather now and each day", async () => {
    const web: Web = [
      [GEOCODE_LISBON, json({ results: [LISBON] })],
      [FORECAST_LISBON, json(FORECAST)],
    ];
    const run = session({ web });
    expect(await run.run("sylo weather forecast --place Lisbon --days 2")).toBe(
      [
        "Lisbon, Portugal (Europe/Lisbon)",
        "Now: 19.4°C, partly cloudy",
        "Tue 2026-10-06: light rain, 15.3 to 22.1°C, rain 70%, 3.2 mm, wind up to 24.5 km/h",
        "Wed 2026-10-07: conditions unknown, 14.8 to 21°C, wind up to 18 km/h",
      ].join("\n"),
    );
    expect(run.fetched).toEqual([GEOCODE_LISBON, FORECAST_LISBON]);
  });

  test("--units imperial gives °F, inches and mph from the same metric answer, and shows the units", async () => {
    const web: Web = [
      [GEOCODE_LISBON, json({ results: [LISBON] })],
      [FORECAST_LISBON, json(FORECAST)],
    ];
    const run = session({ web });
    expect(await run.run("sylo weather forecast --place Lisbon --days 2 --units imperial")).toBe(
      [
        "Lisbon, Portugal (Europe/Lisbon)",
        "Now: 67°F, partly cloudy",
        "Tue 2026-10-06: light rain, 60 to 72°F, rain 70%, 0.13 in, wind up to 15 mph",
        "Wed 2026-10-07: conditions unknown, 59 to 70°F, wind up to 11 mph",
      ].join("\n"),
    );
    expect(run.fetched).toEqual([GEOCODE_LISBON, FORECAST_LISBON]);
  });

  test("the units default to the person's own, an explicit flag wins, and metric is the last resort", async () => {
    const web: Web = [
      [GEOCODE_LISBON, json({ results: [LISBON] })],
      [FORECAST_LISBON, json(FORECAST)],
    ];
    const line = "sylo weather forecast --place Lisbon --days 2";
    expect(await session({ web, units: "imperial" }).run(line)).toContain("Now: 67°F, partly cloudy");
    expect(await session({ web, units: "imperial" }).run(`${line} --units metric`)).toContain("Now: 19.4°C, partly cloudy");
    expect(await session({ web, units: "metric" }).run(`${line} --units imperial`)).toContain("Now: 67°F, partly cloudy");
    expect(await session({ web, units: "metric" }).run(line)).toContain("Now: 19.4°C, partly cloudy");
    expect(await session({ web }).run(line)).toContain("Now: 19.4°C, partly cloudy");
  });

  test("a unit system it doesn't know is refused", async () => {
    expect(await session().run("sylo weather forecast --place Lisbon --units kelvin")).toMatch(/^error invalid_flag_value:/);
  });

  test("encodes the place's name in the address", async () => {
    const run = session();
    await run.run('sylo weather forecast --place "São Paulo & co"');
    expect(run.fetched).toEqual([`${GEOCODING_URL}?name=S%C3%A3o%20Paulo%20%26%20co&count=1&language=en&format=json`]);
  });

  test("says when no place has that name", async () => {
    const run = session({ web: [[GEOCODE_LISBON, json({})]] });
    expect(await run.run("sylo weather forecast --place Lisbon")).toBe(
      "error not_found: No place by that name was found.\nhint: Give a city or town's name alone, such as Lisbon.",
    );
  });

  describe("--day", () => {
    const forecastToronto = (days: number) =>
      `${FORECAST_URL}?latitude=43.70643&longitude=-79.39864` +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max" +
      `&current=temperature_2m,weather_code&timezone=auto&forecast_days=${days}`;
    const answer = (days: number) => ({
      timezone: "America/Toronto",
      current: { temperature_2m: 3, weather_code: 3 },
      daily: {
        time: Array.from({ length: days }, (_, day) => new Date(Date.UTC(2026, 10, 26 + day)).toISOString().slice(0, 10)),
        weather_code: Array.from({ length: days }, (_, day) => (day === 1 ? 71 : 3)),
        temperature_2m_max: Array.from({ length: days }, (_, day) => 4 - day),
        temperature_2m_min: Array.from({ length: days }, (_, day) => -1 - day),
      },
    });
    const web = (days: number): Web => [
      [GEOCODE_TORONTO, json({ results: [TORONTO] })],
      [forecastToronto(days), json(answer(days))],
    ];
    const line = 'sylo weather forecast --place "Toronto, Ontario"';

    test("today is the first day alone, with the weather now", async () => {
      const run = session({ web: web(1) });
      expect(await run.run(`${line} --day today`)).toBe(
        ["Toronto, Ontario, Canada (America/Toronto)", "Now: 3°C, overcast", "Thu 2026-11-26: overcast, -1 to 4°C"].join("\n"),
      );
      expect(run.fetched).toEqual([GEOCODE_TORONTO, forecastToronto(1)]);
    });

    test("tomorrow is the second day alone, a city with its province is found, and --days beside it is ignored", async () => {
      const tomorrow = ["Toronto, Ontario, Canada (America/Toronto)", "Fri 2026-11-27: light snow, -2 to 3°C"].join("\n");
      expect(await session({ web: web(2) }).run(`${line} --day tomorrow`)).toBe(tomorrow);
      expect(await session({ web: web(2) }).run(`${line} --day Tomorrow --days 5`)).toBe(tomorrow);
    });

    test("a date is found in the whole range", async () => {
      const run = session({ web: web(16) });
      expect(await run.run(`${line} --day 2026-12-01`)).toBe(["Toronto, Ontario, Canada (America/Toronto)", "Tue 2026-12-01: overcast, -6 to -1°C"].join("\n"));
      expect(run.fetched).toEqual([GEOCODE_TORONTO, forecastToronto(16)]);
    });

    test("--date and --on are read as --day", async () => {
      const tomorrow = ["Toronto, Ontario, Canada (America/Toronto)", "Fri 2026-11-27: light snow, -2 to 3°C"].join("\n");
      expect(await session({ web: web(2) }).run(`${line} --date tomorrow`)).toBe(tomorrow);
      expect(await session({ web: web(16) }).run(`${line} --on 2026-11-27`)).toBe(tomorrow);
    });

    test.for(["morning", "2026-13-01", "2026-02-30", "27/11/2026"])("refuses %s before anything is asked", async (value) => {
      const run = session({ web: web(16) });
      expect(await run.run(`${line} --day ${value}`)).toBe(
        "error invalid_flag_value: --day is today, tomorrow or a day as YYYY-MM-DD.\nhint: Such as --day tomorrow.",
      );
      expect(run.fetched).toEqual([]);
    });

    test.for(["2026-12-12", "2026-11-25"])("says the range when %s is outside it", async (value) => {
      expect(await session({ web: web(16) }).run(`${line} --day ${value}`)).toBe(
        `error invalid_flag_value: There is no forecast for ${value}: it runs from 2026-11-26 to 2026-12-11.\n` +
          "hint: Give --day a day in that range, or say that it is too far ahead to forecast.",
      );
    });

    test("is unavailable when the answer is short of the day", async () => {
      const short: Web = [
        [GEOCODE_TORONTO, json({ results: [TORONTO] })],
        [forecastToronto(2), json(answer(1))],
      ];
      expect(await session({ web: short }).run(`${line} --day tomorrow`)).toMatch(/^error unavailable:/);
    });
  });

  test.for<[string, Web]>([
    ["the service fails", [[GEOCODE_LISBON, { status: 502 }]]],
    ["the answer isn't JSON", [[GEOCODE_LISBON, { contentType: "application/json", body: "<html>" }]]],
    ["the answer has the wrong shape", [[GEOCODE_LISBON, json({ results: [{ name: "Lisbon", latitude: "north" }] })]]],
    [
      "the forecast has the wrong shape",
      [
        [GEOCODE_LISBON, json({ results: [LISBON] })],
        [FORECAST_LISBON.replace("forecast_days=2", "forecast_days=7"), json({ daily: { time: ["yesterday"] } })],
      ],
    ],
  ])("is unavailable when %s", async ([, web]) => {
    expect(await session({ web }).run("sylo weather forecast --place Lisbon")).toBe(
      "error unavailable: The weather service didn't answer as expected.\nhint: Try again shortly.",
    );
  });
});
