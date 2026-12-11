/**
 * Sylo's sky: the website's time-of-day sky (sylo-site src/v2/site.css `.sky-layer`, kit.js `night()`), for the "Sylo" appearance. The day is one
 * number, v, read off the local clock: 0 before dawn, 1 dawn, 2 morning, 3 noon, 4 afternoon, 5 golden hour, 6 dusk, 7 night, 8 the dark beyond it,
 * then round to the next dawn. Between two keys the sky is a blend of both (in OKLab), so it changes the way a real one does, never in a step.
 *
 *   skyAt(new Date(), { dim })   // the gradient, the words' tone, the sun, the clouds, the stars, the city and its lit windows
 *
 * - Two sets of skies, as the site has: bright (a phone in light mode) and dim (in dark mode, where daylight stays deep enough for white words).
 * - Each part of the day holds its own look for most of its stretch and turns into the next across the middle of it, so early morning, morning,
 *   afternoon, evening, night and late night each read as themselves, not as one long blend.
 * - The words' tone, from how bright the sky is: ink on the bright daytime skies, white with smoked glass on the coloured ones (dawn, dusk, a dim
 *   day), white with lifted glass at night.
 * - Pure: no clock of its own, no React. ./sky-store.ts runs the clock.
 */
import { hexToRgb, mixOklab } from "./color";

/** The six parts of the day people are told about (the sky itself blends through nine keys). */
export type SkyPeriod = "earlyMorning" | "morning" | "afternoon" | "evening" | "night" | "lateNight";
/** ink: dark words on a bright sky. dusk: white words, the glass smoked so they read over a sky that is bright low down. night: white words, the glass
 * lifted off a dark sky. */
export type SkyTone = "ink" | "dusk" | "night";

/** Where each key sits on the clock (minutes after midnight), in order from before dawn. The day wraps from the last back to the first. */
export const SKY_KEYS = [
  { key: "predawn", at: 4 * 60 + 45 },
  { key: "dawn", at: 6 * 60 },
  { key: "morning", at: 7 * 60 + 45 },
  { key: "noon", at: 11 * 60 + 30 },
  { key: "afternoon", at: 15 * 60 },
  { key: "golden", at: 17 * 60 + 30 },
  { key: "dusk", at: 19 * 60 },
  { key: "night", at: 20 * 60 + 30 },
  { key: "deep", at: 24 * 60 },
] as const;
export type SkyKey = (typeof SKY_KEYS)[number]["key"];

/** The five places every sky's colour is read at, top to bottom. */
export const SKY_LOCATIONS = [0, 0.3, 0.56, 0.8, 1] as const;

type Stops = readonly (readonly [string, number])[];
/** The site's gradients (top to bottom, at their own stops), resampled at SKY_LOCATIONS below. */
const BRIGHT: Record<SkyKey, Stops> = {
  predawn: [
    ["#080c24", 0],
    ["#141844", 0.34],
    ["#36306a", 0.6],
    ["#85598d", 0.81],
    ["#e18e84", 1],
  ],
  dawn: [
    ["#4a59a5", 0],
    ["#8a7fc0", 0.3],
    ["#d4a2bd", 0.57],
    ["#f5c1a6", 0.79],
    ["#ffe1be", 1],
  ],
  morning: [
    ["#67a3e9", 0],
    ["#95c1f1", 0.34],
    ["#c7dff8", 0.63],
    ["#ecf3fb", 0.84],
    ["#fff3e4", 1],
  ],
  noon: [
    ["#4b95e9", 0],
    ["#7bb5f1", 0.34],
    ["#b7d7f8", 0.64],
    ["#e4f0fc", 0.87],
    ["#f6faff", 1],
  ],
  afternoon: [
    ["#5c97df", 0],
    ["#92bbed", 0.34],
    ["#cddbea", 0.61],
    ["#f0e3ce", 0.84],
    ["#fbe5c4", 1],
  ],
  golden: [
    ["#5670b7", 0],
    ["#a289b8", 0.31],
    ["#e5a29f", 0.57],
    ["#f6be8c", 0.79],
    ["#ffd897", 1],
  ],
  dusk: [
    ["#1d2257", 0],
    ["#493981", 0.3],
    ["#7d4787", 0.55],
    ["#a65c86", 0.77],
    ["#c97c80", 1],
  ],
  night: [
    ["#040716", 0],
    ["#090f2e", 0.4],
    ["#131944", 0.72],
    ["#221e51", 1],
  ],
  deep: [
    ["#02040d", 0],
    ["#050a1c", 0.45],
    ["#090e29", 0.8],
    ["#0e1234", 1],
  ],
};
/** The site's dark-mode daytime skies: deep enough that white words always read. Night and before dawn are the same as bright. */
const DIM: Record<SkyKey, Stops> = {
  ...BRIGHT,
  dawn: [
    ["#272f6d", 0],
    ["#4a4888", 0.35],
    ["#866394", 0.62],
    ["#bd8292", 0.85],
    ["#d69e8c", 1],
  ],
  morning: [
    ["#192f5d", 0],
    ["#2a467c", 0.4],
    ["#476294", 0.72],
    ["#6c78a0", 1],
  ],
  noon: [
    ["#152f5f", 0],
    ["#224d90", 0.45],
    ["#3867a3", 0.78],
    ["#577cad", 1],
  ],
  afternoon: [
    ["#1d305c", 0],
    ["#314c80", 0.4],
    ["#5a658d", 0.72],
    ["#86788b", 1],
  ],
  golden: [
    ["#232c60", 0],
    ["#4b4480", 0.38],
    ["#82567c", 0.68],
    ["#ab6b70", 1],
  ],
  dusk: [
    ["#121742", 0],
    ["#2c2763", 0.4],
    ["#593972", 0.72],
    ["#874c6f", 1],
  ],
};

