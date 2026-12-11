/**
 * How each of the drawn rig's layers stands for a pose: its transform (about the layer's pivot) and its opacity, as plain numbers. AvatarSvg
 * reads these on the UI thread every frame (each one a worklet, run by a useAnimatedStyle); a still render (StillAvatarSvg: a sticker, any
 * dense grid that never moves) reads them once, for the state's resting pose, and draws every layer as an SVG group in one picture, with no
 * Reanimated at all. One source for both, so a still creature is the moving one stopped, never a redrawing of it.
 *
 *   bodyStyle(poseOf(STATE.wave, 0, true))                         // { transform: [{ rotate: "0deg" }, { scaleY: 1 }, { scaleX: 1 }] }
 *   svgTransform(bodyStyle(p), BODY_PIVOT)                          // "translate(100 184) rotate(0) scale(1 1) scale(1 1) translate(-100 -184)"
 *
 * Lengths: `s` is points per rig unit (size / 200) in the moving rig, whose layers are views measured in points; a still render passes 1, so
 * every length comes out in the rig's own 200-unit box. Pure; tested in layers.test.ts.
 */
import {
  ALERT,
  ARM_L,
  ARM_R,
  type AvatarState,
  BREATH,
  EARS,
  EYES,
  GLOW,
  HEAD_TILT,
  HEAD_TURN,
  HEADSET,
  HOP,
  JOY,
  LAPTOP,
  LEAN,
  LOOK_X,
  LOOK_Y,
  poseOf,
  SPARKLE,
  STATE,
  TAIL,
  TALK,
  THINK,
  TURN_3D,
  ZZZ,
} from "./pose";

/** One step of a layer's transform, as React Native writes it ({ rotate: "12deg" }, { scaleY: 1.02 }, …). */
export type TransformStep =
  | { readonly translateX: number }
  | { readonly translateY: number }
  | { readonly rotate: `${number}deg` }
  | { readonly rotateY: `${number}deg` }
  | { readonly scale: number }
  | { readonly scaleX: number }
  | { readonly scaleY: number }
  | { readonly perspective: number };
/** A layer's look for one pose: what Reanimated's animated style holds. */
export type LayerStyle = { opacity?: number; transform?: TransformStep[] };

/** The point each layer turns about (rig units): its joint (a shoulder, the neck, the tail's root), or its own middle. */
export const PIVOTS = Object.freeze({
  root: [100, 186],
  body: [100, 184],
  tail: [128, 168],
  head: [100, 124],
  ears: [100, 74],
  face: [100, 100],
  smile: [100, 104],
  grin: [100, 104],
  talk: [100, 104],
  hmm: [100, 104],
  eyes: [100, 86],
  happyEyes: [100, 86],
  shutEyes: [100, 86],
  glow: [100, 100],
  headset: [100, 80],
  armL: [67, 126],
  armR: [133, 126],
  laptop: [100, 170],
  shadow: [100, 186],
  sparkles: [100, 90],
  think: [146, 38],
  zzz: [138, 50],
  alert: [150, 46],
  bubble0: [128, 58],
  bubble1: [135, 47],
  dot0: [141, 32],
  dot1: [149, 32],
  dot2: [157, 32],
} as const satisfies Record<string, readonly [number, number]>);

// ───────────────────────────────────────────── the character

