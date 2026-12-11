/**
 * The brief sky's geometry: which sky colours a condition has and where every particle sits, worked out once for a condition and a size (pure: no React, no
 * React Native; node tests load it). The sky then moves by translating a few layers on the UI thread (./UiBriefSky), so nothing here runs per frame.
 */
import type { BriefCondition } from "@sylo/protocol/client/ui";

/** How much rain and snow falls: a card full of text under it wants less than a bare sky. */
export const INTENSITY = 0.9;
export const LOOP_MS = 12_000;
/** A sky moves at about 30 frames a second: it is slow weather. */
export const FRAME_MS = 33;
/** Particles fade out over this many points under the header. */
export const FADE_SPAN = 45;
export const TAU = Math.PI * 2;

export type SkyColors = { top: string; bottom: string };
const SKIES: Record<"light" | "dark", Record<string, SkyColors>> = {
  light: {
    clear: { top: "#2E7FD9", bottom: "#78B7EF" },
    night: { top: "#0A1230", bottom: "#27386E" },
    partly: { top: "#4C86C6", bottom: "#93BDE2" },
    cloudy: { top: "#5B6877", bottom: "#97A3B0" },
    drizzle: { top: "#2F4F5C", bottom: "#6C8E98" },
    wet: { top: "#3D4C60", bottom: "#76879A" },
    storm: { top: "#1E2530", bottom: "#4B5766" },
    snow: { top: "#5A7BA6", bottom: "#B4CBE6" },
    fog: { top: "#7D8996", bottom: "#BCC4CB" },
    wind: { top: "#4E86B8", bottom: "#A9C6DE" },
  },
  dark: {
    clear: { top: "#0F2A55", bottom: "#2A5C9E" },
    night: { top: "#050914", bottom: "#17224A" },
    partly: { top: "#16294A", bottom: "#3B5E8C" },
    cloudy: { top: "#1C232D", bottom: "#3A4452" },
    drizzle: { top: "#0F232B", bottom: "#2D4A54" },
    wet: { top: "#12181F", bottom: "#2C3846" },
    storm: { top: "#0A0D12", bottom: "#27303B" },
    snow: { top: "#1A2740", bottom: "#4B6285" },
    fog: { top: "#20272F", bottom: "#4A5560" },
    wind: { top: "#14263F", bottom: "#41627F" },
  },
};
const skyKey = (c: BriefCondition, night: boolean) => (c === "clear" && night ? "night" : c === "rain" || c === "showers" ? "wet" : c);
export const skyFor = (c: BriefCondition, dark: boolean, night = false): SkyColors =>
  (SKIES[dark ? "dark" : "light"] as Record<string, SkyColors>)[skyKey(c, night)] as SkyColors;

/** The sky's own colour `y` points down a card `h` tall: what a particle fading out is mixed into. */
export function skyColorAt(sky: SkyColors, y: number, h: number): string {
  const k = h <= 0 ? 0 : Math.min(1, Math.max(0, y / h));
  const channel = (hex: string, i: number) => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  const mix = (i: number) => Math.round(channel(sky.top, i) + (channel(sky.bottom, i) - channel(sky.top, i)) * k);
  return `rgb(${mix(0)},${mix(1)},${mix(2)})`;
}

/** Deterministic pseudo-random, so every render of a scene is the same picture. */
export const rnd = (i: number, k = 1) => {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
};
export const isWet = (c: BriefCondition) => c === "drizzle" || c === "rain" || c === "showers" || c === "storm";

/**
 * A layer of falling particles is two copies of one tile, the second a tile above the first, and moves down one tile, then starts again: seamless, and as
 * tall as the part of the card the particles show in (they fade out under the header), not as the whole card. A particle falls `travel` points in a
 * loop; the tile is `travel / times` points, so a loop is a whole number of tiles.
 */
export function tilePeriod(travel: number, shown: number): { period: number; times: number } {
  const times = Math.max(1, Math.floor(travel / Math.max(1, shown)));
  return { period: travel / times, times };
}

export type Drop = { x: number; y: number; len: number; opacity: number; width: number };
export type FallLayer<P> = {
  /** Whole falls the layer makes in one loop of the sky (a particle falls `loops` times as far as another). */
  loops: number;
  period: number;
  particles: P[];
};

export function dropCount(condition: BriefCondition, w: number): number {
  const heavy = condition === "rain" || condition === "storm";
  return Math.round((condition === "drizzle" ? 70 : heavy ? 170 : 120) * INTENSITY * Math.max(1, w / 360));
}

