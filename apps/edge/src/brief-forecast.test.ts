// Where a lab brief's weather is looked up: the person's own setting, else the home their brief states, else their device's zone, and the card says so when there is none.
import type { BriefEntry } from "@sylo/loop/brief";
import type { BriefForecast } from "@sylo/loop/morning-brief";
import type { Note } from "@sylo/loop/store";
import { describe, expect, it, vi } from "vitest";
import { briefForecast, ownPlace } from "./routine-runs.ts";

const FORECAST = { place: "x" } as unknown as BriefForecast;
const line = (text: string): BriefEntry => ({ id: 1, section: "identity", by: "you", text, at: 1, version: 1 });

function host(over: {
  set?: string;
  home?: string;
  notes?: readonly Partial<Note>[];
  name?: string;
  zone?: string;
  forecast?: BriefForecast | "throws" | "none";
  noFetch?: boolean;
}) {
  const asked: string[] = [];
  const brief = { state: "set" as const, brief: { entries: over.home === undefined ? [] : [line(over.home)], removed: [], at: 1, version: 1 } };
  const notes = (over.notes ?? []).map((note, index) => ({ id: index + 1, at: 1, by: "you", text: "", version: 1, ...note }) as Note);
  return {
    asked,
    host: {
      place: () => (over.set === undefined ? { text: "London", by: "network" as const } : { text: over.set, by: "you" as const }),
      zone: () => over.zone,
      store: {
        brief: { get: async () => brief },
        notes: { search: async () => notes },
        profile: { get: async () => (over.name === undefined ? undefined : { personName: over.name }) },
      },
      ...(over.noFetch === true
        ? {}
        : {
            forecast: async (place: string) => {
              asked.push(place);
              if (over.forecast === "throws") {
                throw new Error("down");
              }
              return over.forecast === "none" ? undefined : FORECAST;
            },
          }),
    },
  };
}
const look = { period: "day", page: true, zone: "Europe/London" } as const;
const log = vi.fn();

describe("the brief's forecast place", () => {
  it("uses what the person set before the home their brief states, and never the network's guess", async () => {
    const { host: h, asked } = host({ set: "Lisbon", home: "You live in Austin.", zone: "America/Los_Angeles" });
    expect(await briefForecast(h, look, log)).toEqual({ period: "day", brief: { period: "day", forecast: FORECAST } });
    expect(asked).toEqual(["Lisbon"]);
  });

  it("uses the home their brief states before the device's zone", async () => {
    const { host: h, asked } = host({ home: "You live in San Francisco.", zone: "Europe/London" });
    await briefForecast(h, look, log);
    expect(asked).toEqual(["San Francisco"]);
  });

  it("uses the home a note their own turn kept states, at once and before the brief is composed again", async () => {
    // "I live in San Francisco": the turn keeps it in your Sylo's words, by the person's name, and the brief still says nothing of it
    const kept = { by: "sylo", seq: 4, source: { app: "chat", by: "person" }, text: "Dex lives in San Francisco" } as Partial<Note>;
    const { host: h, asked } = host({ notes: [kept], name: "Dex", zone: "Europe/London" });
    await briefForecast(h, look, log);
    expect(asked).toEqual(["San Francisco"]);
  });

  it("takes the newest of the person's own notes, before an older home the brief still states", async () => {
    const older = { text: "Lives in London.", at: 1 } as Partial<Note>;
    const newer = { text: "Lives in San Francisco.", at: 2, changed: 5 } as Partial<Note>;
    const { host: h, asked } = host({ notes: [older, newer], home: "Lives in London.", zone: "Europe/London" });
    await briefForecast(h, look, log);
    expect(asked).toEqual(["San Francisco"]);
  });

  it("never takes a home from a note outside words, a sensitive note or a replaced one wrote", async () => {
    const notes = [
      { text: "Lives in Paris.", by: "sylo", seq: 4, outside: true, source: { app: "chat", by: "person" } },
      { text: "Lives in Rome.", by: "sylo", source: { app: "routine", by: "sylo" } },
      { text: "Lives in Oslo.", sensitive: true },
      { text: "Lives in Madrid.", faded: true },
    ] as Partial<Note>[];
    const { host: h, asked } = host({ notes, zone: "America/Los_Angeles" });
    await briefForecast(h, look, log);
    expect(asked).toEqual(["Los Angeles"]);
  });

  it("falls to the device's zone city, and a third person's home is not theirs", async () => {
    const { host: h, asked } = host({ home: "Mum lives in Leeds", zone: "America/Los_Angeles" });
    await briefForecast(h, look, log);
    expect(asked).toEqual(["Los Angeles"]);
  });

  it("says there is no place when none is known, and why when the forecast fails", async () => {
    expect(await briefForecast(host({ zone: "UTC" }).host, { ...look, zone: "UTC" }, log)).toEqual({ period: "day", noWeather: "place" });
    expect(await briefForecast(host({ zone: "Europe/Paris", forecast: "none" }).host, look, log)).toEqual({ period: "day", noWeather: "forecast" });
    expect(await briefForecast(host({ zone: "Europe/Paris", forecast: "throws" }).host, look, log)).toEqual({ period: "day", noWeather: "forecast" });
    expect(await briefForecast(host({ zone: "Europe/Paris", noFetch: true }).host, look, log)).toEqual({ period: "day", noWeather: "forecast" });
  });

  it("is nothing for a routine that is no brief slot", async () => {
    expect(await briefForecast(host({}).host, { period: undefined, page: true, zone: "UTC" }, log)).toEqual({});
  });
});

describe("the person's own place, for a map's lookups", () => {
  it("is what they set, else the home they stated, and never the network's guess or the device's zone", async () => {
    expect(await ownPlace(host({ set: "Lisbon", home: "You live in Austin." }).host)).toBe("Lisbon");
    expect(await ownPlace(host({ home: "You live in San Francisco.", zone: "America/Los_Angeles" }).host)).toBe("San Francisco");
    expect(await ownPlace(host({ zone: "America/Los_Angeles" }).host)).toBeUndefined();
  });
});
