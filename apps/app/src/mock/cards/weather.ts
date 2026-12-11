/**
 * The weather Sylo looks up (the `weather` card): a place and a few days, and one line on what it means
 * for you. On its own ("What's the weather in Lisbon this week?"), and inside the trip errand
 * (mock/scenarios.ts: "What do I need to sort out before the Lisbon trip?" ends with the trip's days).
 *
 *   weather          Lisbon this week: five days from today (the days follow the clock)
 *   weather-trip     Lisbon for the trip, Oct 12–15: an early look, said so
 *   weather-today    Toronto today: one day
 *
 * The forecast's numbers are the mock world's; the sources are real domains shown as letter discs
 * (ipma.pt, Portugal's weather service; weather.gc.ca, Canada's), never fetched by the phone.
 */
import { clockNow, dayAt, MINUTE, stamp } from "@/features/things/time";

import { ev, steps, stream } from "../build";
import type { Scenario } from "../events";
import type { CardRoute } from "./route";
import type { WeatherArtifact, WeatherDay } from "./types";

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WD_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Sky = Omit<WeatherDay, "day" | "date">;

/** Days from today, as people say them ("Today", "Mon"), with the given skies. */
function fromToday(skies: Sky[]): WeatherDay[] {
  const now = clockNow();
  return skies.map((sky, i) => {
    const d = new Date(dayAt(now, i, 12));
    return { day: i === 0 ? "Today" : WD[d.getDay()], date: `${MON[d.getMonth()]} ${d.getDate()}`, ...sky };
  });
}

/** Read a few minutes ago (the pod looked it up for this answer). */
const readJustNow = () => stamp(clockNow() - 23 * MINUTE);

// ───────────────────────────────────────── Lisbon this week

export const WEATHER_PROMPT = "What’s the weather in Lisbon this week?";

const WEEK: Sky[] = [
  { condition: "clear", words: "Sunny", high: 24, low: 16, rain: 0 },
  { condition: "partly", words: "Partly cloudy", high: 23, low: 16, rain: 10 },
  { condition: "clear", words: "Sunny", high: 25, low: 17, rain: 0 },
  { condition: "showers", words: "Showers in the afternoon", high: 21, low: 16, rain: 70 },
  { condition: "partly", words: "Clouds clearing", high: 22, low: 15, rain: 20 },
];

/** The wet day's name in a sentence ("Wednesday"), from the clock. */
const wetDay = () => WD_LONG[new Date(dayAt(clockNow(), 3, 12)).getDay()];

export function weekForecast(): WeatherArtifact {
  return {
    id: "weather-lisbon-week",
    kind: "weather",
    place: "Lisbon",
    span: "This week",
    unit: "C",
    days: fromToday(WEEK),
    advice: `${wetDay()}’s the wet one: take an umbrella if you’re out that afternoon.`,
    source: { domain: "ipma.pt" },
    updated: readJustNow(),
  };
}

export function weatherScenario(prompt = WEATHER_PROMPT): Scenario {
  const ledger = steps(1000, [
    { id: "forecast", label: "Reading the forecast on ipma.pt", kind: "search", site: { domain: "ipma.pt" }, actions: ["Lisbon, the next 5 days"], ms: 2400 },
  ]);
  const text = stream(
    ledger.end + 300,
    `Warm and mostly dry in Lisbon this week, 21° to 25° by day. ${wetDay()} is the exception, with showers likely in the afternoon.`,
    81,
  );
  return {
    id: "weather",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ...text.events,
      ev(text.end + 250, { type: "artifact", artifact: weekForecast() }),
      ev(text.end + 400, { type: "turn.completed" }),
    ],
  };
}

// ───────────────────────────────────────── Lisbon for the trip (Oct 12–15): an early look

