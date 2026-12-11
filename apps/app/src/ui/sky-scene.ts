/**
 * The sky's scene, drawn once: the website's stars and city (sylo-site src/v2/kit.js `buildSky`), from the same seeded random in the same order, so
 * the app's skyline is the site's own: a far row of low blocks, a near row rising to the downtown cluster around the tower by the lake, lit windows.
 * Pure (paths and points); ui/SkyBackdrop draws them.
 */

/** The site's seeded random (seed 7, Lehmer), one sequence: the stars first, then the city, as the site draws them. */
function seeded(seed = 7): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export type Star = { x: number; y: number; a: number; size: number };
/** The city's paths: the far row, the near row with the tower, and its lit windows in two sets, the one in three still on late at night and the rest. */
export type City = { far: string; towers: string; windowsLate: string; windows: string };

/**
 * The app's sky is behind words, so it is calmer than the site's (fewer stars, less bright, for better contrast and less
 * distraction, and the city a little faded and blurred):
 * - `STAR_KEEP`: three stars in five are drawn (by place in the site's sequence, so the ones kept are the site's own, and its city is unchanged);
 * - `STAR_GLOW`: the three brightnesses a star is drawn at (the site's are 0.55, 0.75 and 0.95);
 * - `CITY_FADE`, `CITY_SOFT`: the city's opacity as a whole, and the blur over it (in the city's own 200-unit-tall drawing).
 */
export const STAR_KEEP = { of: 5, keep: 3 } as const;
export const STAR_GLOW = [0.3, 0.42, 0.58] as const;
export const CITY_FADE = 0.6;
export const CITY_SOFT = 0.9;

/** The stars (x and y as fractions of the sky above the city, a their brightness) and the city's three paths, in a 1600 × 200 box. */
export function buildScene(): { stars: Star[]; city: City } {
  const rand = seeded();
  const stars: Star[] = [];
  [90, 140, 40].forEach((count, n) => {
    for (let i = 0; i < count; i++) {
      const x = rand();
      const y = rand() ** 1.4;
      const a = 0.45 + rand() * 0.55;
      stars.push({ x, y, a, size: [1.6, 1.1, 2.2][n]! });
    }
  });
  const f = (n: number) => n.toFixed(1);
  const far: string[] = [];
  const near: string[] = [];
  const lit: string[] = [];
  let x = -8;
  while (x < 1610) {
    const w = 12 + rand() * 24;
    const core = Math.max(0, 1 - Math.abs(x - 1080) / 420);
    const h = 14 + rand() * 30 + core * (30 + rand() * 50);
    far.push(`M${f(x)} 200V${f(200 - h)}h${f(w)}V200Z`);
    x += w + 1 + rand() * 3;
  }
  x = -8;
  while (x < 1610) {
    const nw = 20 + rand() * 30;
    const c2 = Math.max(0, 1 - Math.abs(x - 1060) / 300);
    const nh = 8 + rand() * 22 + c2 * c2 * (50 + rand() * 80);
    if (x > 1088 && x < 1118) {
      x += nw;
      continue;
    }
    near.push(`M${f(x)} 200V${f(200 - nh)}h${f(nw)}V200Z`);
    if (nh > 70 && rand() < 0.5) near.push(`M${f(x + nw * 0.3)} ${f(200 - nh)}V${f(200 - nh - 7)}h${f(nw * 0.4)}V${f(200 - nh)}Z`);
    for (let wy = 200 - nh + 8; wy < 194; wy += 10) {
      for (let wx = x + 4; wx < x + nw - 6; wx += 8) {
        if (rand() < 0.3) lit.push(`M${f(wx)} ${f(wy)}h3v4.5h-3Z`);
      }
    }
    x += nw + 2 + rand() * 10;
  }
  // the tower by the lake (shaft, pod, mast, antenna) and the dome beside it
  near.push("M1098 200L1101.5 62L1104.5 62L1108 200Z");
  near.push("M1091 68Q1103 58 1115 68L1112 76Q1103 71 1094 76Z");
  near.push("M1099.5 62L1101 46L1105 46L1106.5 62Z");
  near.push("M1102.3 46V6h1.4V46Z");
  near.push("M1124 200Q1158 172 1192 200Z");
  // every third window stays on late (by place in the row, not another draw, so the site's sequence and so its city stay the same)
  const late = lit.filter((_, i) => i % 3 === 0);
  const rest = lit.filter((_, i) => i % 3 !== 0);
  const kept = stars.filter((_, i) => i % STAR_KEEP.of < STAR_KEEP.keep);
  return { stars: kept, city: { far: far.join(""), towers: near.join(""), windowsLate: late.join(""), windows: rest.join("") } };
}

/** The part of the city a window shows: all of it when wide; on a phone, a thousand units with downtown and the tower a little right of middle. */
export function cityViewBox(width: number): string {
  return width >= 900 ? "0 0 1600 200" : "500 0 1000 200";
}

/** The stars as a few paths (by size and brightness) rather than one element each: some hundred and sixty circles are a lot of views on a phone. */
export function starPaths(stars: readonly Star[], width: number, height: number): { d: string; size: number; a: number }[] {
  const groups = new Map<string, { d: string[]; size: number; a: number }>();
  for (const s of stars) {
    const a = s.a < 0.63 ? STAR_GLOW[0] : s.a < 0.82 ? STAR_GLOW[1] : STAR_GLOW[2];
    const key = `${s.size}:${a}`;
    let g = groups.get(key);
    if (!g) {
      g = { d: [], size: s.size, a };
      groups.set(key, g);
    }
    const r = s.size / 2;
    const cx = s.x * width;
    const cy = s.y * height;
    g.d.push(`M${(cx - r).toFixed(1)} ${cy.toFixed(1)}a${r} ${r} 0 1 0 ${s.size} 0a${r} ${r} 0 1 0 ${-s.size} 0Z`);
  }
  return [...groups.values()].map((g) => ({ d: g.d.join(""), size: g.size, a: g.a }));
}
