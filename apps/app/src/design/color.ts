/**
 * Colour math for tokens. Pure functions, no dependencies, run once at module load.
 *
 * Why oklab: RN, Skia and expo-linear-gradient interpolate in sRGB, which muddies the midpoint of
 * blue -> lilac -> coral. We precompute 8-12 stops in oklab and hand the renderers plain
 * hex lists, so every renderer draws the perceptual gradient with its own sRGB interpolation.
 */

export type RGB = readonly [number, number, number]; // 0..255
export type GradientStops = { readonly colors: readonly string[]; readonly locations: readonly number[] };

export function hexToRgb(hex: string): RGB {
  const h = hex.replace("#", "");
  const full =
    h.length === 3
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h.slice(0, 6);
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]: RGB): string {
  const c = (v: number) =>
    Math.round(Math.min(255, Math.max(0, v)))
      .toString(16)
      .padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`.toUpperCase();
}

/** `rgba()` string from a hex token and an alpha. */
/**
 * A colour as its channels and alpha, from hex, `rgb()`/`rgba()` or `transparent`: the Sylo appearance makes some surfaces translucent (glass over its
 * sky), so the maths below takes them as they are instead of reading them as black.
 */
export function parseColor(color: string): { rgb: RGB; a: number } {
  const s = color.trim();
  if (s === "transparent") return { rgb: [0, 0, 0], a: 0 };
  const m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const p = m[1]!.split(",").map((x) => Number.parseFloat(x));
    return { rgb: [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0], a: p[3] ?? 1 };
  }
  return { rgb: hexToRgb(s), a: 1 };
}

export function withAlpha(hex: string, alpha: number): string {
  const { rgb, a } = parseColor(hex);
  const [r, g, b] = rgb.map((v) => Math.round(v));
  // an opaque colour gets the alpha as given (the string every caller already had); a translucent one keeps its own on top
  return `rgba(${r},${g},${b},${a === 1 ? alpha : Number((alpha * a).toFixed(3))})`;
}

const toLinear = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};
const fromLinear = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

export type Lab = [number, number, number];

function rgbToOklab([r8, g8, b8]: RGB): Lab {
  const r = toLinear(r8),
    g = toLinear(g8),
    b = toLinear(b8);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToRgb([L, A, B]: Lab): RGB {
  const l = Math.pow(L + 0.3963377774 * A + 0.2158037573 * B, 3);
  const m = Math.pow(L - 0.1055613458 * A - 0.0638541728 * B, 3);
  const s = Math.pow(L - 0.0894841775 * A - 1.291485548 * B, 3);
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** A hex colour in OKLab: lightness, then its two colour axes (their length is its chroma, their angle its hue). */
export function oklabOf(color: string): Lab {
  return rgbToOklab(parseColor(color).rgb);
}

/** Mix two hex colours in oklab. t = 0 -> a, t = 1 -> b. */
export function mixOklab(a: string, b: string, t: number): string {
  const pa = parseColor(a);
  const pb = parseColor(b);
  // a fully clear end has no colour of its own: it takes the other end's, so a mix towards clear fades rather than darkens
  const A = rgbToOklab(pa.a === 0 ? pb.rgb : pa.rgb);
  const B = rgbToOklab(pb.a === 0 ? pa.rgb : pb.rgb);
  const mixed = oklabToRgb([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t]);
  if (pa.a === 1 && pb.a === 1) return rgbToHex(mixed);
  const [r, g, bl] = mixed.map((v) => Math.round(Math.min(255, Math.max(0, v))));
  return `rgba(${r},${g},${bl},${Number((pa.a + (pb.a - pa.a) * t).toFixed(3))})`;
}

/**
 * Resample a gradient (key colours at key positions) into `count` evenly spaced stops interpolated in
 * oklab. The output is what sRGB renderers should draw.
 */
export function oklabStops(colors: readonly string[], positions?: readonly number[], count = 10): GradientStops {
  const pos = positions ?? colors.map((_, i) => i / (colors.length - 1));
  const out: string[] = [];
  const locs: number[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    let k = 0;
    while (k < pos.length - 2 && t > pos[k + 1]) k++;
    const span = pos[k + 1] - pos[k] || 1;
    const local = Math.min(1, Math.max(0, (t - pos[k]) / span));
    out.push(mixOklab(colors[k], colors[k + 1], local));
    locs.push(Number(t.toFixed(4)));
  }
  return { colors: out, locations: locs };
}
