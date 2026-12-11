// The morning brief of the lab mode: the day's, the week's and the month's brief on one `Brief` card, drawn by code from a forecast and what the run read. The model
// writes only what it chooses (a theme, and the items it cites a source for); the weather, the hours, the places and the dates are code's and are never the model's
// words. An item is judged by the same gate as any entry of a look, and the person's own notes, to-dos and reminders are never items.

import { geocode } from "@sylo/cli/geocode";
import type { GuardedFetch } from "@sylo/cli/guarded-fetch";
import {
  BRIEF_KINDS,
  BRIEF_MOTIFS,
  BRIEF_PERIODS,
  type BriefCondition,
  type BriefKind,
  type BriefMotif,
  type BriefPeriod,
  type BriefSource,
  briefBlock,
  UI_FENCE,
  UI_LIMITS,
  type UiBrief,
  type UiBriefDate,
  type UiBriefDay,
  type UiBriefHour,
  type UiBriefItem,
  type UiBriefTheme,
} from "@sylo/protocol/client/ui";
import { type Entry, type Gate, idOf, isDay, itemWords, plainWords, slugOf, weekOf } from "./day-plan.ts";
import { type BriefWords, briefWords } from "./proactive-words.ts";

/** What the brief's input may hold, so the card is small however the input is written. */
export const BRIEF_LIMITS = Object.freeze({
  /** A place's name as the model gives it, only to look up a forecast (never shown). */
  place: 100,
  theme: 40,
  time: 16,
  title: 80,
  detail: 100,
  /** The most items looked at for one list, before the gate. */
  tried: 24,
});

// --- The forecast -----------------------------------------------------------------------------------------------------------------------

/** One hour of a forecast, as the weather service reports it. */
export interface ForecastHour {
  /** The hour of the day, 0 to 23, in the place's own zone. */
  readonly hour: number;
  readonly code: number;
  readonly temp: number;
  readonly precip: number;
}

export interface ForecastDay {
  /** YYYY-MM-DD, the place's own. */
  readonly date: string;
  readonly code: number;
  readonly high: number;
  readonly low: number;
  readonly precip: number;
  /** The strongest gust of the day, in km/h. */
  readonly gust: number;
}

/** A forecast as the host fetched it, in the person's units: the numbers a brief shows are these and no other. */
export interface BriefForecast {
  /** The place as the weather service names it. */
  readonly place: string;
  readonly unit: "F" | "C";
  readonly now: { readonly code: number; readonly temp: number; readonly night: boolean; readonly gust: number; readonly hour: number; readonly date: string };
  /** Every hour of the place's local day from now to its end. */
  readonly hours: readonly ForecastHour[];
  /** From the place's today, in order. */
  readonly days: readonly ForecastDay[];
}

const GUSTY = 50;

/** The sky a WMO weather code is drawn as: clear 0-1, partly 2, cloudy 3, fog 45-48, drizzle 51-57, rain 61-67, showers 80-82, snow 71-77 and 85-86, storm 95-99; a clear or cloudy sky with a strong gust is wind. */
export function conditionOf(code: number, gust = 0): BriefCondition {
  let condition: BriefCondition;
  if (code >= 95) {
    condition = "storm";
  } else if (code >= 85 || (code >= 71 && code <= 77)) {
    condition = "snow";
  } else if (code >= 80) {
    condition = "showers";
  } else if (code >= 61) {
    condition = "rain";
  } else if (code >= 51) {
    condition = "drizzle";
  } else if (code >= 45) {
    condition = "fog";
  } else if (code === 3) {
    condition = "cloudy";
  } else if (code === 2) {
    condition = "partly";
  } else {
    condition = "clear";
  }
  return gust >= GUSTY && (condition === "clear" || condition === "partly" || condition === "cloudy") ? "wind" : condition;
}

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const series = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** What the forecast query asks for. */
export const FORECAST_QUERY = {
  hourly: "temperature_2m,weather_code,precipitation_probability",
  daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_gusts_10m_max",
  current: "temperature_2m,weather_code,is_day,wind_gusts_10m",
  days: 8,
} as const;

/**
 * A forecast from the weather service's answer (its `current`, `hourly` and `daily` for `timezone=auto`), or none when it does not hold what a brief needs. `named` is the
 * place as the geocoder names it; temperatures are as the service gave them (the query asked for the person's unit).
 */
