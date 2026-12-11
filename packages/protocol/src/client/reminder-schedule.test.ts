// biome-ignore-all lint/security/noSecrets: ids and signed-intent stand-ins of a fixed shape, which only look random.
// A reminder's schedule and a routine's days of the month (client protocol, rules 114, 877 and 878; the key release spec's rule 8): carried from minor
// 155, left out of what a connection below it is sent, and refused when it names days and dates both.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { CODEC_MINOR, forMinor, frameMinor, PROTOCOL_MINOR, SCHEDULE_DATES_MINOR, type ServerFrame } from "./frames.ts";
import { SESSION_MINOR } from "./session.ts";

const WATER = { id: "m-abcdefg234", at: 1792800000000, zone: "Europe/Lisbon", text: "Drink water", schedule: { at: [480, 600, 720, 840, 960, 1080, 1200] } };
const RENT = { id: "m-hijklmn567", at: 1792886400000, zone: "Europe/Lisbon", text: "Pay rent", schedule: { at: [540], dates: [1, 15, -1] } };
const ONCE = { id: "m-opqrstu234", at: 1792900000000, zone: "Europe/Lisbon", text: "Call mom" };
const routine = (id: string, title: string, schedule: { tz: string; at: number[]; days?: number[]; dates?: number[] }) => ({
  routine: id,
  title,
  schedule,
  scopes: [{ scope: "core" as const, epoch: 7 }],
  root: "x3QlRm9yZXN0LWZvci10aGUtcm9vdC1pbnRlbnQtaWQ",
  intent: "UmVuZXdhbC1pbnRlbnQtaWQtZm9yLXRoZS1yb3V0aW4",
  exp: 1825848000000,
  state: "active" as const,
  next: 1791442800000,
});

describe("the schedule of a reminder", () => {
  it("is 155, with the protocol, the codec and the session at or above it", () => {
    expect(SCHEDULE_DATES_MINOR).toBe(155);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(SCHEDULE_DATES_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(PROTOCOL_MINOR);
    expect(SESSION_MINOR).toBe(PROTOCOL_MINOR);
  });

  it("goes to a connection of minor 155 whole, and to an older one without it", () => {
    const frame: ServerFrame = { type: "reminders", reminders: [WATER, RENT, ONCE] };
    expect(decodeServerFrame(encodeServerFrame(frame, SCHEDULE_DATES_MINOR))).toEqual({ ok: true, frame });
    const older = forMinor(frame, SCHEDULE_DATES_MINOR - 1);
    expect(older).toEqual({
      type: "reminders",
      reminders: [{ id: WATER.id, at: WATER.at, zone: WATER.zone, text: WATER.text }, { id: RENT.id, at: RENT.at, zone: RENT.zone, text: RENT.text }, ONCE],
    });
    expect(decodeServerFrame(encodeServerFrame(frame, SCHEDULE_DATES_MINOR - 1))).toEqual({ ok: true, frame: older });
    // A set with none is the same at every minor.
    const plain: ServerFrame = { type: "reminders", reminders: [ONCE] };
    expect(forMinor(plain, SCHEDULE_DATES_MINOR - 1)).toEqual(plain);
  });

  it("refuses a schedule that names weekdays and days of the month, or days of the month out of order", () => {
    for (const schedule of [
      { at: [540], days: [1], dates: [1] },
      { at: [540], dates: [15, 1] },
      { at: [540], dates: [-1, 1] },
      { at: [540], dates: [32] },
      { at: [540], dates: [0] },
      { at: [540, 540] },
      { at: [] },
    ]) {
      const frame = { type: "reminders", reminders: [{ ...RENT, schedule }] };
      expect(decodeServerFrame(JSON.stringify({ v: 1, ...frame })), JSON.stringify(schedule)).toMatchObject({ ok: false });
    }
  });
});

describe("a routine on days of the month", () => {
  const monthly = routine("AAECAwQFBgcICQoLDA0ODw", "Rent check", { tz: "Europe/Madrid", at: [540], dates: [1, 15] });
  const weekly = routine("AQIDBAUGBwgJCgsMDQ4PEA", "Morning briefing", { tz: "Europe/Madrid", at: [420], days: [1, 2, 3, 4, 5] });

  it("is listed to a connection of minor 155 and left out of the list of an older one, which could not show it", () => {
    const frame: ServerFrame = { type: "routines", routines: [monthly, weekly] };
    expect(decodeServerFrame(encodeServerFrame(frame, SCHEDULE_DATES_MINOR))).toEqual({ ok: true, frame });
    expect(forMinor(frame, SCHEDULE_DATES_MINOR - 1)).toEqual({ type: "routines", routines: [weekly] });
    const plain: ServerFrame = { type: "routines", routines: [weekly] };
    expect(forMinor(plain, SCHEDULE_DATES_MINOR - 1)).toEqual(plain);
  });

  it("makes a card whose schedule has dates one of minor 155", () => {
    const card = (schedule: { tz: string; at: number[]; days?: number[]; dates?: number[] }): ServerFrame => ({
      type: "card",
      cardId: "card-9",
      kind: "routine",
      state: "open",
      schedule,
      scopes: ["core"],
      expires: 1791374400000,
      runId: "run-3",
    });
    expect(frameMinor(card({ tz: "America/New_York", at: [540], dates: [-1] }))).toBe(SCHEDULE_DATES_MINOR);
    expect(frameMinor(card({ tz: "America/New_York", at: [540], days: [1] }))).toBeLessThan(SCHEDULE_DATES_MINOR);
    expect(decodeServerFrame(encodeServerFrame(card({ tz: "America/New_York", at: [540], dates: [-1] }), SCHEDULE_DATES_MINOR))).toMatchObject({ ok: true });
  });
});