/** The rain: two layers (the near drops fall twice as far in a loop as the far), each a tile of drops. Positions are in the layer's own tile, top at 0. */
export function rainLayers(condition: BriefCondition, w: number, h: number, shown: number): FallLayer<Drop>[] {
  if (!(condition === "drizzle" || condition === "rain" || condition === "showers" || condition === "storm") || w <= 0) return [];
  const count = dropCount(condition, w);
  const travel = h + (condition === "drizzle" ? 8 : 15) + 12 + 20;
  const { period, times } = tilePeriod(travel, shown);
  return [1, 2].map((loops) => {
    const mine = Array.from({ length: count }, (_, i) => i).filter((i) => 1 + Math.floor(rnd(i, 6) * 2) === loops);
    const keep = Math.max(1, Math.round((mine.length * period) / travel));
    return {
      loops: loops * times,
      period,
      particles: mine.slice(0, keep).map((i) => {
        const len = (condition === "drizzle" ? 8 : 15) + rnd(i, 3) * 12;
        return { x: rnd(i, 1) * (w + 90) - 30, y: rnd(i, 2) * period - len, len, opacity: 0.14 + rnd(i, 4) * 0.34, width: 0.9 + rnd(i, 5) * 0.8 };
      }),
    };
  });
}

export const rainSlant = (condition: BriefCondition) => (condition === "rain" || condition === "storm" ? 0.34 : 0.22);

export type Flake = { x: number; y: number; r: number; opacity: number };

/** The snow: near flakes (big, one fall a loop, a wide sway) and far ones (small, two falls, a small sway). */
export function snowLayers(w: number, h: number, shown: number): (FallLayer<Flake> & { sway: number })[] {
  if (w <= 0) return [];
  const count = Math.round(110 * INTENSITY);
  const travel = h + 30;
  const { period, times } = tilePeriod(travel, shown);
  return [true, false].map((near) => {
    const mine = Array.from({ length: count }, (_, i) => i).filter((i) => (i % 4 === 0) === near);
    const keep = Math.max(1, Math.round((mine.length * period) / travel));
    return {
      loops: (near ? 1 : 2) * times,
      sway: near ? 16 : 7,
      period,
      particles: mine.slice(0, keep).map((i) => ({
        x: rnd(i, 1) * w,
        y: rnd(i, 2) * period - 10,
        r: near ? 3.2 + rnd(i, 3) * 2.4 : 0.9 + rnd(i, 3) * 1.6,
        opacity: near ? 0.55 : 0.4 + rnd(i, 4) * 0.45,
      })),
    };
  });
}

/** A particle's opacity factor at height `y` under the header's end (`fadeY`): 1 above it, then out over FADE_SPAN. Wind's streaks keep theirs, since they do not fall. */
export const fadeAt = (y: number, fadeY: number | undefined) => (fadeY === undefined || y < fadeY ? 1 : Math.max(0.06, 1 - (y - fadeY) / FADE_SPAN));

export type Streak = { x: number; y: number; len: number; opacity: number };

/** The wind's streaks: two layers sliding right, one at twice the other's pace. A streak is a tile wide of `travel` points. */
export function windLayers(w: number, h: number, fadeY: number | undefined): { loops: number; travel: number; streaks: Streak[] }[] {
  if (w <= 0) return [];
  const travel = w + 220;
  return [1, 2].map((loops) => ({
    loops,
    travel,
    streaks: Array.from({ length: 16 }, (_, i) => i)
      .filter((i) => 1 + (i % 2) === loops)
      .map((i) => {
        const len = 40 + rnd(i, 3) * 70;
        const y = 20 + rnd(i, 2) * (h - 40);
        return { x: rnd(i, 1) * travel - len, y, len, opacity: (0.2 + rnd(i, 4) * 0.25) * fadeAt(y, fadeY) };
      }),
  }));
}

export type Star = { x: number; y: number; r: number };

/** The night's stars in three twinkle groups, each blinking on its own beat. */
export function starGroups(w: number, h: number): Star[][] {
  const groups: Star[][] = [[], [], []];
  for (let i = 0; i < 46; i++) {
    groups[Math.min(2, Math.floor(rnd(i, 4) * 3))]?.push({ x: rnd(i, 1) * w, y: rnd(i, 2) * h * 0.7, r: 0.6 + rnd(i, 3) * 1.3 });
  }
  return groups;
}

// --- Clouds -----------------------------------------------------------------------------------------------------------------------------

/**
 * A cloud's light: the lit top of its puffs, its body, and the shadowed base under it. A real cloud is brightest where the light falls and grey where it is thick, so each
 * of the three is its own soft layer (./UiBriefSky `SoftCloud`) and none has a hard edge.
 */
export type CloudTone = { top: string; body: string; base: string };

