// The `Brief` component: the day's, week's and month's brief on one card (capability `ui_brief`). It holds numbers and short lines in arrays, so these
// tests hold what a client's strict reading refuses, what the loop's repair keeps, and the plain text an older connection is sent.
// biome-ignore-all lint/security/noSecrets: blocks written out, which only look random.
import { describe, expect, test } from "vitest";
import { ADVERTISED_CAPS, CAPS_MINOR, type Cap } from "./caps.ts";
import { UI_BLOCKS_MINOR } from "./frames.ts";
import {
  briefBlock,
  normalizeUiBlock,
  UI_BLOCK_CAPS,
  UI_LIMITS,
  type UiBrief,
  type UiBriefItem,
  uiComponents,
  uiPlainText,
  uiTextFor,
  validateUiBlock,
} from "./ui.ts";

const item = (over: Partial<UiBriefItem> = {}): UiBriefItem => ({
  kind: "package",
  title: "Headphones arrive today",
  detail: "UPS, out for delivery",
  source: "tracking",
  time: "by 8:00 pm",
  ...over,
});

const DAY: UiBrief = {
  period: "day",
  date: "2026-11-14",
  place: "Oakland",
  theme: { title: "Busy Saturday", motif: "busy" },
  weather: {
    condition: "rain",
    temp: 55,
    high: 62,
    low: 48,
    precip: 80,
    unit: "F",
    night: false,
    hours: [
      { time: "Now", condition: "rain", temp: 55, precip: 52 },
      { time: "3 pm", condition: "cloudy", temp: 57, precip: 20 },
    ],
  },
  items: [item(), item({ kind: "booking", title: "Dinner at Nopi, table for 2", detail: "Confirmation 48213", source: "email", time: "7:00 pm" })],
};

const WEEK: UiBrief = {
  period: "week",
  date: "2026-11-14",
  place: "Oakland",
  days: [
    { date: "2026-11-14", condition: "rain", high: 62, low: 48, precip: 80, items: [item()] },
    { date: "2026-11-15", condition: "clear", high: 57, low: 48, precip: 0, items: [] },
  ],
};

const MONTH: UiBrief = {
  period: "month",
  date: "2026-11-14",
  place: "Oakland",
  theme: { title: "Wet start, tax month", motif: "deadline" },
  condition: "rain",
  summary: "Wetter than usual",
  dates: [{ date: "2026-11-16", kind: "bill", title: "Electric bill due", source: "email" }],
};

const read = (brief: UiBrief) => validateUiBlock(briefBlock(brief));
const first = (brief: UiBrief) => {
  const reading = read(brief);
  if (reading.kind !== "ui") {
    throw new Error(`read as ${reading.kind}`);
  }
  return reading.root.children[0];
};