/** A gradient's colour at `t` (0 top, 1 bottom), blended in OKLab between its two nearest stops. */
function sample(stops: Stops, t: number): string {
  if (t <= stops[0]![1]) return stops[0]![0];
  for (let i = 1; i < stops.length; i++) {
    const [b, bt] = stops[i]!;
    if (t <= bt) {
      const [a, at] = stops[i - 1]!;
      return mixOklab(a, b, (t - at) / (bt - at || 1));
    }
  }
  return stops[stops.length - 1]![0];
}
const resample = (stops: Stops): string[] => SKY_LOCATIONS.map((t) => sample(stops, t));
const SKIES: Record<"bright" | "dim", Record<SkyKey, string[]>> = {
  bright: Object.fromEntries(Object.entries(BRIGHT).map(([k, s]) => [k, resample(s)])) as Record<SkyKey, string[]>,
  dim: Object.fromEntries(Object.entries(DIM).map(([k, s]) => [k, resample(s)])) as Record<SkyKey, string[]>,
};

/** v for a time of day: the key it is past, plus how far it is towards the next (0 to 9; 9 is the next day's 0). */
export function dayValue(minutes: number): number {
  const m = ((minutes % 1440) + 1440) % 1440;
  const first = SKY_KEYS[0].at;
  // measured from before dawn, so the night that crosses midnight is one run
  const since = (m - first + 1440) % 1440;
  for (let i = 0; i < SKY_KEYS.length; i++) {
    const from = (SKY_KEYS[i]!.at - first + 1440) % 1440;
    const to = i + 1 < SKY_KEYS.length ? (SKY_KEYS[i + 1]!.at - first + 1440) % 1440 : 1440;
    if (since < to) return i + (since - from) / (to - from);
  }
  return SKY_KEYS.length;
}

/** A piecewise-linear table read at v, as the site's `curve`. */
function curve(table: readonly (readonly [number, number])[], v: number): number {
  if (v <= table[0]![0]) return table[0]![1];
  for (let i = 1; i < table.length; i++) {
    const [bv, b] = table[i]!;
    if (v <= bv) {
      const [av, a] = table[i - 1]!;
      return a + (b - a) * ((v - av) / (bv - av || 1));
    }
  }
  return table[table.length - 1]![1];
}
type Rgba = readonly [number, number, number, number];
/** The same, for a colour (r, g, b, a), written as rgba() in small steps (RGB by `by`, alpha by 0.02) so a slow change redraws now and then, not each
 * minute. */
function colorCurve(table: readonly (readonly [number, Rgba])[], v: number, by = 8): string {
  let i = 1;
  while (i < table.length - 1 && v > table[i]![0]) i++;
  const [av, a] = table[i - 1]!;
  const [bv, b] = table[i]!;
  const t = Math.min(1, Math.max(0, (v - av) / (bv - av || 1)));
  const ch = (n: number) => Math.min(255, Math.round((a[n]! + (b[n]! - a[n]!) * t) / by) * by);
  return `rgba(${ch(0)},${ch(1)},${ch(2)},${(Math.round((a[3] + (b[3] - a[3]) * t) * 50) / 50).toFixed(2)})`;
}
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => x * x * (3 - 2 * x);
const step = (x: number, by: number) => Math.round(x / by) * by;