export function forecastOf(named: string, unit: "F" | "C", answer: unknown): BriefForecast | undefined {
  const root = record(answer);
  const current = record(root?.current);
  const at = typeof current?.time === "string" ? current.time : undefined;
  const [code, temp] = [num(current?.weather_code), num(current?.temperature_2m)];
  const date = at?.slice(0, 10) ?? "";
  const hour = Number(at?.slice(11, 13));
  if (current === undefined || code === undefined || temp === undefined || !isDay(date) || !Number.isInteger(hour)) {
    return undefined;
  }
  const days = daysOf(record(root?.daily));
  if (days[0]?.date !== date) {
    return undefined;
  }
  return {
    place: plainWords(named, UI_LIMITS.title) ?? "",
    unit,
    now: { code, temp, night: current.is_day === 0, gust: num(current.wind_gusts_10m) ?? 0, hour, date },
    hours: hoursFrom(record(root?.hourly), date, hour),
    days,
  };
}

/** The hours of the day `date` from `hour` on, as the service lists them. */
function hoursFrom(hourly: Obj | undefined, date: string, hour: number): ForecastHour[] {
  const hours: ForecastHour[] = [];
  for (const [index, time] of series(hourly?.time).entries()) {
    const when = typeof time === "string" ? time : "";
    const at = Number(when.slice(11, 13));
    const [code, temp, precip] = [
      num(series(hourly?.weather_code)[index]),
      num(series(hourly?.temperature_2m)[index]),
      num(series(hourly?.precipitation_probability)[index]),
    ];
    if (when.startsWith(date) && at >= hour && code !== undefined && temp !== undefined) {
      hours.push({ hour: at, code, temp, precip: precip ?? 0 });
    }
  }
  return hours;
}

/** The days of a forecast, those the service gave a sky and both temperatures for. */
function daysOf(daily: Obj | undefined): ForecastDay[] {
  const days: ForecastDay[] = [];
  for (const [index, day] of series(daily?.time).entries()) {
    const [code, high, low] = [
      num(series(daily?.weather_code)[index]),
      num(series(daily?.temperature_2m_max)[index]),
      num(series(daily?.temperature_2m_min)[index]),
    ];
    if (typeof day === "string" && isDay(day) && code !== undefined && high !== undefined && low !== undefined) {
      days.push({
        date: day,
        code,
        high,
        low,
        precip: num(series(daily?.precipitation_probability_max)[index]) ?? 0,
        gust: num(series(daily?.wind_gusts_10m_max)[index]) ?? 0,
      });
    }
  }
  return days;
}

// --- What the model writes --------------------------------------------------------------------------------------------------------------

/** One item of the brief's input: what the model says, before code judges it and works out its source. */
interface Wanted {
  readonly entry: Entry;
  readonly kind: BriefKind;
  readonly title: string;
  readonly detail?: string;
  readonly time?: string;
  /** A month's item names its date. */
  readonly date?: string;
}

type Obj = Record<string, unknown>;
const isObject = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);

function wantedOf(value: unknown): Wanted | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const key = slugOf(value.key);
  const title = itemWords(value.title, BRIEF_LIMITS.title);
  const detail = itemWords(value.detail, BRIEF_LIMITS.detail);
  const src = (Array.isArray(value.src) ? value.src : [value.src]).flatMap((each) => idOf(each) ?? []).slice(0, 4);
  if (key === "" || title === undefined) {
    return undefined;
  }
  const kind = BRIEF_KINDS.find((each) => each === value.kind) ?? "other";
  const time = plainWords(value.time, BRIEF_LIMITS.time);
  const date = isDay(value.date) ? value.date : undefined;
  // the gate reads the words the card shows: the title and its detail, and nothing else the model wrote
  const text = itemWords(detail === undefined ? title : `${title}. ${detail}`, 160) ?? title;
  return {
    entry: { key, text, ...(src.length === 0 ? {} : { src: [...new Set(src)] }) },
    kind,
    title,
    ...(detail === undefined ? {} : { detail }),
    ...(time === undefined ? {} : { time }),
    ...(date === undefined ? {} : { date }),
  };
}