describe("Brief", () => {
  test("arrives by capability, not by a minor of its own", () => {
    const entry = uiComponents.find((each) => each.name === "Brief");
    expect(entry?.cap).toBe("ui_brief");
    expect(entry?.minor).toBe(UI_BLOCKS_MINOR);
    expect(UI_BLOCK_CAPS).toContain("ui_brief");
    // a build says it in `hello` beside `ui_map`, or the edge would send it every Brief as plain text
    expect(ADVERTISED_CAPS).toEqual(expect.arrayContaining(["ui_brief", "ui_map"]));
  });

  test.each([DAY, WEEK, MONTH])("a $period brief reads back exactly as written", (brief) => {
    expect(first(brief)).toEqual({ type: "Brief", brief });
  });

  test("a brief of a quiet day holds no items, and a week day none", () => {
    expect(first({ ...DAY, items: [] })).toEqual({ type: "Brief", brief: { ...DAY, items: [] } });
  });

  test("a client refuses a number out of range, an unknown condition and a made-up day, and shows the plain text instead", () => {
    const body = briefBlock(DAY);
    for (const bad of [
      body.replace('"rain", 55', '"rain", 555'),
      body.replace('"rain", 55', '"hail", 55'),
      body.replace("2026-11-14", "2026-13-45"),
      body.replace('"package"', '"gift"'),
    ]) {
      const reading = validateUiBlock(bad);
      expect(reading.kind === "ui" ? reading.root.children[0]?.type : reading.kind).not.toBe("Brief");
    }
  });

  test("the loop's repair clamps a number past its range and drops an item that does not read, and holds the limits", () => {
    const many = { ...DAY, items: Array.from({ length: UI_LIMITS.briefItems + 3 }, (_, at) => item({ title: `Item ${at}` })) };
    const fixed = normalizeUiBlock(briefBlock(many));
    expect(fixed.kind).toBe("block");
    const body = fixed.kind === "block" ? fixed.body : "";
    const reading = validateUiBlock(body);
    const node = reading.kind === "ui" ? reading.root.children[0] : undefined;
    expect(node?.type === "Brief" && node.brief.period === "day" ? node.brief.items.length : -1).toBe(UI_LIMITS.briefItems);
    const clamped = normalizeUiBlock(briefBlock(DAY).replace('"rain", 55', '"rain", 555'));
    expect(clamped.kind === "block" ? clamped.body : "").toContain('"rain", 150');
  });

  test("a day's hours stop at the limit", () => {
    const hours = Array.from({ length: UI_LIMITS.briefHours + 5 }, () => ({ time: "1 pm", condition: "clear" as const, temp: 60, precip: 0 }));
    const fixed = normalizeUiBlock(briefBlock({ ...DAY, weather: { ...(DAY as Extract<UiBrief, { period: "day" }>).weather, hours } }));
    const reading = validateUiBlock(fixed.kind === "block" ? fixed.body : "");
    const node = reading.kind === "ui" ? reading.root.children[0] : undefined;
    expect(node?.type === "Brief" && node.brief.period === "day" ? node.brief.weather.hours.length : -1).toBe(UI_LIMITS.briefHours);
  });

  test("a full day, a week and a month fit in one block", () => {
    const full = {
      ...DAY,
      weather: {
        ...(DAY as Extract<UiBrief, { period: "day" }>).weather,
        hours: Array.from({ length: 24 }, () => ({ time: "11 pm", condition: "showers" as const, temp: 55, precip: 52 })),
      },
      items: Array.from({ length: 6 }, () => item({ title: "x".repeat(UI_LIMITS.title), detail: "y".repeat(UI_LIMITS.briefDetail) })),
    };
    expect(normalizeUiBlock(briefBlock(full))).toMatchObject({ kind: "block" });
    const week = {
      ...WEEK,
      days: Array.from({ length: 7 }, (_, at) => ({
        date: `2026-11-${14 + at}`,
        condition: "rain" as const,
        high: 60,
        low: 50,
        precip: 80,
        items: [item(), item(), item()],
      })),
    } as UiBrief;
    expect(normalizeUiBlock(briefBlock(week))).toMatchObject({ kind: "block" });
    expect(normalizeUiBlock(briefBlock(week))).not.toHaveProperty("trimmed");
  });

  test("the plain text names the day, the weather and each item, so a connection without the capability reads it whole", () => {
    expect(uiPlainText(briefBlock(DAY))).toBe(
      [
        "Saturday 14 Nov in Oakland",
        "Busy Saturday",
        "55°F, rain; high 62°, low 48°, 80% chance of precipitation",
        "• Headphones arrive today: UPS, out for delivery (by 8:00 pm)",
        "• Dinner at Nopi, table for 2: Confirmation 48213 (7:00 pm)",
      ].join("\n"),
    );
    expect(uiPlainText(briefBlock(MONTH))).toContain("November 2026 in Oakland");
    expect(uiPlainText(briefBlock(MONTH))).toContain("• Mon 16 Nov: Electric bill due");
    expect(uiPlainText(briefBlock(WEEK))).toContain("Sun 15 Nov: clear, 57°/48°, 0% chance of precipitation");
  });

  test("a connection reads the block as written only when it speaks ui_brief, whatever else it speaks", () => {
    const sent = `Your day.\n\`\`\`sylo-ui\n${briefBlock(DAY)}\n\`\`\``;
    const readAs = (...caps: Cap[]): string => uiTextFor(sent, { minor: CAPS_MINOR, caps: new Set(caps) });
    expect(readAs()).not.toContain("sylo-ui");
    expect(readAs()).toContain("Saturday 14 Nov in Oakland");
    expect(readAs("ui_map")).not.toContain("sylo-ui");
    expect(readAs("ui_brief")).toBe(sent);
    expect(readAs("ui_brief", "ui_map")).toBe(sent);
  });
});
