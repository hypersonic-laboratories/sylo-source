import { describe, expect, test } from "vitest";
import type { Reads, Source, SourceKind } from "./look-reads.ts";
import { type BriefForecast, briefOf, conditionOf, fetchForecast, forecastOf, forecastPlace, homeOf } from "./morning-brief.ts";
import { composeLook, EMPTY_RAISED, readLook } from "./routine-raised.ts";

const DATE = "2026-11-14";

/** What the weather service answers for a Saturday at 09:00 in Lisbon: the numbers a brief must show, and no others. */
const ANSWER = {
  current: { time: `${DATE}T09:00`, temperature_2m: 14.4, weather_code: 61, is_day: 1, wind_gusts_10m: 20 },
  hourly: {
    time: [`${DATE}T08:00`, `${DATE}T09:00`, `${DATE}T10:00`, `${DATE}T23:00`, "2026-11-15T00:00"],
    temperature_2m: [13, 14.4, 15.2, 11, 10],
    weather_code: [3, 61, 80, 0, 0],
    precipitation_probability: [10, 70, 40, 0, 0],
  },
  daily: {
    time: Array.from({ length: 8 }, (_, index) => `2026-11-${14 + index}`),
    weather_code: [61, 3, 0, 0, 2, 95, 71, 0],
    temperature_2m_max: [16.2, 17, 18, 18, 17, 15, 3, 19],
    temperature_2m_min: [9.1, 10, 11, 11, 10, 9, -2, 12],
    precipitation_probability_max: [80, 20, 0, 0, 10, 90, 60, 0],
    wind_gusts_10m_max: [30, 20, 10, 10, 60, 70, 20, 10],
  },
};

const forecast = (): BriefForecast => forecastOf("Lisbon", "C", ANSWER) as BriefForecast;

describe("the forecast", () => {
  test("reads the answer into the numbers a brief shows, from now to the end of the day", () => {
    const got = forecast();
    expect(got.place).toBe("Lisbon");
    expect(got.now).toMatchObject({ code: 61, temp: 14.4, night: false, hour: 9, date: DATE });
    expect(got.hours.map((hour) => hour.hour)).toEqual([9, 10, 23]);
    expect(got.days).toHaveLength(8);
  });

  test("is none when the answer is not one: no current sky, or a first day that is not today", () => {
    expect(forecastOf("Lisbon", "C", {})).toBeUndefined();
    expect(forecastOf("Lisbon", "C", { ...ANSWER, current: { ...ANSWER.current, weather_code: "rain" } })).toBeUndefined();
    expect(forecastOf("Lisbon", "C", { ...ANSWER, daily: { ...ANSWER.daily, time: ["2026-11-20"] } })).toBeUndefined();
  });

  test("maps weather codes to the sky a card draws, and a strong gust on a plain sky to wind", () => {
    const skies = [0, 1, 2, 3, 45, 53, 63, 81, 73, 86, 96].map((code) => conditionOf(code));
    expect(skies).toEqual(["clear", "clear", "partly", "cloudy", "fog", "drizzle", "rain", "showers", "snow", "snow", "storm"]);
    expect(conditionOf(0, 60)).toBe("wind");
    expect(conditionOf(63, 60)).toBe("rain");
  });

  test("is fetched in two requests, the place first, in the person's units", async () => {
    const asked: string[] = [];
    const answers = [{ results: [{ name: "Lisbon", latitude: 38.7, longitude: -9.1 }] }, ANSWER];
    const fetch = async (url: string) => {
      asked.push(url);
      return { url, status: 200, contentType: "application/json", truncated: false, body: new TextEncoder().encode(JSON.stringify(answers.shift())) };
    };
    const got = await fetchForecast(fetch, "Lisbon", "imperial", new AbortController().signal);
    expect(got?.unit).toBe("F");
    expect(asked[0]).toContain("geocoding-api.open-meteo.com");
    expect(asked[1]).toContain("temperature_unit=fahrenheit");
    expect(asked[1]).toContain("hourly=");
  });

  test("is none when the place is not found, and never throws", async () => {
    const missing = async (url: string) => ({ url, status: 200, contentType: "application/json", truncated: false, body: new TextEncoder().encode("{}") });
    expect(await fetchForecast(missing, "Nowhere", "metric", new AbortController().signal)).toBeUndefined();
    expect(
      await fetchForecast(
        async () => {
          throw new Error("down");
        },
        "Lisbon",
        "metric",
        new AbortController().signal,
      ),
    ).toBeUndefined();
  });
});