/** The whole character: its hop, and its turn in depth (in perspective: the one layer a flat picture can't draw). */
export function rootStyle(p: readonly number[], size: number, s: number): LayerStyle {
  "worklet";
  return { transform: [{ perspective: size * 2.2 }, { translateY: p[HOP] * s }, { rotateY: `${p[TURN_3D]}deg` }] };
}
export function bodyStyle(p: readonly number[]): LayerStyle {
  "worklet";
  return { transform: [{ rotate: `${p[LEAN]}deg` }, { scaleY: 1 + p[BREATH] }, { scaleX: 1 - p[BREATH] * 0.4 }] };
}
export function tailStyle(p: readonly number[]): LayerStyle {
  "worklet";
  return { transform: [{ rotate: `${p[TAIL]}deg` }] };
}
export function armLStyle(p: readonly number[]): LayerStyle {
  "worklet";
  return { transform: [{ rotate: `${p[ARM_L]}deg` }] };
}
export function armRStyle(p: readonly number[]): LayerStyle {
  "worklet";
  return { transform: [{ rotate: `${p[ARM_R]}deg` }] };
}
export function laptopStyle(p: readonly number[], s: number): LayerStyle {
  "worklet";
  const v = p[LAPTOP];
  return { opacity: v, transform: [{ translateY: (1 - v) * 24 * s }] };
}
export function headStyle(p: readonly number[]): LayerStyle {
  "worklet";
  return { transform: [{ rotate: `${p[HEAD_TILT]}deg` }, { scaleX: 1 - Math.abs(p[HEAD_TURN]) * 0.006 }] };
}
export function earsStyle(p: readonly number[]): LayerStyle {
  "worklet";
  return { transform: [{ rotate: `${p[EARS]}deg` }] };
}
export function faceStyle(p: readonly number[], s: number): LayerStyle {
  "worklet";
  return { transform: [{ translateX: p[HEAD_TURN] * s }] };
}
/** The open eyes; `blink` 0 open to 1 shut (the moving rig's blinks; a still one never blinks). */
export function eyesStyle(p: readonly number[], s: number, blink: number): LayerStyle {
  "worklet";
  const open = Math.max(0.06, p[EYES] * (1 - blink) * (1 - p[JOY]));
  return {
    opacity: p[EYES] > 0.15 ? 1 - p[JOY] : 0,
    transform: [{ translateX: (p[HEAD_TURN] + p[LOOK_X]) * s }, { translateY: p[LOOK_Y] * s }, { scaleY: open }],
  };
}
export function happyEyesStyle(p: readonly number[], s: number): LayerStyle {
  "worklet";
  return { opacity: p[JOY], transform: [{ translateX: p[HEAD_TURN] * s }] };
}
export function shutEyesStyle(p: readonly number[], s: number): LayerStyle {
  "worklet";
  return { opacity: (1 - p[EYES]) * (1 - p[JOY]), transform: [{ translateX: p[HEAD_TURN] * s }] };
}
export function smileStyle(p: readonly number[], s: number): LayerStyle {
  "worklet";
  return { opacity: (1 - p[JOY]) * (1 - p[THINK]) * (1 - p[TALK]), transform: [{ translateX: p[HEAD_TURN] * s }] };
}
/** Talking: syllables on a quick beat, gathered into phrases with a breath between (held half open when still). */
export function talkStyle(p: readonly number[], s: number, t: number, still: boolean): LayerStyle {
  "worklet";
  const syllable = Math.abs(Math.sin(t * Math.PI * 5.2));
  const phrase = Math.sin((t / 2.4) * Math.PI * 2) > -0.55 ? 1 : 0.08;
  const open = still ? 0.5 : 0.18 + 0.82 * syllable * phrase;
  return { opacity: p[TALK] * (1 - p[JOY]), transform: [{ translateX: p[HEAD_TURN] * s }, { scaleY: open }] };
}
export function headsetStyle(p: readonly number[], s: number): LayerStyle {
  "worklet";
  const v = p[HEADSET];
  return { opacity: v, transform: [{ translateY: (1 - v) * -8 * s }] };
}
export function grinStyle(p: readonly number[], s: number): LayerStyle {
  "worklet";
  return { opacity: p[JOY], transform: [{ translateX: p[HEAD_TURN] * s }] };
}
export function hmmStyle(p: readonly number[], s: number): LayerStyle {
  "worklet";
  return { opacity: p[THINK] * (1 - p[JOY]), transform: [{ translateX: p[HEAD_TURN] * s }] };
}
export function glowStyle(p: readonly number[]): LayerStyle {
  "worklet";
  return { opacity: p[GLOW] * 0.5 };
}

// ───────────────────────────────────────────── round it: its shadow, sparkles and effects

