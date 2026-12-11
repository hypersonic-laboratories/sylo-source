/**
 * The person's own clock, for the hours of a day. A day key comes from your Sylo (the zone it keeps for the person, `hello`'s `zone`, client protocol
 * rule 246), so an hour has to be read in that zone too. The wire carries no zone, but each item carries the day it belongs to and the instant it was
 * made, and that is enough to read the clock by:
 *
 *   1. When every item lands on its day read on this device's own clock (each instant with its own offset, so a daylight-saving change inside the day
 *      is honoured), the device is in the person's zone and that clock is used as it is. This is the usual case.
 *   2. Otherwise (a traveller, the device set to another zone) the one fixed offset that puts every item on its day is inferred, whole hours first,
 *      then half hours, then quarter hours, nearest the device's own.
 *
 *   const clock = clockFor("2026-11-04", items.map((i) => i.at), deviceOffset, now)   // (at) => minutes east of UTC at that instant
 *   hourIn(at, clock)                                               // 0 to 23
 */

const MIN = 60_000;
const DAY_MIN = 1440;

/** Minutes east of UTC this device's clock is at, at an instant. */
export const deviceOffset = (at: number): number => -new Date(at).getTimezoneOffset();

const dayStartUtc = (day: string): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / MIN;

/** A clock: the person's minutes east of UTC at an instant. */
export type Clock = (at: number) => number;

const fixed = new Map<number, Clock>();
/** A clock that stays at one offset (the same function for the same offset, so a screen that keeps it does not redraw for nothing). */
export const fixedClock = (offset: number): Clock => {
  let clock = fixed.get(offset);
  if (!clock) {
    clock = () => offset;
    fixed.set(offset, clock);
  }
  return clock;
};

/**
 * The person's clock on `day`, from the instants known to fall on it (the items made that day, and the lines of a conversation held on it). With none,
 * or when they fit no single offset (a day that crossed a clock change, read from another zone), the device's own.
 *
 * `now` is a weaker witness than those: it says where the clock is, not where anything was made, and a screen kept open past the end of the day (or a
 * `today` the wire has not moved on yet) holds a `now` that is no longer on the day. So it never decides whether the device is in the person's zone, and
 * it only narrows an inference the instants made already, never emptying it. A label for an instant that was made must not change as `now` goes by.
 */
export function clockFor(day: string, instants: readonly number[], device: Clock = deviceOffset, now?: number): Clock {
  if (instants.length === 0 && now === undefined) return device;
  const start = dayStartUtc(day);
  const lands = (at: number, offset: number) => {
    const m = Math.floor(at / MIN) + offset;
    return m >= start && m < start + DAY_MIN;
  };
  // the device is in the person's zone when every instant is on its day by the device's own clock at that instant (with nothing made yet, `now` is all there is to go by)
  const witnesses = instants.length > 0 ? instants : now === undefined ? [] : [now];
  if (witnesses.every((at) => lands(at, device(at)))) return device;
  // at/MIN + offset must land in [start, start + 1440): so offset is in [start - at, start + 1440 - at)
  const window = (list: readonly number[]) => {
    let lo = Number.NEGATIVE_INFINITY;
    let hi = Number.POSITIVE_INFINITY;
    for (const at of list) {
      const m = at / MIN;
      lo = Math.max(lo, start - m);
      hi = Math.min(hi, start + DAY_MIN - m);
    }
    return { lo, hi };
  };
  let { lo, hi } = window(witnesses);
  if (instants.length > 0 && now !== undefined) {
    const narrowed = window([...instants, now]);
    if (narrowed.lo < narrowed.hi) ({ lo, hi } = narrowed);
  }
  if (lo >= hi) return device;
  const near = device(witnesses[0] ?? Date.now());
  // real zones sit on whole hours, then half and quarter hours: the one inside the allowed run that is nearest the device's
  for (const step of [60, 30, 15]) {
    const first = Math.ceil(lo / step) * step;
    const last = Math.ceil(hi / step) * step - step;
    if (first <= last) return fixedClock(Math.min(Math.max(Math.round(near / step) * step, first), last));
  }
  return fixedClock(Math.min(Math.max(near, lo), hi - 1));
}

/** Minutes since midnight, on the person's clock. */
export function minuteIn(at: number, clock: Clock): number {
  const m = Math.floor(at / MIN) + clock(at);
  return ((m % DAY_MIN) + DAY_MIN) % DAY_MIN;
}

/** The hour, 0 to 23, on the person's clock. */
export const hourIn = (at: number, clock: Clock): number => Math.floor(minuteIn(at, clock) / 60);

/** "9:41 AM", on the person's clock. */
export function clockIn(at: number, clock: Clock): string {
  const m = minuteIn(at, clock);
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