// The site's curves (kit.js, site.js), on the same v. The site's sun follows the page's scroll; here it follows the clock. The site's moon is left out:
// a disc in the night sky read as a grey blot; the night is its stars and the city's windows.
// The stars are the app's own from dusk on: fainter than the site's, and fainter still as the night goes on (bright stars
// distract late at night). The site holds them at 1 from night until nearly dawn; here they are 0.8 as night falls, a half by
// midnight and under that until they go. ui/sky-scene.ts thins and dims each star besides.
const STARS = [
  [0, 0.4],
  [0.6, 0.25],
  [1, 0.06],
  [1.5, 0],
  [5.4, 0],
  [6, 0.35],
  [6.6, 0.7],
  [7, 0.8],
  [7.6, 0.7],
  [8, 0.5],
  [8.6, 0.45],
  [9, 0.4],
] as const;
/** How lit the city's windows are, and (LATE) how far the night has gone: at 1 only one window in three is still on. */
const LIGHTS = [
  [0, 0.85],
  [0.9, 0],
  [5, 0],
  [5.6, 0.3],
  [6.2, 0.85],
  [7, 1],
  [9, 0.85],
] as const;
const LATE = [
  [0, 1],
  [1, 1],
  [1.01, 0],
  [7.5, 0],
  [8.35, 1],
  [9, 1],
] as const;
const SUN_ALT = [
  [0, -0.22],
  [0.35, -0.12],
  [1.05, 0.13],
  [2.05, 0.5],
  [3.3, 0.86],
  [4.15, 0.62],
  [5.1, 0.2],
  [5.7, 0.02],
  [6.3, -0.22],
  [9, -0.22],
] as const;
const SUN_X = [
  [0, 0.44],
  [1.05, 0.47],
  [2.05, 0.52],
  [3.3, 0.58],
  [4.15, 0.7],
  [5.1, 0.86],
  [6.3, 0.94],
  [9, 0.94],
] as const;
const CLOUD_O = [
  [0, 0.22],
  [1, 0.75],
  [4.5, 0.85],
  [5.1, 0.75],
  [6, 0.45],
  [6.8, 0.1],
  [8.6, 0.08],
  [9, 0.22],
] as const;
const CLOUD_C: readonly (readonly [number, Rgba])[] = [
  [0, [190, 170, 220, 0.8]],
  [1, [255, 236, 240, 0.9]],
  [2, [255, 255, 255, 0.92]],
  [4.5, [255, 250, 244, 0.9]],
  [5.1, [255, 222, 204, 0.9]],
  [6, [255, 182, 206, 0.8]],
  [6.8, [120, 120, 190, 0.6]],
  [8.6, [90, 100, 170, 0.5]],
  [9, [190, 170, 220, 0.8]],
];
/** The city's colour through the day, as the site's SKYLINE. */
const CITY: readonly (readonly [number, Rgba])[] = [
  [0, [20, 16, 50, 0.55]],
  [1, [80, 66, 130, 0.2]],
  [2, [50, 80, 140, 0.12]],
  [4.5, [70, 80, 130, 0.13]],
  [5.1, [100, 60, 100, 0.2]],
  [6, [30, 20, 60, 0.55]],
  [7, [4, 6, 22, 0.9]],
  [8.6, [3, 5, 16, 0.94]],
  [9, [20, 16, 50, 0.55]],
];

/** The sun: where it is across (0 left, 1 right), how high (below 0 it has set; 0.86 is the top of its arc), how strongly it shows, and how warm it is
 * (0 white overhead, 1 amber at the horizon), in steps small enough not to see and big enough not to redraw each minute. */
export type SkySun = { x: number; alt: number; o: number; warm: number };

export type SkyState = {
  v: number;
  period: SkyPeriod;
  tone: SkyTone;
  dim: boolean;
  /** The sky, top to bottom, at SKY_LOCATIONS. */
  colors: readonly string[];
  sun: SkySun;
  /** The clouds' strength and colour (rgba). */
  clouds: { o: number; color: string };
  stars: number;
  /** The city's fill (rgba), how lit its windows are (0 to 1), and how late it is for them (0 every window on, 1 only one in three). */
  city: string;
  lights: number;
  late: number;
};

const PERIOD_STARTS: readonly (readonly [number, SkyPeriod])[] = [
  [0, "earlyMorning"],
  [2, "morning"],
  [3, "afternoon"],
  [5, "evening"],
  [7, "night"],
  [8, "lateNight"],
];
export function periodAt(v: number): SkyPeriod {
  let p: SkyPeriod = "lateNight";
  for (const [at, name] of PERIOD_STARTS) if (v >= at) p = name;
  return p;
}