export function shadowStyle(p: readonly number[]): LayerStyle {
  "worklet";
  return { transform: [{ scaleX: 1 + p[HOP] * 0.012 }], opacity: 1 + p[HOP] * 0.03 };
}
export function sparkleStyle(p: readonly number[], t: number, still: boolean): LayerStyle {
  "worklet";
  const v = p[SPARKLE];
  const c = still ? 0.25 : (t / 1.4) % 1;
  return { opacity: v * (0.4 + 0.6 * Math.abs(Math.sin(c * Math.PI * 2))), transform: [{ scale: 0.8 + 0.3 * Math.abs(Math.sin(c * Math.PI * 2)) }] };
}
export function thinkStyle(p: readonly number[]): LayerStyle {
  "worklet";
  return { opacity: p[THINK] };
}
export function zzzStyle(p: readonly number[], s: number, t: number, still: boolean): LayerStyle {
  "worklet";
  const v = p[ZZZ];
  if (still) return { opacity: v, transform: [{ translateY: 0 }] };
  const c = (t / 3) % 1;
  return { opacity: v * Math.sin(c * Math.PI), transform: [{ translateY: -14 * c * s }, { translateX: 8 * c * s }] };
}
export function alertStyle(p: readonly number[], s: number, t: number, still: boolean): LayerStyle {
  "worklet";
  const v = p[ALERT];
  const c = still ? 0 : t;
  return { opacity: v, transform: [{ translateY: -2.5 * Math.abs(Math.sin(c * 2.6)) * s }, { scale: 0.6 + 0.4 * v }] };
}
/** A thought bubble rising toward the cloud, one after another (`i`: which). */
export function bubbleStyle(t: number, still: boolean, i: number): LayerStyle {
  "worklet";
  if (still) return { opacity: 1, transform: [{ scale: 1 }] };
  const c = (t / 1.8 + i * 0.22) % 1;
  return { opacity: 0.35 + 0.65 * Math.sin(c * Math.PI), transform: [{ scale: 0.85 + 0.2 * Math.sin(c * Math.PI) }] };
}
/** The cloud's dots, ticking in turn (as a typing indicator does). */
export function dotStyle(s: number, t: number, still: boolean, i: number): LayerStyle {
  "worklet";
  if (still) return { opacity: 0.8, transform: [{ translateY: 0 }] };
  const c = (((t / 1.2 - i * 0.18) % 1) + 1) % 1;
  const up = c < 0.3 ? Math.sin((c / 0.3) * Math.PI) : 0;
  return { opacity: 0.45 + 0.55 * up, transform: [{ translateY: -2.4 * up * s }] };
}

// ───────────────────────────────────────────── a still pose, all at once

/** Every layer of the character inside its root (the root itself is `root`, apart: it turns in depth). */
export type CharacterStyles = Readonly<
  Record<
    | "body"
    | "tail"
    | "armL"
    | "armR"
    | "laptop"
    | "head"
    | "ears"
    | "face"
    | "eyes"
    | "happyEyes"
    | "shutEyes"
    | "smile"
    | "talk"
    | "headset"
    | "grin"
    | "hmm"
    | "glow",
    LayerStyle
  >
>;
/** The thought cloud, the z's and the alert, and the cloud's two bubbles (the lower first: PIVOTS bubble0, bubble1) and three dots. */
export type FxStyles = Readonly<{ think: LayerStyle; zzz: LayerStyle; alert: LayerStyle; bubbles: readonly LayerStyle[]; dots: readonly LayerStyle[] }>;

/** A state's resting pose, every layer of it, measured in the rig's 200-unit box (what a still render draws). */
export type StillPose = Readonly<{
  pose: readonly number[];
  /** The character's turn in depth (deg): 0, and the whole creature is one flat picture; else its body turns in a view of its own. */
  turn: number;
  /** The character's hop (units, down positive). */
  hop: number;
  character: CharacterStyles;
  shadow: LayerStyle;
  sparkles: LayerStyle;
  fx: FxStyles;
}>;