const TONES: Record<"light" | "dark", Record<string, CloudTone>> = {
  light: {
    fair: { top: "#FFFFFF", body: "#F2F6FB", base: "#B9C8DA" },
    moonlit: { top: "#7F90C0", body: "#4F5F8E", base: "#2C3762" },
    overcast: { top: "#E3E8EE", body: "#B9C2CD", base: "#7E8A99" },
    wet: { top: "#B4BEC9", body: "#8A96A6", base: "#56626F" },
    storm: { top: "#5E6876", body: "#3A424E", base: "#1C222A" },
    snow: { top: "#F4F7FC", body: "#CFDBEA", base: "#93A8C3" },
  },
  // the dark sky is deep, so its clouds are lit a step above it: a cloud the colour of its sky is a smudge
  dark: {
    fair: { top: "#B5C4DE", body: "#7F93B5", base: "#4B5D80" },
    moonlit: { top: "#7F90C0", body: "#4F5F8E", base: "#2C3762" },
    overcast: { top: "#8D99AD", body: "#5D6A80", base: "#343E4E" },
    wet: { top: "#77849A", body: "#4C596D", base: "#262F3C" },
    storm: { top: "#4F5A6B", body: "#2F3846", base: "#12171E" },
    snow: { top: "#B9C9E2", body: "#7C91B4", base: "#4A5D7E" },
  },
};

export function cloudTone(condition: BriefCondition, dark: boolean, night: boolean): CloudTone {
  const key =
    condition === "storm"
      ? "storm"
      : isWet(condition)
        ? "wet"
        : condition === "snow"
          ? "snow"
          : condition === "cloudy"
            ? "overcast"
            : night
              ? "moonlit"
              : "fair";
  return (TONES[dark ? "dark" : "light"] as Record<string, CloudTone>)[key] as CloudTone;
}

/**
 * Where a cloud sits on a card `w` points wide: its centre (`x`, `y`, points from the card's top left), its width in points, its depth (0, far: smaller,
 * hazier and slower; 1, near) and how much of it shows. `k` offsets its drift so no two move together; `flat` squashes it (wind's thin clouds).
 */
export type CloudSpot = { x: number; y: number; width: number; depth: 0 | 1; op: number; k: number; flat: number };

const spot = (x: number, y: number, width: number, depth: 0 | 1, op: number, k: number, flat = 1): CloudSpot => ({ x, y, width, depth, op, k, flat });

/** The clouds a sky has, far ones first so the near ones lie over them. A clear sky and fog have none (fog has its banks). */
export function cloudSpots(condition: BriefCondition, night: boolean, w: number): CloudSpot[] {
  if (w <= 0) return [];
  // placed as fractions of the width, returned in points
  const at = (s: CloudSpot): CloudSpot => ({ ...s, x: s.x * w, width: s.width * w });
  if (condition === "partly") {
    return (
      night
        ? [spot(0.7, 34, 0.42, 0, 0.6, 0.15), spot(0.22, 70, 0.55, 1, 0.85, 0.6)]
        : [spot(0.68, 26, 0.42, 0, 0.6, 0.15), spot(0.2, 64, 0.62, 1, 0.95, 0.6), spot(0.86, 98, 0.4, 1, 0.8, 0.35)]
    ).map(at);
  }
  if (condition === "wind") return [spot(0.25, 40, 0.7, 0, 0.55, 0.1, 0.55), spot(0.75, 86, 0.6, 1, 0.75, 0.55, 0.5)].map(at);
  if (condition === "snow") {
    return [spot(0.15, 18, 0.62, 0, 0.7, 0.1), spot(0.78, 10, 0.6, 0, 0.7, 0.45), spot(0.4, 56, 0.75, 1, 0.9, 0.3), spot(0.95, 64, 0.55, 1, 0.85, 0.75)].map(
      at,
    );
  }
  if (condition === "cloudy" || isWet(condition)) {
    const storm = condition === "storm";
    return [
      spot(0.05, 12, 0.62, 0, 0.8, 0.05),
      spot(0.5, 4, 0.66, 0, 0.8, 0.4),
      spot(0.95, 16, 0.6, 0, 0.8, 0.7),
      spot(-0.05, 58, 0.72, 1, 0.95, 0.25),
      spot(0.42, 70, 0.78, 1, 0.95, 0.55),
      spot(0.9, 56, 0.66, 1, 0.95, 0.85),
      ...(storm ? [spot(0.25, 30, 0.7, 1, 0.95, 0.15), spot(0.7, 28, 0.66, 1, 0.95, 0.65)] : []),
    ].map(at);
  }
  return [];
}

/** One puff of a cloud, in a 200 by 110 box whose base runs along y 84. */
export type Puff = { cx: number; cy: number; r: number };

/** A cloud's puffs: five to seven along its base, biggest in the middle, each a little off the line, so no two clouds are the same. */
export function puffsOf(seed: number): Puff[] {
  const n = 5 + Math.floor(rnd(seed, 11) * 3);
  return Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? 0.5 : i / (n - 1);
    const r = 20 + 22 * Math.sin(Math.PI * t) + rnd(seed + i, 12) * 9;
    return { cx: 30 + t * 140 + (rnd(seed + i, 13) - 0.5) * 12, cy: 84 - r * 0.62 + (rnd(seed + i, 14) - 0.5) * 8, r };
  });
}