const item = (key: string, title: string, src: string[], more: Record<string, unknown> = {}) => ({ key, kind: "package", title, src, ...more });

describe("the brief", () => {
  test("shows the forecast's numbers whatever the model wrote about the weather", () => {
    const raw = { for: "day", date: DATE, place: "Lisbon", weather: "35 degrees and sunny", temp: 99, high: 99, hours: [{ time: "Now", temp: 99 }], items: [] };
    const brief = briefOf("day", raw, forecast(), undefined, () => "email");
    if (brief?.period !== "day") {
      throw new Error("a day's brief");
    }
    expect(brief.weather).toMatchObject({ condition: "rain", temp: 14, high: 16, low: 9, precip: 80, unit: "C", night: false });
    expect(brief.weather.hours).toEqual([
      { time: "Now", condition: "rain", temp: 14, precip: 70 },
      { time: "10 am", condition: "showers", temp: 15, precip: 40 },
      { time: "11 pm", condition: "clear", temp: 11, precip: 0 },
    ]);
    expect(brief.place).toBe("Lisbon");
    expect(JSON.stringify(brief)).not.toContain("99");
  });

  test("keeps only the theme with a motif of the card's list, and the items the gate lets through", () => {
    const held = new Set(["held"]);
    const raw = {
      theme: { title: "A slow Saturday", motif: "slow" },
      items: [
        item("a", "DHL parcel arrives today", ["m1"], { detail: "Left with the neighbour", time: "2 pm" }),
        item("held", "Held", ["m2"]),
        item("nosrc", "No source", []),
      ],
    };
    const brief = briefOf(
      "day",
      raw,
      forecast(),
      (entry) => !held.has(entry.key) && (entry.src?.length ?? 0) > 0,
      () => "tracking",
    );
    expect(brief).toMatchObject({
      theme: { title: "A slow Saturday", motif: "slow" },
      items: [{ title: "DHL parcel arrives today", source: "tracking", time: "2 pm" }],
    });
    expect(briefOf("day", { theme: { title: "x", motif: "party" } }, forecast(), undefined, () => "email")).not.toHaveProperty("theme");
    expect(briefOf("day", { items: [item("a", "Item", ["m1"])] }, forecast(), undefined, () => undefined)).toMatchObject({ items: [] });
  });

  test("a week starts on the Monday after a Sunday and takes each day's sky from the forecast alone", () => {
    const sunday = forecastOf("Lisbon", "C", {
      ...ANSWER,
      current: { ...ANSWER.current, time: "2026-11-15T18:00" },
      hourly: { time: [], temperature_2m: [], weather_code: [], precipitation_probability: [] },
      daily: { ...ANSWER.daily, time: Array.from({ length: 8 }, (_, index) => `2026-11-${15 + index}`) },
    }) as BriefForecast;
    const brief = briefOf(
      "week",
      {
        days: [
          { day: "2026-11-17", items: [item("a", "Dentist", ["e1"], { kind: "calendar" })] },
          { day: "2026-11-30", items: [item("b", "Far off", ["e2"])] },
        ],
      },
      sunday,
      undefined,
      () => "calendar",
    );
    if (brief?.period !== "week") {
      throw new Error("a week's brief");
    }
    expect(brief.date).toBe("2026-11-16");
    expect(brief.days.map((day) => day.date)).toEqual(["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"]);
    expect(brief.days[1]).toMatchObject({ condition: "clear", high: 18, items: [{ title: "Dentist", source: "calendar" }] });
    expect(brief.days.flatMap((day) => day.items.map((each) => each.title))).toEqual(["Dentist"]);
  });

  test("a month lists its dates in order, none before today, with a summary from the forecast", () => {
    const brief = briefOf(
      "month",
      {
        items: [
          item("b", "Rent due", ["m2"], { date: "2026-11-30", kind: "bill" }),
          item("a", "Passport expires", ["m1"], { date: "2026-11-20", kind: "other" }),
          item("c", "Old", ["m3"], { date: "2026-11-01" }),
        ],
      },
      forecast(),
      undefined,
      () => "email",
    );
    if (brief?.period !== "month") {
      throw new Error("a month's brief");
    }
    expect(brief.dates.map((date) => date.title)).toEqual(["Passport expires", "Rent due"]);
    expect(brief.summary).toBe("Next 7 days: -2 to 18°C, rain likely on 3");
  });

  test("a month with no rain says dry, and one with one forecast day says Today", () => {
    const one = forecast();
    const dry = { ...one, days: one.days.slice(0, 7).map((day) => ({ ...day, precip: 0 })) };
    const month = (days: typeof dry.days) => briefOf("month", { items: [] }, { ...dry, days }, undefined, () => "email");
    expect(month(dry.days)).toMatchObject({ summary: "Next 7 days: -2 to 18°C, dry" });
    expect(month(dry.days.slice(0, 1))).toMatchObject({ summary: expect.stringMatching(/^Today: .*, dry$/u) });
  });
});

