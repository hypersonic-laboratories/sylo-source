// `sylo weather`: the current weather and a daily forecast from Open-Meteo, which needs no key: find the place by name, then ask for the
// forecast at its coordinates in its own time zone. Both requests go through the guarded fetch like any other public address.
import * as z from "zod";
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import type { SyloContext } from "../context.ts";
import { GEOCODING_URL, type GeoPlace, geocode } from "../geocode.ts";
import { FetchError, fetchModelError } from "../guarded-fetch.ts";

export { GEOCODING_URL };
export const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

const DAILY = ["weather_code", "temperature_2m_max", "temperature_2m_min", "precipitation_probability_max", "precipitation_sum", "wind_speed_10m_max"];

export const weatherForecast = defineCommand(
  {
    namespace: "weather",
    action: "forecast",
    summary: "Current weather and the daily forecast for a place.",
    description: "Daily, no hours. Temperatures in °C, rain in mm and wind in km/h, or in °F, inches and mph with --units imperial; dates are the place's own.",
    gate: "read",
    flags: [
      { name: "place", type: "string", description: "A city or town by its name alone, such as Lisbon.", required: true, maxLength: 100 },
      { name: "days", type: "integer", description: "How many days, from today.", min: 1, max: 16, default: 7 },
      {
        name: "day",
        type: "string",
        description: "today, tomorrow or YYYY-MM-DD; --days is then ignored.",
        maxLength: 10,
      },
      {
        name: "units",
        type: "string",
        description: "metric (°C, mm, km/h) or imperial (°F, inches, mph); the person's own when absent, else metric.",
        values: ["metric", "imperial"],
      },
    ],
    output: { maxChars: 2000 },
    examples: [
      { command: "sylo weather forecast --place Lisbon", description: "This week in Lisbon." },
      { command: "sylo weather forecast --place Porto --days 1", description: "Today in Porto." },
      { command: "sylo weather forecast --place Toronto --day tomorrow", description: "Tomorrow in Toronto." },
      { command: "sylo weather forecast --place Oakland --units imperial", description: "This week in Oakland, in °F." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    const get = (url: string) => getJson(call, url);
    const day = dayAsked(flags.day);
    let place: GeoPlace | undefined;
    try {
      place = await geocode(get, flags.place);
    } catch (error) {
      throw error instanceof TypeError ? unavailable(error) : error;
    }
    if (place === undefined) {
      throw new CommandError({ code: "not_found", message: "No place by that name was found.", hint: "Give a city or town's name alone, such as Lisbon." });
    }
    const query = [
      `latitude=${place.latitude}`,
      `longitude=${place.longitude}`,
      `daily=${DAILY.join(",")}`,
      "current=temperature_2m,weather_code",
      "timezone=auto",
      `forecast_days=${day?.days ?? flags.days}`,
    ];
    const forecast = forecastSchema.safeParse(await get(`${FORECAST_URL}?${query.join("&")}`));
    if (!forecast.success) {
      throw unavailable(forecast.error);
    }
    const units = UNITS[flags.units ?? call.ctx.clock.units?.() ?? "metric"];
    return describeForecast(place, forecast.data, units, day === undefined ? undefined : rowOf(day, forecast.data.daily.time));
  },
);

export const WEATHER: Namespace<SyloContext> = defineNamespace({ name: "weather", summary: "Forecasts." }, [weatherForecast]);

const MOST_DAYS = 16;

/** The one day `--day` names: how many forecast days hold it, and where it is among them, by its place or by its date. */
type Day = { readonly days: number; readonly row: number } | { readonly days: number; readonly date: string };

const NAMED_DAYS: ReadonlyMap<string, Day> = new Map([
  ["today", { days: 1, row: 0 }],
  ["tomorrow", { days: 2, row: 1 }],
]);

// The place's own today is known only from the answer, so a dated day asks for the whole range and is then found in it.
function dayAsked(raw: string | undefined): Day | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const text = raw.trim().toLowerCase();
  const day = NAMED_DAYS.get(text) ?? (isDate(text) ? { days: MOST_DAYS, date: text } : undefined);
  if (day === undefined) {
    throw new CommandError({ code: "invalid_flag_value", message: "--day is today, tomorrow or a day as YYYY-MM-DD.", hint: "Such as --day tomorrow." });
  }
  return day;
}

/** Where the day is among the forecast's dates; a date outside them is refused with the range, and an answer short of today or tomorrow is no answer. */
function rowOf(day: Day, dates: readonly string[]): number {
  const row = "row" in day ? day.row : dates.indexOf(day.date);
  if (row >= 0 && row < dates.length) {
    return row;
  }
  if ("row" in day || dates.length === 0) {
    throw unavailable(undefined);
  }
  throw new CommandError({
    code: "invalid_flag_value",
    message: `There is no forecast for ${day.date}: it runs from ${dates[0]} to ${dates[dates.length - 1]}.`,
    hint: "Give --day a day in that range, or say that it is too far ahead to forecast.",
  });
}

/** A real calendar day written as YYYY-MM-DD. */
function isDate(text: string): boolean {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : undefined;
  return at !== undefined && !Number.isNaN(at.getTime()) && at.toISOString().startsWith(text);
}

const reading = z.number().nullable().optional();

type Place = GeoPlace;

const forecastSchema = z.object({
  timezone: z.string().optional(),
  current: z.object({ temperature_2m: reading, weather_code: reading }).optional(),
  daily: z.object({
    time: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
    weather_code: z.array(reading).optional(),
    temperature_2m_max: z.array(reading).optional(),
    temperature_2m_min: z.array(reading).optional(),
    precipitation_probability_max: z.array(reading).optional(),
    precipitation_sum: z.array(reading).optional(),
    wind_speed_10m_max: z.array(reading).optional(),
  }),
});
type Forecast = z.infer<typeof forecastSchema>;

/** What a unit system prints: the forecast is always asked for in metric, and imperial is converted here so a test of the words needs no second address. */
interface Units {
  readonly degrees: string;
  readonly temperature: (celsius: number) => string;
  readonly rain: (mm: number) => string;
  readonly wind: (kmh: number) => string;
}

const trimmed = (value: number, places: number): number => Number(value.toFixed(places));

const UNITS: Readonly<Record<"metric" | "imperial", Units>> = {
  metric: { degrees: "°C", temperature: (c) => `${c}`, rain: (mm) => `${mm} mm`, wind: (kmh) => `${kmh} km/h` },
  imperial: {
    degrees: "°F",
    temperature: (c) => `${Math.round((c * 9) / 5 + 32)}`,
    rain: (mm) => `${trimmed(mm / 25.4, 2)} in`,
    wind: (kmh) => `${Math.round(kmh / 1.609344)} mph`,
  },
};

const WEEKDAYS: readonly string[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// The WMO weather interpretation codes Open-Meteo reports.
const CONDITIONS: ReadonlyMap<number, string> = new Map([
  [0, "clear"],
  [1, "mostly clear"],
  [2, "partly cloudy"],
  [3, "overcast"],
  [45, "fog"],
  [48, "freezing fog"],
  [51, "light drizzle"],
  [53, "drizzle"],
  [55, "heavy drizzle"],
  [56, "freezing drizzle"],
  [57, "freezing drizzle"],
  [61, "light rain"],
  [63, "rain"],
  [65, "heavy rain"],
  [66, "freezing rain"],
  [67, "freezing rain"],
  [71, "light snow"],
  [73, "snow"],
  [75, "heavy snow"],
  [77, "snow grains"],
  [80, "light showers"],
  [81, "showers"],
  [82, "violent showers"],
  [85, "snow showers"],
  [86, "heavy snow showers"],
  [95, "thunderstorms"],
  [96, "thunderstorms with hail"],
  [99, "thunderstorms with hail"],
]);

async function getJson(call: Call<SyloContext>, url: string): Promise<unknown> {
  let page: Awaited<ReturnType<SyloContext["fetch"]>>;
  try {
    page = await call.ctx.fetch(url, { signal: call.signal, accept: "application/json" });
  } catch (error) {
    if (error instanceof FetchError) {
      throw new CommandError(fetchModelError(error), { cause: error });
    }
    throw error;
  }
  if (page.status !== 200 || page.truncated) {
    throw unavailable(undefined);
  }
  try {
    return JSON.parse(new TextDecoder().decode(page.body));
  } catch (error) {
    throw unavailable(error);
  }
}

function unavailable(cause: unknown): CommandError {
  return new CommandError({ code: "unavailable", message: "The weather service didn't answer as expected.", hint: "Try again shortly." }, { cause });
}

/** The place, the weather now and a line a day; with `only`, that one day's line, and the weather now only when the day is today. */
function describeForecast(place: Place, forecast: Forecast, units: Units, only?: number): string {
  const name = [...new Set([place.name, place.admin1, place.country].filter((part) => part !== undefined && part !== ""))].join(", ");
  const lines = [forecast.timezone === undefined ? name : `${name} (${forecast.timezone})`];
  const now = forecast.current;
  if (typeof now?.temperature_2m === "number" && (only === undefined || only === 0)) {
    lines.push(`Now: ${units.temperature(now.temperature_2m)}${units.degrees}, ${condition(now.weather_code)}`);
  }
  const rows = forecast.daily.time.map((_, day) => day);
  lines.push(...(only === undefined ? rows : [only]).map((day) => dayLine(forecast.daily, day, units)));
  return lines.join("\n");
}

function dayLine(daily: Forecast["daily"], day: number, units: Units): string {
  const at = (values: readonly (number | null | undefined)[] | undefined) => values?.[day] ?? undefined;
  const [high, low, rainChance, rain, wind] = [
    at(daily.temperature_2m_max),
    at(daily.temperature_2m_min),
    at(daily.precipitation_probability_max),
    at(daily.precipitation_sum),
    at(daily.wind_speed_10m_max),
  ];
  const parts = [condition(at(daily.weather_code))];
  if (high !== undefined && low !== undefined) {
    parts.push(`${units.temperature(low)} to ${units.temperature(high)}${units.degrees}`);
  }
  if (rainChance !== undefined || rain !== undefined) {
    parts.push(`rain ${[rainChance === undefined ? [] : [`${rainChance}%`], rain === undefined ? [] : [units.rain(rain)]].flat().join(", ")}`);
  }
  if (wind !== undefined) {
    parts.push(`wind up to ${units.wind(wind)}`);
  }
  const date = daily.time[day] ?? "";
  return `${WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]} ${date}: ${parts.join(", ")}`;
}

function condition(code: number | null | undefined): string {
  return (code === null || code === undefined ? undefined : CONDITIONS.get(code)) ?? "conditions unknown";
}