/** Every layer's look for `state` held still (no blink, the talking mouth half open), in rig units. */
export function stillPose(state: AvatarState): StillPose {
  const p = poseOf(STATE[state], 0, true);
  const s = 1;
  return {
    pose: p,
    turn: p[TURN_3D],
    hop: p[HOP],
    character: {
      body: bodyStyle(p),
      tail: tailStyle(p),
      armL: armLStyle(p),
      armR: armRStyle(p),
      laptop: laptopStyle(p, s),
      head: headStyle(p),
      ears: earsStyle(p),
      face: faceStyle(p, s),
      eyes: eyesStyle(p, s, 0),
      happyEyes: happyEyesStyle(p, s),
      shutEyes: shutEyesStyle(p, s),
      smile: smileStyle(p, s),
      talk: talkStyle(p, s, 0, true),
      headset: headsetStyle(p, s),
      grin: grinStyle(p, s),
      hmm: hmmStyle(p, s),
      glow: glowStyle(p),
    },
    shadow: shadowStyle(p),
    sparkles: sparkleStyle(p, 0, true),
    fx: {
      think: thinkStyle(p),
      zzz: zzzStyle(p, s, 0, true),
      alert: alertStyle(p, s, 0, true),
      bubbles: [bubbleStyle(0, true, 2), bubbleStyle(0, true, 1)],
      dots: [0, 1, 2].map((i) => dotStyle(s, 0, true, i)),
    },
  };
}

// ───────────────────────────────────────────── a layer as an SVG group

/** A number for an SVG attribute: four decimals at most, never −0. */
const num = (value: number): string => {
  const rounded = Math.round(value * 10000) / 10000;
  return String(rounded === 0 ? 0 : rounded);
};

/** Degrees from a rotation step ("12deg", or a bare number). */
function degrees(value: number | string): number {
  if (typeof value === "number") return value;
  if (!value.endsWith("deg")) throw new Error(`rig layer: a rotation in ${value} (degrees only)`);
  return Number(value.slice(0, -3));
}

/**
 * The SVG `transform` that does what a layer's React Native transform does about `pivot` (rig units): move the pivot to the origin, apply
 * the steps in order, move it back, which is how a view's transformOrigin works. Lengths must already be in rig units (a still pose). A step
 * a flat picture can't draw (a perspective, a turn in depth) throws: only the root turns in depth, and it is drawn as a view.
 * Undefined when the layer doesn't move.
 */
export function svgTransform(style: LayerStyle, pivot: readonly [number, number]): string | undefined {
  const steps = style.transform ?? [];
  const parts: string[] = [];
  for (const step of steps) {
    for (const [key, value] of Object.entries(step)) {
      const v = typeof value === "number" ? value : NaN;
      switch (key) {
        case "translateX":
          if (v !== 0) parts.push(`translate(${num(v)} 0)`);
          break;
        case "translateY":
          if (v !== 0) parts.push(`translate(0 ${num(v)})`);
          break;
        case "rotate": {
          const deg = degrees(value);
          if (deg !== 0) parts.push(`rotate(${num(deg)})`);
          break;
        }
        case "scale":
          if (v !== 1) parts.push(`scale(${num(v)})`);
          break;
        case "scaleX":
          if (v !== 1) parts.push(`scale(${num(v)} 1)`);
          break;
        case "scaleY":
          if (v !== 1) parts.push(`scale(1 ${num(v)})`);
          break;
        default:
          throw new Error(`rig layer: ${key} can't be drawn flat`);
      }
    }
  }
  if (parts.length === 0) return undefined;
  const [x, y] = pivot;
  return `translate(${num(x)} ${num(y)}) ${parts.join(" ")} translate(${num(-x)} ${num(-y)})`;
}

/** A layer's opacity in a still picture: undefined when fully there; 0 means it isn't drawn at all. */
export function svgOpacity(style: LayerStyle): number | undefined {
  const opacity = style.opacity;
  if (opacity === undefined || opacity >= 1) return undefined;
  return Math.max(0, opacity);
}
