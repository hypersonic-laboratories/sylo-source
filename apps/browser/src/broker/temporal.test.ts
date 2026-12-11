import { describe, expect, it } from "vitest";
import { temporalValue } from "./temporal.ts";

describe("temporalValue", () => {
  it.each([
    ["19:30", "19:30"],
    ["7:30 PM", "19:30"],
    ["07:30P", "19:30"],
    ["7:30pm", "19:30"],
    ["12:05 AM", "00:05"],
    ["12:05 pm", "12:05"],
    ["1930", "19:30"],
    ["9", "09:00"],
    ["", ""],
  ])("reads %j as a time %j", (text, value) => {
    expect(temporalValue("time", text)).toBe(value);
  });

  it.each(["25:00", "13:00 PM", "19:60", "noon", "7:3"])("does not read %j as a time", (text) => {
    expect(temporalValue("time", text)).toBeUndefined();
  });

  it("reads dates, months and local date-times", () => {
    expect(temporalValue("date", "2026-11-14")).toBe("2026-11-14");
    expect(temporalValue("date", "11/4/2026")).toBe("2026-11-04");
    expect(temporalValue("date", "2026-02-30")).toBeUndefined();
    expect(temporalValue("month", "2026-3")).toBe("2026-03");
    expect(temporalValue("datetime-local", "2026-11-14 7:30 PM")).toBe("2026-11-14T19:30");
    expect(temporalValue("datetime-local", "2026-11-14T19:30")).toBe("2026-11-14T19:30");
  });
});
