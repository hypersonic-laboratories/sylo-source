/**
 * How often the celebration may play, as data: the tuning table and the rules that read it, plain functions so every one is tested without a
 * screen (./pacing.test.ts). The queue (./queue) says what a burst's one card shows; this says when a burst may start.
 *
 *   const at = startsAt(record, { now, exempt })   // when the next burst may begin (ms since the epoch; `now` when it may at once)
 *   record = endBurst(record, { now, exempt })     // a card was kept and has gone: the cooldown starts, the day's count moves
 *
 * - A burst is everything earned within one settle window (`SETTLE_MS`) and plays as one card, the highest sticker as its hero.
 * - A cooldown (`cooldownMs`) holds the next burst after the last card went; the time it went is kept on the device, so a relaunch
 *   doesn't reset it. Stickers earned meanwhile wait and play as the next burst.
 * - At most `dailyBursts` bursts a local day. Past it, what waits plays at the first moment of the next day on one summary card.
 * - Small stickers (`demoted`) never call a burst: they ride along in the next one something bigger calls, or on the next summary card.
 * - Exempt: while onboarding, the card that introduces the book, and a burst led by a Hello sticker in the first minutes after onboarding.
 * The record holds times and a count only, never a sticker id.
 */
import { stickerFor } from "@sylo/protocol/client/stickers";

import type { QueuedSticker } from "./queue";

export const PACING = {
  /** Between the end of one burst's card and the start of the next. */
  cooldownMs: 90_000,
  /** The most bursts a local day (exempt ones don't count). */
  dailyBursts: 4,
  /** After onboarding ends, a burst led by a Hello sticker still ignores the cooldown for this long. */
  helloWindowMs: 10 * 60_000,
  /** Small stickers: earned at once and in the book at once, never the reason for a card. */
  demoted: ["mem-noted"] as readonly string[],
  /** Which pack leads a burst, first first (a pack this build doesn't know comes last). */
  heroOrder: ["hello", "connections", "everyday", "memory"] as readonly string[],
} as const;

/** What the device remembers between launches. */
export type PacingRecord = {
  /** When the last burst's card went (ms since the epoch); 0 before any. */
  readonly lastEndAt: number;
  /** The local day `bursts` counts (YYYY-MM-DD). */
  readonly day: string;
  /** Bursts played that day, exempt ones apart. */
  readonly bursts: number;
  /** When onboarding last ended on this device; 0 where it didn't end here. */
  readonly onboardedAt: number;
};

export const NO_PACING: PacingRecord = Object.freeze({ lastEndAt: 0, day: "", bursts: 0, onboardedAt: 0 });

/** Whether a sticker is too small to call a burst. */
export function isDemoted(id: string): boolean {
  return PACING.demoted.includes(id);
}

/** The sticker that leads a burst: the pack first in `heroOrder`, then the one earned first. */
export function heroOf(leads: readonly QueuedSticker[]): QueuedSticker | undefined {
  const rank = (each: QueuedSticker) => {
    const at = PACING.heroOrder.indexOf(stickerFor(each.id)?.pack ?? "");
    return at < 0 ? PACING.heroOrder.length : at;
  };
  return leads.reduce<QueuedSticker | undefined>(
    (best, each) => (best === undefined || rank(each) < rank(best) || (rank(each) === rank(best) && each.at < best.at) ? each : best),
    undefined,
  );
}

/** Whether a sticker is of the Hello pack. */
export function isHello(id: string): boolean {
  return stickerFor(id)?.pack === "hello";
}

/** The start of the local day `ms` falls in. */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** The start of the local day after `ms`'s (a calendar step, so a day with a clock change is as long as it is). */
export function startOfNextDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

function dayOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Non-exempt bursts played so far on `now`'s local day. */
export function burstsToday(record: PacingRecord, now: number): number {
  return record.day === dayOf(now) ? record.bursts : 0;
}

/** Whether this burst ignores the cooldown and the cap. */
export function isExempt(
  { onboarding, introduces, hello }: { onboarding: boolean; introduces: boolean; hello: boolean },
  record: PacingRecord,
  now: number,
): boolean {
  if (onboarding || introduces) return true;
  return hello && record.onboardedAt > 0 && now >= record.onboardedAt && now - record.onboardedAt < PACING.helloWindowMs;
}

/** When the next burst may begin: at once for an exempt one, else after the cooldown, and at the next day's start once the day is full. */
export function startsAt(record: PacingRecord, { now, exempt }: { now: number; exempt: boolean }): number {
  if (exempt) return now;
  // a clock set back must never hold a burst longer than the cooldown
  const cooled = Math.min(record.lastEndAt, now) + PACING.cooldownMs;
  const full = burstsToday(record, now) >= PACING.dailyBursts;
  return Math.max(now, cooled, full ? startOfNextDay(now) : 0);
}

/** A burst's card was kept and has gone. */
export function endBurst(record: PacingRecord, { now, exempt }: { now: number; exempt: boolean }): PacingRecord {
  const today = burstsToday(record, now);
  return { ...record, lastEndAt: now, day: dayOf(now), bursts: exempt ? today : today + 1 };
}

/** Onboarding ended on this device at `now`: the Hello window opens. */
export function onboardingEnded(record: PacingRecord, now: number): PacingRecord {
  return { ...record, onboardedAt: now };
}

/** Whether a burst of these stickers is a late one: something in it was earned on an earlier day, so it plays as one summary card. */
export function isLate(stickers: readonly QueuedSticker[], now: number): boolean {
  const today = startOfDay(now);
  return stickers.some((each) => each.at < today);
}

/** The record as stored (a JSON string), whatever it holds: a record that doesn't read is no record. */
export function parsePacing(raw: string | null | undefined): PacingRecord {
  if (!raw) return NO_PACING;
  try {
    const v = JSON.parse(raw) as Partial<Record<keyof PacingRecord, unknown>>;
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0);
    return {
      lastEndAt: num(v.lastEndAt),
      day: typeof v.day === "string" ? v.day.slice(0, 10) : "",
      bursts: Math.min(num(v.bursts), 1000),
      onboardedAt: num(v.onboardedAt),
    };
  } catch {
    return NO_PACING;
  }
}