/** The theme the model chose: a title and a motif from the card's list, or none. */
export function themeOf(value: unknown): UiBriefTheme | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const title = plainWords(value.title, BRIEF_LIMITS.theme);
  const motif: BriefMotif | undefined = BRIEF_MOTIFS.find((each) => each === value.motif);
  return title === undefined || motif === undefined ? undefined : { title, motif };
}

/** The city a note states in the person's own phrasing ("You live in X", "I live in X", "Home is X", "My home is in X"); a third person's ("Mum lives in X") never matches. */
const HOME_IN =
  /\b(?:(?:[Yy]ou|I) (?:currently )?(?:live|reside) in|(?:[Yy]ou|I)(?: am|'m| are|'re) based in|(?:(?:[Mm]y|[Yy]our) home|(?:^|[.;] ?)Home)(?: town)? is(?: in)?) (\p{Lu}[\p{L}.'-]*(?: \p{Lu}[\p{L}.'-]*){0,2})/u;

const CITY = String.raw`(\p{Lu}[\p{L}.'-]*(?: \p{Lu}[\p{L}.'-]*){0,2})`;
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * The same said of them, as their Sylo writes a note or a brief line: a sentence that opens on the verb ("Lives in X", "Is based in X") or on their own name ("Dex lives
 * in X"). A sentence that opens on anyone else's name, or on a relation ("Mum lives in X", "Dex's sister lives in X"), never matches.
 */
function saidOfThem(names: readonly string[]): RegExp {
  const own = [...new Set(names.flatMap((name) => [name.trim(), name.trim().split(/\s+/u)[0] ?? ""]))].filter((name) => name !== "").map(escaped);
  const subject = own.length === 0 ? "" : `(?:(?:${own.join("|")}) (?:currently )?(?:lives|resides) in|(?:${own.join("|")}) is based in)|`;
  return new RegExp(`(?:^|[.;!] ?)(?:${subject}(?:Currently )?(?:[Ll]ives|[Rr]esides) in|(?:Is )?[Bb]ased in) ${CITY}`, "u");
}

/**
 * The person's home city from the words of their own notes, newest first; none when no note states one. `names` are the person's own name, which their Sylo's notes
 * say them by ("Dex lives in San Francisco").
 */
export function homeOf(notes: readonly string[], names: readonly string[] = []): string | undefined {
  const ofThem = saidOfThem(names);
  for (const note of notes) {
    const city = (note.match(HOME_IN) ?? note.match(ofThem))?.at(1);
    if (city !== undefined) {
      return city.replace(/[.']+$/u, "");
    }
  }
  return undefined;
}

/** The city a device's time zone names ("America/Los_Angeles" is "Los Angeles"); none for UTC, an offset zone or one with no city. */
export function zoneCity(zone: string | undefined): string | undefined {
  const city = zone?.startsWith("Etc/") === false && zone.includes("/") ? zone.split("/").at(-1)?.replaceAll("_", " ") : undefined;
  return plainWords(city, BRIEF_LIMITS.place);
}

/** Where the person is, as the host knows it: what they set, the home their notes state, and the zone their device is in. */
export interface PlaceKnown {
  readonly set?: string | undefined;
  readonly home?: string | undefined;
  readonly zone?: string | undefined;
}

/**
 * The place a brief's forecast is looked up for, from the person's own and never a place the model wrote: what they set, else the home their notes remember, else
 * their device's time zone's city (a network guess is not one: a VPN or a relay puts it far from them). None when there is no place at all.
 */
export function forecastPlace(known: PlaceKnown): string | undefined {
  return plainWords(known.set, BRIEF_LIMITS.place) ?? plainWords(known.home, BRIEF_LIMITS.place) ?? zoneCity(known.zone);
}

/** Whether `raw` is the input of a brief: a real date, and a place or the items of one. */
export function isBriefInput(raw: unknown): raw is Obj & { date: string } {
  return isObject(raw) && isDay(raw.date) && (typeof raw.place === "string" || Array.isArray(raw.items) || Array.isArray(raw.days) || isObject(raw.theme));
}

// --- The card ---------------------------------------------------------------------------------------------------------------------------

/** What the host answers about a cited source: the source of the item as the card shows it, or none when the item may not be shown (a note, to-do or reminder of the person's own). */
export type SourceOf = (entry: Entry) => BriefSource | undefined;

function hoursOf(forecast: BriefForecast, words: BriefWords): UiBriefHour[] {
  return forecast.hours.slice(0, UI_LIMITS.briefHours).map((each, index) => ({
    time: index === 0 ? words.now : words.hour(each.hour),
    condition: conditionOf(each.code, each.hour === forecast.now.hour ? forecast.now.gust : 0),
    temp: Math.round(each.temp),
    precip: Math.round(each.precip),
  }));
}

/** The items a list yields: each judged by the gate, in order, up to `most`, a key named twice once. */
function shown(list: unknown, most: number, { seen, gate, sourceOf }: Room): { wanted: Wanted; source: BriefSource }[] {
  const out: { wanted: Wanted; source: BriefSource }[] = [];
  for (const each of Array.isArray(list) ? list.slice(0, BRIEF_LIMITS.tried) : []) {
    if (out.length >= most) {
      break;
    }
    const wanted = wantedOf(each);
    if (wanted === undefined || seen.has(wanted.entry.key)) {
      continue;
    }
    seen.add(wanted.entry.key);
    if (gate?.(wanted.entry, false) === false) {
      continue;
    }
    const source = sourceOf(wanted.entry);
    if (source !== undefined) {
      out.push({ wanted, source });
    }
  }
  return out;
}

const itemOf = ({ wanted, source }: { wanted: Wanted; source: BriefSource }): UiBriefItem => ({
  kind: wanted.kind,
  title: wanted.title,
  ...(wanted.detail === undefined ? {} : { detail: wanted.detail }),
  source,
  ...(wanted.time === undefined ? {} : { time: wanted.time }),
});

/** The place and its sky for the days ahead, in words code writes from the forecast alone. */
function monthSummary(forecast: BriefForecast, words: BriefWords): { condition: BriefCondition; summary: string } {
  const days = forecast.days.slice(0, 7);
  const counts = new Map<BriefCondition, number>();
  for (const day of days) {
    const condition = conditionOf(day.code, day.gust);
    counts.set(condition, (counts.get(condition) ?? 0) + 1);
  }
  const [condition] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["clear"];
  const high = Math.max(...days.map((day) => day.high));
  const low = Math.min(...days.map((day) => day.low));
  const wet = days.filter((day) => day.precip >= 50).length;
  return { condition: condition as BriefCondition, summary: words.month(Math.round(low), Math.round(high), forecast.unit, wet, days.length) };
}

/**
 * The brief for `period` from the model's input, the forecast and the gate, or none when it holds nothing that can be drawn (a week with no forecast day). Every number,
 * the sky, the hours and the place are the forecast's; the model's words are the theme, and the titles, details, times and kinds of the items the gate lets through.
 */
export function briefOf(
  period: BriefPeriod,
  raw: Obj,
  forecast: BriefForecast,
  gate: Gate | undefined,
  sourceOf: SourceOf,
  language?: string,
): UiBrief | undefined {
  const theme = themeOf(raw.theme);
  const head = { place: forecast.place, ...(theme === undefined ? {} : { theme }) };
  const room: Room = { seen: new Set(), gate, sourceOf, words: briefWords(language) };
  if (period === "day") {
    return dayBrief(raw, forecast, head, room);
  }
  return period === "week" ? weekBrief(raw, forecast, head, room) : monthBrief(raw, forecast, head, room);
}

/** What judging a brief's items needs: the keys met, the gate and the source of each item. */
interface Room {
  readonly seen: Set<string>;
  readonly gate: Gate | undefined;
  readonly sourceOf: SourceOf;
  readonly words: BriefWords;
}

interface Head {
  readonly place: string;
  readonly theme?: UiBriefTheme;
}

function dayBrief(raw: Obj, forecast: BriefForecast, head: Head, room: Room): UiBrief | undefined {
  const sky = forecast.days[0];
  if (sky === undefined) {
    return undefined;
  }
  const items = shown(raw.items, UI_LIMITS.briefItems, room).map(itemOf);
  const weather = {
    condition: conditionOf(forecast.now.code, forecast.now.gust),
    temp: Math.round(forecast.now.temp),
    high: Math.round(sky.high),
    low: Math.round(sky.low),
    precip: Math.round(sky.precip),
    unit: forecast.unit,
    night: forecast.now.night,
    hours: hoursOf(forecast, room.words),
  };
  return { period: "day", date: forecast.now.date, ...head, weather, items };
}

function weekBrief(raw: Obj, forecast: BriefForecast, head: Head, room: Room): UiBrief | undefined {
  const today = forecast.now.date;
  // the week ahead: from the next Monday when it is made on a Sunday, else the week that holds today
  const start = weekOf(new Date(`${today}T00:00:00Z`).getUTCDay() === 0 ? shiftDay(today, 1) : today)[0] as string;
  const given = new Map<string, unknown>();
  for (const day of Array.isArray(raw.days) ? raw.days.slice(0, UI_LIMITS.briefDays * 2) : []) {
    if (isObject(day) && isDay(day.day) && !given.has(day.day)) {
      given.set(day.day, day.items);
    }
  }
  const days: UiBriefDay[] = [];
  for (const date of weekOf(start)) {
    const sky = forecast.days.find((each) => each.date === date);
    if (sky !== undefined) {
      const items = shown(given.get(date), UI_LIMITS.briefItems, room).map(itemOf);
      days.push({
        date,
        condition: conditionOf(sky.code, sky.gust),
        high: Math.round(sky.high),
        low: Math.round(sky.low),
        precip: Math.round(sky.precip),
        items,
      });
    }
  }
  return days.length === 0 ? undefined : { period: "week", date: start, ...head, days };
}

function monthBrief(raw: Obj, forecast: BriefForecast, head: Head, room: Room): UiBrief {
  const today = forecast.now.date;
  const { condition, summary } = monthSummary(forecast, room.words);
  const dates: UiBriefDate[] = shown(raw.items, UI_LIMITS.briefDates * 2, room)
    .flatMap(({ wanted, source }) =>
      wanted.date === undefined || wanted.date < today ? [] : [{ date: wanted.date, kind: wanted.kind, title: wanted.title, source }],
    )
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, UI_LIMITS.briefDates);
  return { period: "month", date: today, ...head, condition, summary, dates };
}

function shiftDay(date: string, by: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
}

/** The words above the card: none; the card says its day, and no word of the model stands beside it. */
export function briefText(brief: UiBrief): string {
  return `\`\`\`${UI_FENCE}\n${briefBlock(brief)}\n\`\`\``;
}

/** Whether a period name is one a brief is made for. */
export const isBriefPeriod = (value: unknown): value is BriefPeriod => BRIEF_PERIODS.some((each) => each === value);

// --- Fetching it ------------------------------------------------------------------------------------------------------------------------

const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

async function getJson(fetch: GuardedFetch, url: string, signal: AbortSignal): Promise<unknown> {
  const page = await fetch(url, { signal, accept: "application/json" });
  return page.status === 200 && !page.truncated ? (JSON.parse(new TextDecoder().decode(page.body)) as unknown) : undefined;
}

/**
 * The forecast for a place named by its city, in the person's units (Open-Meteo, which needs no key: the place is looked up, then asked for at its coordinates in its
 * own time zone), or none when the place is not found or the service does not answer as expected. Never throws.
 */
export async function fetchForecast(fetch: GuardedFetch, place: string, units: "metric" | "imperial", signal: AbortSignal): Promise<BriefForecast | undefined> {
  try {
    const found = await geocode((url) => getJson(fetch, url, signal), place);
    if (found === undefined) {
      return undefined;
    }
    const { latitude, longitude } = found;
    const imperial = units === "imperial";
    const query = [
      `latitude=${latitude}`,
      `longitude=${longitude}`,
      `hourly=${FORECAST_QUERY.hourly}`,
      `daily=${FORECAST_QUERY.daily}`,
      `current=${FORECAST_QUERY.current}`,
      "timezone=auto",
      `forecast_days=${FORECAST_QUERY.days}`,
      ...(imperial ? ["temperature_unit=fahrenheit"] : []),
    ];
    return forecastOf(found.name, imperial ? "F" : "C", await getJson(fetch, `${FORECAST_URL}?${query.join("&")}`, signal));
  } catch {
    return undefined;
  }
}
