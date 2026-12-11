import { describe, expect, test } from "vitest";
import {
  CALL_CAP_MINUTES,
  capPlan,
  DEFAULT_RATES,
  dueCapStep,
  hasStartReserve,
  LINE_TIME_LIMIT_SECONDS,
  meterAnswer,
  meterHangup,
  meterTick,
  nextCapAt,
  readCallRates,
  shouldWrapUp,
  startMeter,
  startReserveUsd,
  TICK_MS,
} from "./meter.ts";

const rates = DEFAULT_RATES;
const close = (value: number, expected: number): void => expect(value).toBeCloseTo(expected, 9);

describe("rates", () => {
  test("default to the design's figures", () => {
    expect(readCallRates({})).toEqual({ lineUsdPerMin: 0.0625, ringUsdPerMin: 0.002, lookupUsd: 0.0055, amdUsd: 0.0065, fullUsdPerMin: 0.075 });
  });

  test("take an override above 0 and at most 10, and ignore anything else", () => {
    expect(readCallRates({ CALL_LINE_USD_PER_MIN: "0.08" }).lineUsdPerMin).toBe(0.08);
    for (const bad of ["0", "-1", "625", "abc", "", " ", "Infinity"]) {
      expect(readCallRates({ CALL_LINE_USD_PER_MIN: bad }).lineUsdPerMin).toBe(0.0625);
    }
  });
});

describe("the start reserve", () => {
  test("is three full minutes, and the person needs at least that left", () => {
    close(startReserveUsd(rates), 0.225);
    expect(hasStartReserve(0.225, rates)).toBe(true);
    expect(hasStartReserve(0.2249, rates)).toBe(false);
    expect(hasStartReserve(Number.NaN, rates)).toBe(false);
  });
});

describe("booking a call", () => {
  const dialed = 1_000_000;

  test("books the ring, the machine check and the first minute at the answer", () => {
    const { state, usd } = meterAnswer(startMeter(dialed), dialed + 15_000, rates);
    close(usd, 0.25 * 0.002 + 0.0065 + 0.0625);
    expect(state).toMatchObject({ answeredAt: dialed + 15_000, bookedMs: 60_000 });
    expect(meterAnswer(state, dialed + 20_000, rates).usd).toBe(0);
  });

  test("books the line time past what was booked at each tick, and nothing inside the first minute", () => {
    const answered = meterAnswer(startMeter(dialed), dialed, rates).state;
    expect(meterTick(answered, dialed + TICK_MS, rates).usd).toBe(0);
    const at90 = meterTick(answered, dialed + 90_000, rates);
    close(at90.usd, 0.5 * 0.0625);
    const at120 = meterTick(at90.state, dialed + 120_000, rates);
    close(at120.usd, 0.5 * 0.0625);
    expect(meterTick(at120.state, dialed + 110_000, rates).usd).toBe(0);
    expect(meterTick(startMeter(dialed), dialed + 120_000, rates).usd).toBe(0);
  });

  test("books the rest at the hang-up from the vendor's duration, never less than a minute and never a refund", () => {
    const answered = meterAnswer(startMeter(dialed), dialed, rates).state;
    const ticked = meterTick(answered, dialed + 150_000, rates).state;
    close(meterHangup(ticked, { at: dialed + 160_000, durationSeconds: 170 }, rates).usd, (20 / 60) * 0.0625);
    expect(meterHangup(ticked, { at: dialed + 160_000, durationSeconds: 140 }, rates).usd).toBe(0);
    expect(meterHangup(answered, { at: dialed + 20_000, durationSeconds: 20 }, rates).usd).toBe(0);
    close(meterHangup(answered, { at: dialed + 120_000 }, rates).usd, 0.0625);
  });

  test("books only the ring for a call never answered, and nothing after the hang-up", () => {
    const ended = meterHangup(startMeter(dialed), { at: dialed + 30_000 }, rates);
    close(ended.usd, 0.5 * 0.002);
    expect(ended.state.closed).toBe(true);
    expect(meterHangup(ended.state, { at: dialed + 60_000 }, rates).usd).toBe(0);
    expect(meterAnswer(ended.state, dialed + 60_000, rates).usd).toBe(0);
    expect(meterTick(ended.state, dialed + 60_000, rates).usd).toBe(0);
  });

  test("costs about 30 cents for four minutes and about a dollar ten for the full fifteen, model turns included", () => {
    const four = 4 * rates.fullUsdPerMin;
    const fifteen = 15 * rates.fullUsdPerMin + rates.amdUsd + rates.lookupUsd;
    expect(four).toBeCloseTo(0.3, 2);
    expect(fifteen).toBeCloseTo(1.14, 2);
  });
});

describe("the wrap-up", () => {
  test("comes with a limit hit or less than a full minute left", () => {
    expect(shouldWrapUp({ limited: true, leftUsd: 10 }, rates)).toBe(true);
    expect(shouldWrapUp({ limited: false, leftUsd: 0.074 }, rates)).toBe(true);
    expect(shouldWrapUp({ limited: false, leftUsd: 0.075 }, rates)).toBe(false);
    expect(shouldWrapUp({ limited: false, leftUsd: Number.NaN }, rates)).toBe(true);
  });
});

describe("the cap", () => {
  test("wraps up at 13:30, says goodbye at 14:30 and hangs up at 15:00, with the line's own limit behind it", () => {
    expect(capPlan(15)).toEqual({ wrapUpAt: 810_000, goodbyeAt: 870_000, hangupAt: 900_000 });
    expect(LINE_TIME_LIMIT_SECONDS).toBe(945);
  });

  test("never passes 15 minutes, and keeps a short call's steps inside it", () => {
    expect(capPlan(60)).toEqual(capPlan(CALL_CAP_MINUTES));
    expect(capPlan(Number.NaN)).toEqual(capPlan(CALL_CAP_MINUTES));
    expect(capPlan(10)).toEqual({ wrapUpAt: 510_000, goodbyeAt: 570_000, hangupAt: 600_000 });
    expect(capPlan(1)).toEqual({ wrapUpAt: 30_000, goodbyeAt: 45_000, hangupAt: 60_000 });
    expect(capPlan(0)).toEqual(capPlan(1));
  });

  test("takes each step once, in order, and the latest when several are due", () => {
    const plan = capPlan(15);
    expect(dueCapStep(plan, 800_000, undefined)).toBeUndefined();
    expect(dueCapStep(plan, 810_000, undefined)).toBe("wrap-up");
    expect(dueCapStep(plan, 820_000, "wrap-up")).toBeUndefined();
    expect(dueCapStep(plan, 880_000, "wrap-up")).toBe("goodbye");
    expect(dueCapStep(plan, 905_000, undefined)).toBe("hangup");
    expect(dueCapStep(plan, 999_000, "hangup")).toBeUndefined();
    expect(nextCapAt(plan, undefined)).toBe(810_000);
    expect(nextCapAt(plan, "goodbye")).toBe(900_000);
    expect(nextCapAt(plan, "hangup")).toBeUndefined();
  });
});