// What the run read, as composeLook is told it.
const READ = new Map<string, Source>();
const reads: Reads = { get: (id) => READ.get(id), all: () => [...READ.values()] };
const read = (id: string, kind: SourceKind, text: string, from?: string): string => {
  READ.set(id, { id, kind, text, ...(from === undefined ? {} : { from }), ...(kind === "mail" ? { thread: id } : {}) });
  return id;
};

const NOW = { date: DATE, minutes: 450 };
const compose = (input: Record<string, unknown>, period: "day" | "week" | "month" = "day") =>
  composeLook(readLook(JSON.stringify(input), true), EMPTY_RAISED, NOW, reads, [], {
    changedIsNews: true,
    changed: [],
    page: true,
    brief: { period, forecast: forecast() },
  });

describe("the lab's brief through the gate", () => {
  test("shows a mail and an event, and never a note, a to-do or a reminder of the person's own", () => {
    READ.clear();
    const parcel = read("m1", "mail", "Your DHL parcel arrives today by 2 pm", "ship@dhl.example");
    const dentist = read("e1", "event", "Dentist. Sat 14 Nov, 15:00 to 15:30");
    const note = read("n1", "note", "Call mum about Sunday lunch at 1 pm");
    const todo = read("t1", "todo", "Renew the car insurance");
    const reminder = read("r1", "reminder", "Water the plants at 6 pm");
    const composed = compose({
      for: "day",
      date: DATE,
      place: "Lisbon",
      items: [
        item("parcel", "DHL parcel arrives today", [parcel], { detail: "By 2 pm", time: "2 pm" }),
        item("dentist", "Dentist", [dentist], { kind: "calendar", time: "3 pm" }),
        item("note", "Call mum about Sunday lunch at 1 pm", [note], { kind: "other" }),
        item("todo", "Renew the car insurance", [todo], { kind: "bill" }),
        item("reminder", "Water the plants at 6 pm", [reminder]),
      ],
    });
    expect(composed.text).toContain("Brief(");
    expect(composed.text).toContain("DHL parcel arrives today");
    expect(composed.text).toContain("Dentist");
    expect(composed.text).not.toContain("mum");
    expect(composed.text).not.toContain("insurance");
    expect(composed.text).not.toContain("plants");
    expect(composed.why.own).toBe(3);
  });

  test("the card has no Free stat, and the model's weather words and numbers are not on it", () => {
    READ.clear();
    const dentist = read("e1", "event", "Dentist. Sat 14 Nov, 15:00 to 15:30");
    const composed = compose({
      for: "day",
      date: DATE,
      place: "Lisbon",
      weather: "Sunny, 31 degrees",
      items: [item("d", "Dentist", [dentist], { kind: "calendar" })],
    });
    expect(composed.text).not.toContain("Free");
    expect(composed.text).not.toContain("Sunny");
    expect(composed.text).not.toContain("31");
    expect(composed.text).toContain('"rain", 14, 16, 9, 80, "C"');
  });

  test("a week or a month is not the day's page: it does not mark the date as paged", () => {
    READ.clear();
    const parcel = read("m1", "mail", "Your DHL parcel arrives on Monday", "ship@dhl.example");
    const week = compose({ for: "week", date: DATE, place: "Lisbon", days: [{ day: "2026-11-16", items: [item("p", "DHL parcel", [parcel])] }] }, "week");
    expect(week.text).toContain('"week"');
    expect(week.paged).toBeUndefined();
    const day = compose({ for: "day", date: DATE, place: "Lisbon", items: [] });
    expect(day.paged).toBe(DATE);
  });

  test("a month marks the dated mail and events the week's brief told minutes before", () => {
    READ.clear();
    const invoice = read("m1", "mail", "Justworks invoice 4821 is due 2026-11-24", "billing@justworks.example");
    const flight = read("e1", "event", "United flight UA 12. Sun 22 Nov, 09:30 to 12:00");
    const week = compose(
      { for: "week", date: DATE, place: "Lisbon", days: [{ day: "2026-11-15", items: [item("inv", "Justworks invoice", [invoice], { kind: "bill" })] }] },
      "week",
    );
    expect(week.text).toContain("Justworks invoice");
    const input = {
      for: "month",
      date: DATE,
      place: "Lisbon",
      items: [
        item("inv", "Justworks invoice", [invoice], { kind: "bill", date: "2026-11-24" }),
        item("fly", "United flight", [flight], { kind: "travel", date: "2026-11-22" }),
      ],
    };
    const month = composeLook(
      readLook(JSON.stringify(input), true),
      { ...EMPTY_RAISED, sources: week.told.map((each) => ({ ...each, at: 1, seq: 1, answered: false })) },
      NOW,
      reads,
      [],
      {
        changedIsNews: true,
        changed: [],
        page: true,
        brief: { period: "month", forecast: forecast() },
      },
    );
    expect(month.text).toContain("Justworks invoice");
    expect(month.text).toContain("United flight");
    expect(month.why.stale).toBe(0);
  });

  test("a day already paged still draws the card, so a second run posts too", () => {
    READ.clear();
    const parcel = read("m1", "mail", "Your DHL parcel arrives today by 2 pm", "ship@dhl.example");
    const input = { for: "day", date: DATE, place: "Lisbon", items: [item("p", "DHL parcel arrives today", [parcel])] };
    const first = compose(input);
    expect(first.text).toContain("Brief(");
    const again = composeLook(readLook(JSON.stringify(input), true), { ...EMPTY_RAISED, paged: DATE }, NOW, reads, [], {
      changedIsNews: true,
      changed: [],
      page: true,
      brief: { period: "day", forecast: forecast() },
    });
    expect(again.text).toContain("Brief(");
  });

  test("a slot with no items still posts its card, from an input the run never wrote", () => {
    READ.clear();
    for (const period of ["day", "week", "month"] as const) {
      const none = composeLook(undefined, { ...EMPTY_RAISED, paged: DATE }, NOW, reads, [], {
        changedIsNews: true,
        changed: [],
        page: true,
        period,
        brief: { period, forecast: forecast() },
      });
      expect(none.text).toContain("Brief(");
    }
    expect(compose({ for: "day", date: DATE, items: [] }).text).toContain("Brief(");
  });

  test("the default mode still says nothing for a reply with no input", () => {
    READ.clear();
    const quiet = composeLook(undefined, EMPTY_RAISED, NOW, reads, [], { page: true });
    expect(quiet.text).toBeUndefined();
  });

  test("without a forecast the page is the plan as it was, with no Free tile", () => {
    READ.clear();
    const note = read("n1", "note", "Call mum about Sunday lunch at 1 pm");
    const todo = read("t1", "todo", "Renew the car insurance");
    const reminder = read("r1", "reminder", "Water the plants at 6 pm");
    const mail = read("m1", "mail", "Telnyx balance is low, $4.12", "billing@telnyx.example");
    const standup = read("e1", "event", "Standup. Sat 14 Nov, 09:30 to 10:00");
    const composed = composeLook(
      readLook(
        JSON.stringify({
          for: "day",
          date: DATE,
          events: [{ at: "09:30", to: "10:00", title: "Standup" }],
          heads: [
            { key: "bal", text: "Telnyx balance is low, $4.12", src: [mail] },
            { key: "mum", text: "Phone mum about Sunday lunch at 1 pm", src: [note] },
            { key: "ins", text: "Car insurance renewal is due", src: [todo] },
          ],
          top: [
            { key: "ev", text: "Standup at 09:30", src: [standup] },
            { key: "plants", text: "Water the plants at 6 pm tonight", src: [reminder] },
          ],
        }),
        true,
      ),
      EMPTY_RAISED,
      NOW,
      reads,
      [],
      { changedIsNews: true, changed: [], page: true },
    );
    expect(composed.text).toContain("Telnyx balance");
    expect(composed.text).toContain("Standup");
    expect(composed.text).not.toContain("Free");
    // the fallback holds a model entry about the person's own note, to-do or reminder too (the to-do's own line is code's day plan, in the note's words)
    expect(composed.text).not.toContain("Phone mum");
    expect(composed.text).not.toContain("insurance renewal");
    expect(composed.text).not.toContain("tonight");
    expect(composed.why.own).toBe(3);
  });
});

