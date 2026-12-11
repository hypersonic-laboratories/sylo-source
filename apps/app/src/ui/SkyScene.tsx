/**
 * The "Sylo" appearance's sky as one SVG scene, drawn as the website draws its own (sylo-site src/v2/site.css `.sky`): the time-of-day gradient, the
 * stars, the sun's glow (white overhead, amber low down), soft clouds tinted by the hour, and the site's city along the foot, faint by day, its
 * windows lighting as evening comes and mostly going dark late at night (./sky-scene.ts has the paths, design/sky.ts the day).
 *
 * Two places draw it: ui/SkyBackdrop behind the whole app, and ui/SkyVeil, where a fade over a page (EdgeFade) dissolves the words into the sky itself,
 * the sun's glow and the stars and all, rather than into one flat colour. No sun disc and no moon: a body in the sky read as a blot and
 * pulled the eye.
 *
 *   <Svg width={w} height={h}><SkyScene sky={sky} f={skyFrame(w, h, safeTop)} id="sky" /></Svg>
 *
 * Every part is a memo of plain values, so a sun that has moved redraws the sun and nothing else. `id` keeps each copy's gradients apart (an SVG id is
 * the whole document's on the web).
 */
import { memo } from "react";
import { Circle, Defs, Ellipse, FeGaussianBlur, Filter, G, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";

import { parseColor } from "../design/color";
import { SKY_LOCATIONS, type SkyState, type SkySun } from "../design/sky";
import { buildScene, CITY_FADE, CITY_SOFT, cityViewBox, starPaths } from "./sky-scene";

const SCENE = buildScene();

/**
 * Where things sit in a window: the city's height (the site's min(17vh, 160 px); taller on a phone, so its skyline rises above the tab bar), the sun's
 * arc, and how much smaller its glow and the clouds are drawn on a small screen.
 *
 * The sun's glow never sits behind words. A wide window has the site's arc (horizon at 80%, top at 14%) in its right part, beside the page's centred
 * column. A phone's page runs its words edge to edge (the Feed has no cards to shield them), so there it keeps to the band behind the
 * header, above the title, crossing it with the hours: from the left in the morning to the right in the evening, higher at noon.
 */
export function skyFrame(width: number, height: number, safeTop: number) {
  const wide = width >= 900;
  return {
    wide,
    width,
    height,
    city: Math.round(Math.min(height * (wide ? 0.17 : 0.22), wide ? 160 : 190)),
    horizon: height * 0.8,
    zenith: height * 0.14,
    /** the header band on a phone: where a body sits low (just risen) and high */
    low: safeTop + 46,
    high: safeTop + 24,
    scale: Math.min(1, Math.max(0.62, width / 1200)),
  };
}
export type SkyFrame = ReturnType<typeof skyFrame>;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** Where the sun (x on the site's 0.44 to 0.94 path) sits, in px. */
function place(x: number, alt: number, f: SkyFrame): { left: number; top: number } {
  if (f.wide) return { left: (0.79 + (x - 0.44) * 0.34) * f.width, top: f.horizon - (alt / 0.86) * (f.horizon - f.zenith) };
  return { left: (0.2 + (x - 0.44) * 1.24) * f.width, top: f.low + (f.high - f.low) * clamp01(alt / 0.86) };
}

const mix = (a: readonly number[], b: readonly number[], t: number) => a.map((x, i) => x + (b[i]! - x) * t);
const rgb = (c: readonly number[]) => `rgb(${Math.round(c[0]!)},${Math.round(c[1]!)},${Math.round(c[2]!)})`;

const Gradient = memo(function Gradient({ colors, f, id }: { colors: readonly string[]; f: SkyFrame; id: string }) {
  return (
    <>
      <Defs>
        <LinearGradient id={`${id}-sky`} x1="0" y1="0" x2="0" y2={f.height} gradientUnits="userSpaceOnUse">
          {colors.map((c, k) => (
            <Stop key={k} offset={SKY_LOCATIONS[k]} stopColor={c} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect x={0} y={0} width={f.width} height={f.height} fill={`url(#${id}-sky)`} />
    </>
  );
});

/** The stars, over the sky above the city (the site's field stops 18% short of the foot), as a few paths rather than an element each. */
const Stars = memo(function Stars({ o, f }: { o: number; f: SkyFrame }) {
  const paths = starPaths(SCENE.stars, f.width, f.height * 0.82);
  return (
    <G opacity={o}>
      {paths.map((p) => (
        <Path key={`${p.size}:${p.a}`} d={p.d} fill="#FFFFFF" opacity={p.a} />
      ))}
    </G>
  );
});

/**
 * The sun as light, not a body: the site's wide glow alone, white overhead and amber low down, fainter on a dim (dark mode) sky. No disc and no moon
 * (a ball in the sky was too much and distracting); the hour shows in the sky's colour and where this warmth sits.
 */
const Sun = memo(function Sun({ x: across, alt, o, warm, f, dim, id }: SkySun & { f: SkyFrame; dim: boolean; id: string }) {
  // a phone's glow is in the header band: smaller, so it warms the band without washing the title
  const glow = 315 * (f.wide ? f.scale : 0.5);
  const d = dim ? 0.5 : 0.85;
  const c = mix([255, 236, 190, 0.5 * d], [255, 150, 110, 0.55 * d], warm);
  const { left: x, top: y } = place(across, alt, f);
  return (
    <G opacity={o}>
      <Defs>
        <RadialGradient id={`${id}-sun-glow`} cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor={rgb(c)} stopOpacity={c[3]} />
          <Stop offset="0.45" stopColor={rgb(c)} stopOpacity={c[3]! * 0.45} />
          <Stop offset="1" stopColor={rgb(c)} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Circle cx={x} cy={y} r={glow} fill={`url(#${id}-sun-glow)`} />
    </G>
  );
});

/** The site's four clouds (where they sit, as fractions of the window, and their size in px), each two soft ellipses as its ::before and ::after. */
const CLOUDS = [
  { x: 0.04, y: 0.16, w: 460, h: 150 },
  { x: 0.62, y: 0.09, w: 380, h: 120 },
  { x: 0.32, y: 0.34, w: 300, h: 96 },
  { x: 0.78, y: 0.4, w: 520, h: 160 },
] as const;
const Clouds = memo(function Clouds({ o, color, f, id }: { o: number; color: string; f: SkyFrame; id: string }) {
  const { rgb: c, a } = parseColor(color);
  const fill = `rgb(${c[0]},${c[1]},${c[2]})`;
  return (
    <G opacity={o}>
      <Defs>
        <RadialGradient id={`${id}-cloud`} cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor={fill} stopOpacity={a} />
          <Stop offset="1" stopColor={fill} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      {CLOUDS.map((cl, i) => {
        const w = cl.w * f.scale;
        const h = cl.h * f.scale;
        const left = cl.x * f.width;
        const top = cl.y * f.height;
        return (
          <G key={i}>
            <Ellipse cx={left + w * 0.54} cy={top + h * 0.59} rx={w * 0.46} ry={h * 0.41} fill={`url(#${id}-cloud)`} />
            <Ellipse cx={left + w * 0.54} cy={top + h * 0.37} rx={w * 0.24} ry={h * 0.37} fill={`url(#${id}-cloud)`} />
          </G>
        );
      })}
    </G>
  );
});

/** The city along the window's foot: the site's 1600 × 200 drawing, cut to the part `cityViewBox` shows and scaled to cover the city's height, the
 * tallest towers free to rise past it. Faded and a little out of focus (./sky-scene.ts `CITY_FADE`, `CITY_SOFT`): it is behind the page's words and the
 * bottom bar, a far-off place rather than a drawing to look at. */
const City = memo(function City({ fill, lights, late, f, id }: { fill: string; lights: number; late: number; f: SkyFrame; id: string }) {
  const [vx = 0, , vw = 1600] = cityViewBox(f.width).split(" ").map(Number);
  const s = Math.max(f.width / vw, f.city / 200);
  const tx = (f.width - vw * s) / 2 - vx * s;
  const ty = f.height - 200 * s;
  return (
    <G opacity={CITY_FADE}>
      <Defs>
        <Filter id={`${id}-city-soft`} x="-5%" y="-20%" width="110%" height="140%">
          <FeGaussianBlur stdDeviation={CITY_SOFT} />
        </Filter>
      </Defs>
      <G transform={`translate(${tx} ${ty}) scale(${s})`} filter={`url(#${id}-city-soft)`}>
        <Path d={SCENE.city.far} fill={fill} opacity={0.5} />
        <Path d={SCENE.city.towers} fill={fill} />
        {lights > 0 ? <Path d={SCENE.city.windowsLate} fill="#ffd98a" opacity={lights} /> : null}
        {lights > 0 && late < 1 ? <Path d={SCENE.city.windows} fill="#ffd98a" opacity={lights * (1 - late)} /> : null}
      </G>
    </G>
  );
});

/** The whole sky at a moment, in a window `f` describes. `city` false leaves the city out (a fade that moves with the keyboard: see SkyVeil). */
export const SkyScene = memo(function SkyScene({ sky, f, id, city = true }: { sky: SkyState; f: SkyFrame; id: string; city?: boolean }) {
  return (
    <>
      <Gradient colors={sky.colors} f={f} id={id} />
      {sky.stars > 0.01 ? <Stars o={sky.stars} f={f} /> : null}
      {sky.sun.o > 0.01 ? <Sun {...sky.sun} f={f} dim={sky.dim} id={id} /> : null}
      {sky.clouds.o > 0.02 ? <Clouds o={sky.clouds.o} color={sky.clouds.color} f={f} id={id} /> : null}
      {city ? <City fill={sky.city} lights={sky.lights} late={sky.late} f={f} id={id} /> : null}
    </>
  );
});
