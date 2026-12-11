/**
 * What the recording strip says and draws, as pure functions (tested): the meter's height from a dBFS reading, the clock, and how many
 * bars fit. Plain TypeScript, so a take is understood without a device.
 */

/**
 * The window the meter spends its height on, in dBFS, for an RMS reading (the web's analyser): a quiet room sits about -45, speech about -24
 * and loud syllables about -14.
 */
export const RMS_WINDOW = { floor: -48, ceil: -10 } as const;
/**
 * Android's reading is the PEAK amplitude since the last read, about 10 dB above the RMS of the same sound, so its window is lifted by that
 * much; without it every syllable pins the bar at full height and the strip stops telling speech from shouting.
 */
export const PEAK_WINDOW = { floor: -40, ceil: -2 } as const;

export type DbWindow = { readonly floor: number; readonly ceil: number };

/** A dBFS reading as a drawable 0 to 1. -160 (a recorder's silence) and anything missing are 0. */
export function levelFromDb(db: number | undefined | null, window: DbWindow = RMS_WINDOW): number {
  if (typeof db !== "number" || !Number.isFinite(db) || db <= -159) return 0;
  return Math.max(0, Math.min(1, (db - window.floor) / (window.ceil - window.floor)));
}

/** m:ss, the only format a voice message is ever long enough to need. */
export function elapsedLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * One bar is this much of the take, however fast frames or meter reads come: 10 bars a second, so with a 5.5 pt pitch the strip scrolls at
 * 55 pt a second, as ChatGPT's and iMessage's do.
 */
export const BAR_MS = 100;

/** The bars' pitch and width in pt: the strip fills its box with as many as fit. */
export const BAR_PITCH = 5.5;
export const BAR_WIDTH = 3;

/** How many bars fit `width`, bounded so the strip always reads as one. */
export function barCount(width: number): number {
  if (!(width > 0)) return 30;
  const fits = Math.floor((width + BAR_PITCH - BAR_WIDTH) / BAR_PITCH);
  return Math.max(12, Math.min(200, fits));
}

/** A bar never drops below a dot. */
export const REST = 0.1;

/** One meter step: fast up, slow down, never below a dot. */
export function smooth(previous: number, read: number): number {
  const target = Math.max(REST, Math.min(1, Number.isFinite(read) ? read : 0));
  return previous + (target - previous) * (target > previous ? 0.92 : 0.32);
}

/** Pushes one reading on the end of a history of `count` bars, dropping the oldest: the strip scrolls right to left. */
export function pushLevel(history: readonly number[], count: number, read: number): number[] {
  const last = history.at(-1) ?? REST;
  const next = [...history.slice(Math.max(0, history.length - count + 1)), smooth(last, read)];
  return next.length >= count ? next : [...Array.from({ length: count - next.length }, () => REST), ...next];
}

/**
 * A fixed set of bar heights (0.15 to 1) for a clip, the same on every device and every draw: a small seeded pattern, because the clip's
 * bytes are not decoded for a picture. `seed` is the clip's id; `ms` shapes how many bars are drawn.
 */
export function clipBars(seed: string, count: number): number[] {
  let state = 2166136261;
  for (const ch of seed) state = Math.imul(state ^ ch.codePointAt(0)!, 16777619) >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  let slow = next();
  return Array.from({ length: count }, (_, i) => {
    // a slow wander with a little grain, so it reads as speech rather than noise
    slow = slow * 0.7 + next() * 0.3;
    const grain = next();
    const swell = 0.55 + 0.45 * Math.sin((i / Math.max(1, count - 1)) * Math.PI);
    return Math.max(0.15, Math.min(1, (0.25 + slow * 0.75) * (0.6 + grain * 0.4) * swell + 0.1));
  });
}

/** How many bars a bubble draws for a clip of `ms`: more for a longer one, within what fits. */
export function clipBarCount(ms: number): number {
  return Math.max(18, Math.min(40, Math.round(ms / 400)));
}

/**
 * The bars' heights fitted to `count` bars: the most recent history kept, padded with dots at the left. Never touches `history`: a shared value
 * freezes the array it was given in a debug build, and the next step must not write to it.
 */
export function fitHistory(history: readonly number[], count: number): number[] {
  const kept = history.slice(-count);
  return [...Array.from({ length: Math.max(0, count - kept.length) }, () => REST), ...kept];
}

/** The history one step on: the oldest bar leaves, `next` joins at the right. A new array each time, for the reason `fitHistory` gives. */
export function scrolled(history: readonly number[], next: number): number[] {
  return [...history.slice(1), next];
}

/**
 * The bars of a stopped take, from the loudness kept while it ran: `count` bars, each the loudest moment of its share of the take, scaled so
 * the take's loudest reads full height (a quiet speaker's take still shows its shape). Never below a dot.
 */
export function barsOf(levels: readonly number[], count: number): number[] {
  if (count <= 0) return [];
  if (levels.length === 0) return Array.from({ length: count }, () => REST);
  const loudest = Math.max(0.35, ...levels);
  return Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * levels.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / count));
    let top = 0;
    for (let at = from; at < Math.min(to, levels.length); at += 1) top = Math.max(top, levels[at] ?? 0);
    return Math.max(REST, Math.min(1, top / loudest));
  });
}