describe("a brief slot with no forecast", () => {
  const bare = (changed: string[]) =>
    composeLook(readLook(JSON.stringify({ for: "day", date: DATE, items: [] }), true), EMPTY_RAISED, NOW, reads, [], {
      changedIsNews: true,
      changed,
      page: true,
      period: "day",
    });

  test("still posts, and says why there is no weather", () => {
    READ.clear();
    const unplaced = composeLook(undefined, EMPTY_RAISED, NOW, reads, [], { changedIsNews: true, changed: [], page: true, period: "day", noWeather: "place" });
    expect(unplaced.text).toContain("Add where you live for weather");
    expect(unplaced.text).not.toContain("London");
    const down = composeLook(undefined, EMPTY_RAISED, NOW, reads, [], { changedIsNews: true, changed: [], page: true, period: "week", noWeather: "forecast" });
    expect(down.text).toContain("Your week ahead.");
    expect(down.text).toContain("The weather isn't available right now.");
  });

  test("tells no note, to-do or reminder of the person's own, changed or not", () => {
    READ.clear();
    const note = read("n1", "note", "Call mum about Sunday lunch at 1 pm");
    read("t1", "todo", "Renew the car insurance");
    read("r1", "reminder", "Water the plants at 6 pm");
    for (const changed of [[note], ["t1", "r1"], []]) {
      const text = bare(changed).text ?? "";
      for (const word of ["mum", "insurance", "plants", "Your note", "Your to-do", "Your reminder", "Heads up"]) {
        expect(text).not.toContain(word);
      }
    }
  });
});