const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
/** A colour's relative luminance (WCAG), 0 black to 1 white. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** The words' tone on a sky (its colours top to bottom): ink where the whole sky is bright, top included (the page's titles sit up there); white over
 * smoked glass where it is coloured; white over lifted glass where it is dark. A dim sky is never ink. */
export function toneOf(colors: readonly string[], dim: boolean): SkyTone {
  const l = colors.map(luminance);
  const mean = l.reduce((a, b) => a + b, 0) / l.length;
  if (!dim && mean >= 0.3 && l[0]! >= 0.14) return "ink";
  return mean < 0.06 ? "night" : "dusk";
}

/** How far the sky has turned from one key to the next, `t` of the way across: each key holds for a quarter either side and the turn happens across the
 * middle half, eased, so every part of the day spends most of its time looking like itself. */
const turn = (t: number) => smooth(clamp01((t - 0.25) / 0.5));

/** The whole sky at a moment. */
export function skyAt(date: Date, { dim }: { dim: boolean }): SkyState {
  const v = dayValue(date.getHours() * 60 + date.getMinutes());
  const set = SKIES[dim ? "dim" : "bright"];
  const i = Math.floor(v) % SKY_KEYS.length;
  const j = (i + 1) % SKY_KEYS.length;
  const t = turn(v - Math.floor(v));
  const a = set[SKY_KEYS[i]!.key];
  const b = set[SKY_KEYS[j]!.key];
  const colors = a.map((c, k) => (t === 0 ? c : t === 1 ? b[k]! : mixOklab(c, b[k]!, t)));
  const alt = curve(SUN_ALT, v);
  const sunO = step(smooth(clamp01((alt + 0.1) / 0.1)), 0.02);
  return {
    v,
    period: periodAt(v),
    tone: toneOf(colors, dim),
    dim,
    colors,
    // in steps of a hundredth of the way across and up (a few px, a few minutes apart); held still while down, so a set sun asks no redraw
    sun:
      sunO > 0
        ? { x: step(curve(SUN_X, v), 0.01), alt: step(alt, 0.01), o: sunO, warm: Math.round(clamp01(1 - alt / 0.55) * 24) / 24 }
        : { x: 0, alt: 0, o: 0, warm: 0 },
    // the clouds and stars are faint and soft: coarser steps, nobody sees them
    clouds: { o: step(curve(CLOUD_O, v) * (dim ? 0.4 : 1), 0.05), color: colorCurve(CLOUD_C, v, 16) },
    stars: step(curve(STARS, v), 0.05),
    city: colorCurve(CITY, v),
    lights: step(curve(LIGHTS, v), 0.05),
    late: step(curve(LATE, v), 0.05),
  };
}

/** A sky's colour at `at` (0 top, 1 bottom), for something that has to match the sky where it sits (a fade over a list's foot). */
export function skyColorAt(colors: readonly string[], at: number): string {
  const t = clamp01(at);
  for (let k = 1; k < SKY_LOCATIONS.length; k++) {
    const to = SKY_LOCATIONS[k]!;
    if (t <= to) {
      const from = SKY_LOCATIONS[k - 1]!;
      return mixOklab(colors[k - 1]!, colors[k]!, (t - from) / (to - from || 1));
    }
  }
  return colors[colors.length - 1]!;
}

const near = (x: number, y: number) => Math.abs(x - y) < 0.0001;
/** Whether two skies look the same to the eye (each colour within 2 of 255 per channel; the rest is already in steps): no redraw for no change. */
export function sameSky(a: SkyState, b: SkyState): boolean {
  if (a.tone !== b.tone || a.dim !== b.dim || a.city !== b.city || a.clouds.color !== b.clouds.color) return false;
  const nums = (s: SkyState) => [s.stars, s.lights, s.late, s.clouds.o, s.sun.x, s.sun.alt, s.sun.o, s.sun.warm];
  const x = nums(a);
  const y = nums(b);
  if (!x.every((n, k) => near(n, y[k]!))) return false;
  return a.colors.every((c, k) => {
    const p = hexToRgb(c);
    const q = hexToRgb(b.colors[k]!);
    return Math.abs(p[0] - q[0]) <= 2 && Math.abs(p[1] - q[1]) <= 2 && Math.abs(p[2] - q[2]) <= 2;
  });
}