/** The trip's days; the trip errand (mock/scenarios.ts, "before the Lisbon trip") ends with these. */
export const TRIP_FORECAST: WeatherArtifact = {
  id: "weather-lisbon-trip",
  kind: "weather",
  place: "Lisbon",
  span: "Your trip, Oct 12–15",
  unit: "C",
  days: [
    { day: "Mon", date: "Oct 12", condition: "partly", words: "Partly cloudy", high: 23, low: 16, rain: 10 },
    { day: "Tue", date: "Oct 13", condition: "clear", words: "Sunny", high: 24, low: 15, rain: 0 },
    { day: "Wed", date: "Oct 14", condition: "clear", words: "Sunny", high: 23, low: 16, rain: 5 },
    { day: "Thu", date: "Oct 15", condition: "showers", words: "Showers, then sun", high: 20, low: 15, rain: 60 },
  ],
  advice: "Pack a light jacket for the evenings, and an umbrella for Thursday.",
  source: { domain: "ipma.pt" },
  updated: "9:12 AM",
  early: true,
};

export function tripWeatherScenario(prompt = "What’s the weather going to be like on my Lisbon trip?"): Scenario {
  const ledger = steps(1000, [
    { id: "trip", label: "Reading your Lisbon trip", kind: "memory", actions: ["Oct 12–15"], ms: 2200 },
    { id: "forecast", label: "Reading the forecast on ipma.pt", kind: "search", site: { domain: "ipma.pt" }, actions: ["Lisbon, Oct 12–15"], ms: 2400 },
  ]);
  const text = stream(
    ledger.end + 300,
    "Mostly sunny for your trip, about 23° by day and 15° at night, with showers likely on Thursday. It’s still early, so I’ll look again the day before you fly.",
    83,
  );
  return {
    id: "weather-trip",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ...text.events,
      ev(text.end + 250, { type: "artifact", artifact: { ...TRIP_FORECAST, updated: readJustNow() } }),
      ev(text.end + 400, { type: "turn.completed" }),
    ],
  };
}

// ───────────────────────────────────────── Toronto today: one day

export function todayForecast(): WeatherArtifact {
  return {
    id: "weather-toronto-today",
    kind: "weather",
    place: "Toronto",
    span: "Today",
    unit: "C",
    days: fromToday([{ condition: "partly", words: "Cloudy morning, sun by noon", high: 14, low: 6, rain: 10 }]),
    advice: "Cool by evening: bring a jacket if you’re out after 6.",
    source: { domain: "weather.gc.ca" },
    updated: readJustNow(),
  };
}

export function todayWeatherScenario(prompt = "What’s the weather like today?"): Scenario {
  const ledger = steps(1000, [
    {
      id: "forecast",
      label: "Reading the forecast on weather.gc.ca",
      kind: "search",
      site: { domain: "weather.gc.ca" },
      actions: ["Toronto, today"],
      ms: 2200,
    },
  ]);
  const text = stream(ledger.end + 300, "A cloudy start, then sun by noon. It tops out at 14° and drops to 6° tonight.", 85);
  return {
    id: "weather-today",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ...text.events,
      ev(text.end + 250, { type: "artifact", artifact: todayForecast() }),
      ev(text.end + 400, { type: "turn.completed" }),
    ],
  };
}

const WEATHER = /\b(weather|forecast|rain|umbrella)\b/i;

export const ROUTES: CardRoute[] = [
  { test: (t) => WEATHER.test(t) && /\blisbon\b/i.test(t) && /\b(trip|oct(ober)?|next week)\b/i.test(t), build: (t) => tripWeatherScenario(t) },
  { test: (t) => WEATHER.test(t) && /\blisbon\b/i.test(t), build: (t) => weatherScenario(t) },
  { test: (t) => WEATHER.test(t), build: (t) => todayWeatherScenario(t) },
];

export const SCENARIOS: Record<string, () => Scenario> = {
  weather: () => weatherScenario(),
  "weather-trip": () => tripWeatherScenario(),
  "weather-today": () => todayWeatherScenario(),
};
