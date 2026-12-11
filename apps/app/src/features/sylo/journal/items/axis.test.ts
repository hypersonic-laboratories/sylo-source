// The words under a chart: "Now" never sits over an hour, wherever the clock is.
import { describe, expect, it } from "vitest";

import { type AxisTick, axisScale, axisTicks } from "./axis";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

const HOURS: AxisTick[] = [
  { id: "h0", at: 0.5 / 24, text: "12 AM", align: "start" },
  { id: "h6", at: 6.5 / 24, text: "6 AM", align: "start" },
  { id: "h12", at: 12.5 / 24, text: "12 PM", align: "start" },
  { id: "h18", at: 18.5 / 24, text: "6 PM", align: "start" },
];
const ids = (a: ReturnType<typeof axisTicks>) => a.shown.map((p) => p.id);

describe("the axis under a chart", () => {
  it("draws every label when nothing is near Now", () => {
    expect(ids(axisTicks(HOURS, { width: 342, scale: 1, now: 11 / 24 }))).toEqual(["h0", "h6", "h12", "h18"]);
    expect(ids(axisTicks(HOURS, { width: 342, scale: 1 }))).toEqual(["h0", "h6", "h12", "h18"]);
  });

  it("leaves out the hour that Now lands on, at the phone's width and at the largest text", () => {
    // 12:10 PM, the case the Today shot showed as "Now12 PM"
    for (const scale of [1, 1.3]) {
      const axis = axisTicks(HOURS, { width: 342, scale, now: (12 * 60 + 10) / 1440 });
      expect(ids(axis)).not.toContain("h12");
      expect(axis.now).toBeDefined();
    }
  });

  it("does this for any hour, not for 12 PM only", () => {
    for (const [hour, id] of [
      [0, "h0"],
      [6, "h6"],
      [18, "h18"],
    ] as const) {
      const axis = axisTicks(HOURS, { width: 342, scale: 1, now: (hour * 60 + 20) / 1440 });
      expect(ids(axis)).not.toContain(id);
    }
  });

  it("keeps an hour that Now only comes near, and drops one that it touches", () => {
    // Now at 4:30 AM is clear of 12 AM and 6 AM; Now at 6 AM is on 6 AM
    expect(ids(axisTicks(HOURS, { width: 342, scale: 1, now: 4.5 / 24 }))).toEqual(["h0", "h6", "h12", "h18"]);
    expect(ids(axisTicks(HOURS, { width: 342, scale: 1, now: 6 / 24 }))).not.toContain("h6");
  });

  it("slides Now back inside the chart at either end", () => {
    const late = axisTicks(HOURS, { width: 342, scale: 1, now: 0.999 });
    expect((late.now?.left ?? 0) + 3 * 6.6).toBeLessThanOrEqual(342);
    const early = axisTicks(HOURS, { width: 342, scale: 1, now: 0 });
    expect(early.now?.left).toBe(0);
  });

  it("keeps labels from touching each other when there is little room", () => {
    const axis = axisTicks(HOURS, { width: 120, scale: 1.3, now: 0.3 });
    const lefts = axis.shown.map((p) => p.left);
    for (let i = 1; i < lefts.length; i++) expect((lefts[i] ?? 0) - (lefts[i - 1] ?? 0)).toBeGreaterThan(0);
  });

  it("draws nothing before the chart has a width", () => {
    expect(axisTicks(HOURS, { width: 0, scale: 1, now: 0.5 }).shown).toEqual([]);
  });

  it("keeps all twelve month numbers of a year under its bars on a phone, at the system's text size and a larger one", () => {
    const months: AxisTick[] = Array.from({ length: 12 }, (_, i) => ({ id: `m${i + 1}`, at: (i + 0.5) / 12, text: String(i + 1), align: "middle" as const }));
    for (const scale of [1, 1.3]) {
      const axis = axisTicks(months, { width: 342, scale });
      expect(axis.shown.map((p) => p.id)).toEqual(months.map((m) => m.id));
    }
  });

  it("measures the words at the caption's own largest size, so a year keeps all twelve numbers at the largest system text sizes", () => {
    const months: AxisTick[] = Array.from({ length: 12 }, (_, i) => ({ id: `m${i + 1}`, at: (i + 0.5) / 12, text: String(i + 1), align: "middle" as const }));
    expect(axisScale(2, 1.2)).toBe(1.2);
    expect(axisScale(1, 1.2)).toBe(1);
    expect(axisScale(3, undefined)).toBe(3);
    for (const fontScale of [1.5, 2, 3.1]) {
      expect(axisTicks(months, { width: 342, scale: axisScale(fontScale, 1.2) }).shown).toHaveLength(12);
    }
  });

  it("the chart measures at that capped size, from the caption style's own cap", () => {
    const charts = fs.readFileSync(new URL("../ui/charts.tsx", import.meta.url), "utf8");
    expect(charts).toContain("axisScale(useFontScale(), typeScale.caption2.maxFontSizeMultiplier)");
  });
});