describe("the brief's forecast place", () => {
  test("the person's own setting wins, then the remembered home, then the device zone's city", () => {
    expect(forecastPlace({ set: "Lisbon", home: "Porto", zone: "America/Los_Angeles" })).toBe("Lisbon");
    expect(forecastPlace({ home: "San Francisco", zone: "Europe/London" })).toBe("San Francisco");
    expect(forecastPlace({ zone: "America/Los_Angeles" })).toBe("Los Angeles");
    expect(forecastPlace({ zone: "America/Argentina/Buenos_Aires" })).toBe("Buenos Aires");
  });

  test("none when nothing of the person's names one", () => {
    expect(forecastPlace({})).toBeUndefined();
    expect(forecastPlace({ zone: "UTC" })).toBeUndefined();
    expect(forecastPlace({ zone: "Etc/GMT+8" })).toBeUndefined();
  });

  test("a home is read from a note that states it in the person's own words", () => {
    expect(homeOf(["Likes tea", "You live in San Francisco, California."])).toBe("San Francisco");
    expect(homeOf(["I live in Lisbon."])).toBe("Lisbon");
    expect(homeOf(["You're based in New York"])).toBe("New York");
    expect(homeOf(["Home is Leeds"])).toBe("Leeds");
    expect(homeOf(["My home is in Oslo"])).toBe("Oslo");
    expect(homeOf(["Wants to live in a house", "I love living in cities"])).toBeUndefined();
  });

  test("a note about someone else's home is ignored", () => {
    expect(homeOf(["Mum lives in Leeds"])).toBeUndefined();
    expect(homeOf(["Your friend Sam lives in Paris.", "Sam's home is in Rome", "Their sister is based in Berlin"])).toBeUndefined();
    expect(homeOf(["Mum lives in Leeds", "You live in Austin"])).toBe("Austin");
  });

  test("a home is read from a note their Sylo wrote of them, by their name or opening on the verb", () => {
    expect(homeOf(["Dex lives in San Francisco"], ["Dex"])).toBe("San Francisco");
    expect(homeOf(["Dex Rivera lives in San Francisco."], ["Dex Rivera"])).toBe("San Francisco");
    expect(homeOf(["Dex lives in San Francisco"], ["Dex Rivera"])).toBe("San Francisco");
    expect(homeOf(["Lives in Porto with partner Sam."])).toBe("Porto");
    expect(homeOf(["Works at Lumen. Based in Berlin."])).toBe("Berlin");
  });

  test("a third person's home is never theirs, whatever their name", () => {
    expect(homeOf(["Dex lives in San Francisco"])).toBeUndefined();
    expect(homeOf(["Mara lives in Leeds", "Dex's sister lives in Rome", "Sister Mara lives in Leeds."], ["Dex"])).toBeUndefined();
    expect(homeOf(["Wants to live in Lisbon", "Dex wants to live in Lisbon"], ["Dex"])).toBeUndefined();
  });
});
