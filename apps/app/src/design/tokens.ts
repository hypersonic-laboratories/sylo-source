/**
 * Sylo design tokens. Three tiers: primitives `p` (never imported by components) ->
 * semantic roles `colors.light | colors.dark` (what components use, via useTheme()) -> rare
 * documented exceptions. Plain constants, safe to capture in worklets.
 */
import { type GradientStops, oklabStops } from "./color";

export type Scheme = "light" | "dark";

// ───────────────────────────────────────────── primitives
/** Raw values. Components never import these; they read semantic roles from useTheme(). */
export const p = {
  blue500: "#2F7EC0",
  blue600: "#2A70B8",
  blue700: "#1F64A3",
  blue400: "#4A93D6",
  blue300: "#5FA8E8",
  blue200: "#7CBCF0",
  blueBubbleDark: "#2C76B5",
  sky: "#6DBBE5",
  lilac: "#E8B7E2",
  lilacLogo: "#E5BDE9",
  violet: "#8F63C9",
  violetDark: "#7F56BD",
  coral: "#F27855",
  coralDeep: "#E5603E",
  coralCta: "#E0583A",
  coralInk: "#BA4628",
  coralDark: "#FF8A63",
  coralCtaDark: "#C94A2E",
  mint: "#3FB67F",
  mintDark: "#43C187",
  mintInk: "#1F7A53",
  mintBubble: "#23845A",
  mintSoft: "#F0FBF5",
  green: "#52C28B",
  yellow: "#F5C451",
  amber: "#F5A524",
  amberDark: "#FAAD40",
  amberInk: "#9A5F00",
  red: "#C2332E",
  redDark: "#FF6B62",
  // light neutrals ("paper")
  n0: "#FFFFFF",
  n25: "#FBFBFE",
  n50: "#F6F7FB",
  n75: "#F1F2F6",
  n100: "#EEF0F6",
  n400: "#A1A1AA",
  n550: "#6B6B75",
  n600: "#5D5D68",
  n850: "#2B2B31",
  n900: "#18181B",
  n950: "#111217",
  // dark neutrals ("night")
  d0: "#0B0B0C",
  d25: "#0E0E11",
  d50: "#101012",
  d100: "#141416",
  d200: "#1C1C20",
  d300: "#26262B",
  d350: "#2B2B31",
  d600: "#94949D",
  d700: "#B0B0B8",
  d900: "#F2F2F3",
  d950: "#F5F5F6",
  // mascot placeholders (sampled from the renders)
  spineDark: "#563216",
  spine: "#805227",
  furCream: "#E5D9BD",
  belly: "#DDCCAF",
  cheek: "#D6AB9B",
  earInner: "#AA5B55",
  paw: "#341A0F",
  podWindow: "#E3DDD4",
} as const;

// ───────────────────────────────────────────── semantic colour
const light = {
  bg: {
    canvas: "#FFFFFF",
    grouped: "#F6F7FB",
    surface: "#FFFFFF",
    surfaceRaised: "#FFFFFF",
    // a sheet (ui/DetailSheet): white, a step off the dimmed page behind it. Dark is near black, a step above the canvas, so its tiles and wells (`sheetWell`) read lighter than it
    sheet: "#FFFFFF",
    // a tile, a card or a track that sits on a sheet: 1.3:1 or more off it in both themes (the dark `muted` is 1.24:1 on the near black sheet)
    sheetWell: "#F1F2F6",
    sunken: "#F1F2F6",
    muted: "#EEF0F6",
    inverse: "#18181B",
    inversePressed: "#2B2B31",
    chrome: "rgba(255,255,255,.82)",
    scrim: "rgba(8,10,20,.52)",
  },
  text: {
    primary: "#111217",
    secondary: "#5D5D68",
    tertiary: "#6B6B75",
    disabled: "#A1A1AA",
    inverse: "#FFFFFF",
    link: "#1F64A3",
    eyebrow: "#BA4628",
  },
  border: {
    subtle: "rgba(17,18,23,.08)",
    default: "rgba(17,18,23,.14)",
    strong: "rgba(17,18,23,.30)",
    // a sheet's grabber pill: 3:1 on the sheet's own surface, so it reads as a handle and not a smudge
    grabber: "rgba(17,18,23,.58)",
    // focus: the keyboard ring, solid so it holds 3:1 on every surface: 4.3:1 on canvas, 3.8:1 on muted
    // (the old 45% tint was 1.8:1)
    focus: "#2F7EC0",
    highlight: "rgba(255,255,255,.60)",
  },
  separator: "rgba(17,18,23,.08)",
  accent: {
    solid: "#2F7EC0",
    solidPressed: "#1F64A3",
    text: "#1F64A3",
    subtle: "rgba(47,126,192,.10)",
    border: "rgba(47,126,192,.35)",
  },
  bubble: { meBg: "#2A70B8", meText: "#FFFFFF", themBg: "#F1F2F6" },
  status: {
    successSolid: "#3FB67F",
    successText: "#1F7A53",
    successSubtle: "#F0FBF5",
    warningSolid: "#F5A524",
    warningText: "#9A5F00",
    warningSubtle: "#FFF6E5",
    dangerSolid: "#C2332E",
    dangerText: "#C2332E",
    dangerSubtle: "rgba(194,51,46,.10)",
  },
  presence: { offline: "rgba(17,18,23,.30)" },
  /** The five parts of the Drive's storage bar: told apart by hue and by name, never by hue alone (Drive's storage breakdown). */
  storage: { files: "#2F7EC0", photos: "#F5A524", apps: "#8F63C9", memory: "#3FB67F", other: "#A6A6B0" },
  /**
   * Pod window interior: a warm lit room in both themes. `clipVeil` sits over the v0
   * clip square only: the loops are normalised to #E3DDD4, so dark dims them to its interior.
   */
  pod: { interior: "#E3DDD4", sealedInteriorAlpha: 0.25, clipVeil: "rgba(0,0,0,0)" },
  /**
   * The filmed creatures' backdrop: the flat colour every clip and still is composited on (presence/media), measured off the media
   * (stills #E9E4DF, clips #EBE5E0). A round window or a scene that shows a filmed creature paints itself this colour, so no square shows.
   */
  creature: { pill: "#EAE5E0" },
} as const;

type SemanticColors = {
  [G in keyof typeof light]: (typeof light)[G] extends string
    ? string
    : { [K in keyof (typeof light)[G]]: (typeof light)[G][K] extends number ? number : string };
};

const dark: SemanticColors = {
  bg: {
    canvas: "#0B0B0C",
    grouped: "#0B0B0C",
    surface: "#141416",
    surfaceRaised: "#1C1C20",
    sheet: "#121214",
    sheetWell: "#2A2A30",
    sunken: "#1C1C20",
    muted: "#26262B",
    inverse: "#F2F2F3",
    inversePressed: "#FFFFFF",
    chrome: "rgba(14,14,16,.78)",
    scrim: "rgba(0,0,0,.72)",
  },
  text: {
    primary: "#F5F5F6",
    secondary: "#B0B0B8",
    tertiary: "#94949D",
    disabled: "#5C5C64",
    inverse: "#0B0B0C",
    link: "#7CBCF0",
    eyebrow: "#FF8A63",
  },
  border: {
    subtle: "rgba(255,255,255,.08)",
    default: "rgba(255,255,255,.16)",
    strong: "rgba(255,255,255,.26)",
    grabber: "rgba(255,255,255,.52)",
    // focus: solid, as light: 9.7:1 on canvas, 7.4:1 on muted (the old 55% tint, 3.2-3.6:1)
    focus: "#7CBCF0",
    highlight: "rgba(255,255,255,.07)",
  },
  separator: "rgba(255,255,255,.08)",
  accent: {
    solid: "#5FA8E8",
    solidPressed: "#7CBCF0",
    text: "#7CBCF0",
    subtle: "rgba(95,168,232,.14)",
    border: "rgba(95,168,232,.40)",
  },
  bubble: { meBg: "#2C76B5", meText: "#FFFFFF", themBg: "#26262B" },
  status: {
    successSolid: "#43C187",
    successText: "#43C187",
    successSubtle: "rgba(78,203,146,.12)",
    warningSolid: "#FAAD40",
    warningText: "#FAAD40",
    warningSubtle: "rgba(250,173,64,.12)",
    dangerSolid: "#FF6B62",
    dangerText: "#FF6B62",
    dangerSubtle: "rgba(255,107,98,.14)",
  },
  presence: { offline: "rgba(255,255,255,.45)" },
  storage: { files: "#4A93D6", photos: "#FAAD40", apps: "#A483DD", memory: "#43C187", other: "#7C7C86" },
  // why .06: #E3DDD4 × .94 ≈ #D5D0C7, within a couple of steps of the dark interior #D6CEC2
  pod: { interior: "#D6CEC2", sealedInteriorAlpha: 0.18, clipVeil: "rgba(0,0,0,0.06)" },
  // measured off the dark media (stills #272320, clips #282521)
  creature: { pill: "#282421" },
};

export type Colors = SemanticColors;
export const colors: Record<Scheme, Colors> = { light, dark };

/** Text colour roles accepted by <Text color=…>. */
export type TextColorRole = keyof Colors["text"] | "accent" | "success" | "warning" | "danger";

// ───────────────────────────────────────────── Sylo Light (the one light source)
/** Key colours, exactly as designed. */
export const syloLightKeys = {
  signature: { light: ["#2F7EC0", "#E8B7E2", "#F27855"], dark: ["#4A93D6", "#E8B7E2", "#FF8A63"], angle: 90, stops: [0, 0.5, 1] },
  deepCta: { display: ["#2A70B8", "#8F63C9", "#E0583A"], label: ["#2D74B6", "#7F56BD", "#C94A2E"], angle: 100, stops: [0, 0.52, 1] },
  soft: { light: ["#EDF5FF", "#FBF0FB", "#FFF2EC"], dark: ["#131720", "#1A1420", "#1E1512"], angle: 135 },
  logo: [
    [0.1, "#E5BDE9"],
    [0.55, "#6DBBE5"],
    [1, "#2F7EC0"],
  ] as const,
  ring: {
    light: ["#2F7EC0", "#E8B7E2", "#F27855", "#8F63C9", "#2F7EC0"],
    dark: ["#5FA8E8", "#E8B7E2", "#FF8A63", "#9B7BD6", "#5FA8E8"],
  },
} as const;

/**
 * Renderer-ready gradients: 8-12 stops precomputed in oklab, the space they interpolate in.
 * Use these with expo-linear-gradient / Skia / SVG. On web CSS you may also use `in oklab` directly.
 */
export const syloLight = {
  signature: {
    light: oklabStops(syloLightKeys.signature.light, syloLightKeys.signature.stops, 10),
    dark: oklabStops(syloLightKeys.signature.dark, syloLightKeys.signature.stops, 10),
    angle: 90,
  },
  deepCta: {
    /** The site's look. Never carries text. */
    display: oklabStops(syloLightKeys.deepCta.display, syloLightKeys.deepCta.stops, 10),
    /** Any deep gradient that carries a label: white stays >= 4.66:1 along it (measured). */
    label: oklabStops(syloLightKeys.deepCta.label, syloLightKeys.deepCta.stops, 10),
    /** The label gradient's first half, blue to violet (its first two keys): a step short of the deep one, and white holds >= 4.9:1 on it. */
    half: oklabStops([syloLightKeys.deepCta.label[0], syloLightKeys.deepCta.label[1]], [0, 1], 6),
    angle: 100,
  },
  soft: {
    light: oklabStops(syloLightKeys.soft.light, undefined, 8),
    dark: oklabStops(syloLightKeys.soft.dark, undefined, 8),
    angle: 135,
  },
  logo: oklabStops(
    syloLightKeys.logo.map(([, c]) => c),
    syloLightKeys.logo.map(([o]) => o),
    8,
  ),
  /** Closed loop for beams and the pod ring (first stop == last stop, so a sweep has no seam). */
  ring: {
    light: oklabStops(syloLightKeys.ring.light, undefined, 13),
    dark: oklabStops(syloLightKeys.ring.dark, undefined, 13),
  },
  /**
   * The ring as a 1.5–2 pt beam stroke. Light swaps the lilac stop for the deeper beam lilac
   * #C58FD6 (pale lilac vanishes on white as a stroke); dark is the ring itself.
   */
  beam: {
    light: oklabStops(["#2F7EC0", "#C58FD6", "#F27855", "#8F63C9", "#2F7EC0"], undefined, 13),
    dark: oklabStops(syloLightKeys.ring.dark, undefined, 13),
  },
  /** sky / lilac / coral blob alphas. */
  washes: {
    hero: { light: [0.28, 0.4, 0.18], dark: [0.16, 0.12, 0.1] },
    section: { light: [0.16, 0.22, 0.1], dark: [0.1, 0.08, 0.07] },
    panel: { light: [0.3, 0.45, 0.22], dark: [0.14, 0.12, 0.1] },
  },
  /** [light, dark] */
  glow: { cta: ["rgba(143,99,201,.70)", "rgba(143,99,201,.45)"], picked: ["rgba(143,99,201,.60)", "rgba(143,99,201,.40)"] },
  /** Blob colours for the sky wash (sky, lilac, coral). */
  washColors: [p.sky, p.lilac, p.coral],
} as const;

export type WashIntensity = keyof typeof syloLight.washes;

/** angle (CSS degrees, 0 = to top, 90 = to right) -> expo-linear-gradient start/end points. */
export function angleToPoints(angleDeg: number) {
  const a = ((angleDeg - 90) * Math.PI) / 180; // CSS 90deg points right
  const x = Math.cos(a) / 2;
  const y = Math.sin(a) / 2;
  return { start: { x: 0.5 - x, y: 0.5 - y }, end: { x: 0.5 + x, y: 0.5 + y } };
}

/** CSS `linear-gradient(...)` from precomputed stops (web twins and RN `backgroundImage`). */
export function cssLinearGradient(g: GradientStops, angleDeg: number) {
  const stops = g.colors.map((c, i) => `${c} ${(g.locations[i] * 100).toFixed(1)}%`).join(", ");
  return `linear-gradient(${angleDeg}deg, ${stops})`;
}

// ───────────────────────────────────────────── documented component exceptions
/**
 * The rare values a component may use that are not semantic roles (the third tier). Each is a
 * physical material or a fixed overlay that must look the same in both themes (clay is an object;
 * text on a deep gradient is always white). Components import `material.*` instead of writing a
 * literal, so a grep for `material.` lists every exception. Per-theme pairs are `[light, dark]`.
 */
export const material = {
  /** Clay: the 3D objects' own paints, measured from the clay renders. */
  clay: {
    white: "#F4F0F7",
    /** The clay's ink (glyphs, checks, spinners drawn on clay). */
    ink: "#3B3550",
    /** A clay object pressed into its well (clay press). */
    well: "#E1DAEB",
    lift: "inset 0 -3px 5px rgba(90,70,120,.22), inset 0 2px 2px rgba(255,255,255,.9)",
    press: "inset 0 2px 6px rgba(70,50,100,.35)",
    /** The peel tab (Emergency Kit): highlight, body, shade. */
    coral: ["#F2AC92", "#EC997F", "#E07E62"],
    coralLift: "inset 0 1px 0 0 rgba(255,255,255,.45), inset 0 -3px 6px 0 rgba(120,40,20,.22)",
    keyhole: {
      lilac: "#D5C2EC",
      lilacShade: "#BDA6DC",
      peach: "#F7C2AE",
      peachShade: "#EDA58D",
      rim: "#C4E2F2",
      rimShade: "#9FCBE4",
      key: "#79B4DC",
      keyShade: "#5E9CC8",
    },
  },
  text: {
    /** Labels on a deep-gradient (`deepCta.label`) fill: >= 4.66:1 along the whole gradient. */
    onGradient: "#FFFFFF",
    /** Labels on the Sylo Light trail (its lilac mid-stop): near-black holds >= 6:1 along it. */
    onLight: "#111217",
  },
  overlay: {
    /** The 1 pt top lip on a raised, filled pill. */
    lip: "inset 0 1px 0 0 rgba(255,255,255,.22)",
    /** A pressed gradient pill's inset well. */
    well: "inset 0 3px 8px 0 rgba(20,10,40,.35)",
    /** The light sweep crossing a control once (white 75% at its core). */
    sweep: ["rgba(255,255,255,0)", "rgba(255,255,255,0.75)", "rgba(255,255,255,0)"],
    /** A paper sheen across a card (light, dark). */
    sheen: ["rgba(255,255,255,0.7)", "rgba(255,255,255,0.10)"],
    /** A fold's cast shade (paper over paper). */
    shade: "rgba(0,0,0,0.32)",
  },
  /** The violet of the pod glow, as a rim on small lit objects [light, dark]. */
  violetRim: ["rgba(143,99,201,.6)", "rgba(232,183,226,.85)"],
  /** The faint violet wash under a glow (the forge stage) [light, dark]. */
  violetWash: ["rgba(143,99,201,.06)", "rgba(143,99,201,.10)"],
  /** Beam lilac on light canvases: the pale lilac vanishes on white as a stroke. */
  beamLilacLight: "#C58FD6",
} as const;

// ───────────────────────────────────────────── elevation (RN 0.88 `boxShadow` strings, inset supported)
export const elevation = {
  card: {
    light: "inset 0 0 0 1px rgba(17,18,23,.08), 0 1px 2px rgba(24,28,50,.04), 0 18px 48px -18px rgba(40,52,110,.22)",
    dark: "inset 0 0 0 1px rgba(255,255,255,.08), inset 0 1px 0 0 rgba(255,255,255,.05), 0 1px 2px rgba(0,0,0,.5), 0 18px 48px -18px rgba(0,0,0,.7)",
  },
  lift: {
    light: "inset 0 0 0 1px rgba(17,18,23,.08), 0 2px 4px rgba(24,28,50,.05), 0 30px 70px -24px rgba(60,60,140,.32)",
    dark: "inset 0 0 0 1px rgba(255,255,255,.10), inset 0 1px 0 0 rgba(255,255,255,.07), 0 2px 4px rgba(0,0,0,.5), 0 30px 70px -24px rgba(0,0,0,.8)",
  },
  pill: {
    light: "inset 0 0 0 1px rgba(17,18,23,.08), 0 6px 16px -10px rgba(40,52,110,.30)",
    dark: "inset 0 0 0 1px rgba(255,255,255,.08), 0 6px 16px -10px rgba(0,0,0,.55)",
  },
  thumb: { light: "0 2px 8px rgba(24,28,50,.12)", dark: "0 2px 8px rgba(0,0,0,.5)" },
  field: {
    light: "inset 0 0 0 1px rgba(17,18,23,.14), 0 8px 24px -16px rgba(40,52,110,.35)",
    dark: "inset 0 0 0 1px rgba(255,255,255,.16), 0 8px 24px -16px rgba(0,0,0,.6)",
  },
  fieldFocus: {
    light: "inset 0 0 0 2px #2F7EC0, 0 0 0 5px rgba(47,126,192,.10)",
    dark: "inset 0 0 0 2px #5FA8E8, 0 0 0 5px rgba(95,168,232,.14)",
  },
  cta: { light: "0 10px 26px -10px rgba(143,99,201,.70)", dark: "0 10px 26px -10px rgba(143,99,201,.45)" },
} as const;

export type ElevationToken = keyof typeof elevation;

// ───────────────────────────────────────────── radii
/**
 * The blur (px) every modal and sheet puts over the page beneath it, under `bg.scrim` (the one dim): together they are the shared backdrop,
 * `ModalBackdrop` in ui. Strong enough that the page behind is felt, not read (28: the 16 it was left a page's words legible behind a sheet).
 */
export const backdropBlur = 28;

export const radius = {
  tag: 6,
  tile: 10,
  row: 14,
  bubble: 20,
  card: 24,
  panel: 28,
  hero: 32,
  full: 999,
} as const;
export type RadiusToken = keyof typeof radius;

/**
 * A knockout ring (pt): a reaction's pill and a small status dot drawn over something else (an avatar, a bubble, a round button) wear a ring in the
 * colour behind them, so they read as cut out of what they cover rather than stuck on it (polish #20). The pill 3, a dot 2.
 */
export const knockout = { pill: 3, dot: 2 } as const;

/**
 * Concentric rule: inner = outer − inset. Computed, never two constants.
 * `concentric('card', 8)` -> 16. Clamped at 0.
 */
export function concentric(outer: RadiusToken | number, inset: number): number {
  const r = typeof outer === "number" ? outer : radius[outer];
  return Math.max(0, r - inset);
}

// ───────────────────────────────────────────── spacing, z-index, layout
/** 4 pt base with 2 pt optical steps. Index by value: space[16] === 16. */
export const space = {
  2: 2,
  4: 4,
  6: 6,
  8: 8,
  10: 10,
  12: 12,
  14: 14,
  16: 16,
  20: 20,
  24: 24,
  28: 28,
  32: 32,
  40: 40,
  48: 48,
  56: 56,
  64: 64,
  80: 80,
  96: 96,
} as const;
export type Space = keyof typeof space;

export const z = { base: 0, sticky: 10, overlay: 20, sheet: 30, toast: 40, devtools: 1000 } as const;

/**
 * The one source of the page's width and side padding. A screen never decides its own: it reads the frame (nav/frame.ts `usePageFrame`,
 * `usePageColumn`, `PageFrame`), which draws the page the same everywhere:
 *  - off the desktop shell (a phone, a foldable's inner screen, a tablet, the phone-width web) the page is the whole window, `gutter.compact` in from each
 *    edge, and nothing caps it; the header's buttons (the menu, the compose, a close, a gear) sit on that same edge;
 *  - on the desktop shell (the web beside its sidebar: a window of `breakpoints.medium` or more) the page is a centred column (`page`, or `prose` in a
 *    narrower window; Today's two columns fill the frame), its gutter `gutter.studio`.
 * `prose`, `page`, `chatWide`, `chatColumn` and `gutter.studio` are the frame's own numbers: nav/layout-source.guard.test.ts fails the build for a screen that reads
 * them, or writes a column's `maxWidth` of its own.
 */
export const layout = {
  /** Gutters: `compact` is every page's on a phone, a foldable and a tablet; `medium` is the inside of a panel, a pane and a sheet; `studio` the desktop frame's. */
  gutter: { compact: 16, medium: 24, studio: 32 },
  /** A sheet or a card's own side padding (ui/DetailSheet): its words, its fields and its close button all end on it. */
  sheetPad: 24,
  /** Hit targets and control heights. */
  hit: 44,
  control: 50,
  hero: 56,
  /** Measures. */
  chatColumn: 640,
  prose: 640,
  /**
   * A tab's page column on the web beside the sidebar and in the desktop window (nav/frame.ts): a 768 content column, centred
   * in the page like the chat. Phones, tablets and the phone-width web keep `prose`.
   */
  page: 768,
  /**
   * The chat's widest text column on the desktop shell (features/chat/column.ts; off it the chat is the page less its gutters), and the composer's capsule with it.
   * In a window 1219 px wide at 1x (16 pt text on a 24 pt line) the assistant
   * bubbles start at x 270 and the user's end at x 1061, so the column is 792 wide, centred in a page that leaves 158 free beside it (so this is the
   * cap, not the window): the 768 content column (`page`) and 12 of padding each side. Remote reuses the one column.
   */
  chatWide: 792,
  /** Onboarding content column: keeps headline measure sane on wide windows. */
  onboardingColumn: 520,
  breakpoints: { medium: 600, expanded: 840, large: 1200, xlarge: 1600 },
} as const;

/** Clay illustration sizes. */
export const claySize = { chip: 32, row: 40, feature: 56, pillar: 72, empty: 96, hero: 144 } as const;

// ───────────────────────────────────────────── SyloNav (Android, web, iPad, iOS below 26; an iPhone on iOS 26+ uses the system bar)
/**
 * SyloNav geometry, in the family of our NativeTabs on the iOS 26.5 simulator (capsule 62 tall,
 * the accessory 48 tall and 10 pt above), kept smaller: the bar is icons alone, so a compact one leaves the page more room.
 */
export const nav = {
  /** Capsule height. Icons alone, so no room for a label: the selection pill inside it is bar − 2·pad = 40, and each tab's target is the whole 48 tall column. */
  bar: 48,
  /** The call nav's menu pill: the capsule's own height (the call nav takes the tab bar's place: features/call/dock.ts). */
  circle: 48,
  /** Inner inset of the capsule: the selection pill is bar − 2·pad tall, concentric (radius − pad). */
  pad: 4,
  /** The call nav's capsule ↔ its menu pill. */
  gap: 8,
  accessory: 48,
  /** Accessory pill ↔ capsule. */
  accessoryGap: 8,
  /** Side gutter (the composer and content gutter). */
  side: 16,
  /** The capsule never stretches past this on wide windows (centred). */
  maxRow: 440,
  /** The widest one app's place in the capsule grows (the selection pill in it is this wide). The row never passes `maxRow`, so a wider place would not show on any window. */
  slot: 96,
  icon: 24,
  /** Chat badge: M3 small (dot) and large (count) badges. */
  badgeDot: 6,
  badge: 16,
} as const;

/**
 * SyloNav's material, per theme `[light, dark]`, down the material fallback chain. Dark gets its
 * own numbers: over #0B0B0C a dark tint reads as a hole, so the dark capsule sits a step
 * ABOVE the canvas (iOS's dark capsule samples at ≈ #1D1F1E over black), the light one a breath below white.
 */
export const navMaterial = {
  /** Frost tint over the live blur (bg.chrome tuned down while the contrast gate passes: dark .71 holds the selected label at 4.8:1 over solid white). */
  frost: ["rgba(255,255,255,.72)", "rgba(40,40,46,.71)"],
  /** Tonal tier (API < 31, Reduce Transparency, Battery Saver): opaque, no blur behind it (n25 / d200, a step off the canvas). */
  tonal: ["#FBFBFE", "#1C1C20"],
  /** The specular rim: a 1 px white stroke lit from the top-left (the clay key light), as opacities [start, middle, end]. */
  rim: [
    [0.95, 0.35, 0.75],
    [0.2, 0.04, 0.1],
  ],
  /** A hairline that keeps the edge on matching backdrops (white on white, black on black): [colour, opacity]. */
  edge: [
    ["#111217", 0.08],
    ["#FFFFFF", 0.06],
  ],
  /** Inner light: a top lip and a faint floor glow (inset shadows; API 29+). */
  inner: [
    "inset 0 1px 0 0 rgba(255,255,255,.85), inset 0 -1px 0 0 rgba(255,255,255,.30)",
    "inset 0 1px 0 0 rgba(255,255,255,.10), inset 0 -1px 0 0 rgba(255,255,255,.03)",
  ],
  /** Lift under a floating capsule: tight contact + a wide soft pool. */
  shadow: ["0 1px 2px rgba(24,28,50,.06), 0 10px 30px -12px rgba(40,52,110,.28)", "0 1px 2px rgba(0,0,0,.50), 0 12px 32px -12px rgba(0,0,0,.80)"],
  /** The selection pill: accent.subtle plus its own rim, so it reads as a lens in the glass, not a paint. */
  indicator: ["rgba(47,126,192,.11)", "rgba(95,168,232,.16)"],
  indicatorRim: ["inset 0 0 0 1px rgba(47,126,192,.10)", "inset 0 0 0 1px rgba(124,188,240,.14), inset 0 1px 0 0 rgba(255,255,255,.06)"],
  /** The lens catching light while a finger holds it (fades in with the press bulge). */
  indicatorGlint: [
    "inset 0 0 0 1px rgba(47,126,192,.22), inset 0 1px 0 0 rgba(255,255,255,.95)",
    "inset 0 0 0 1px rgba(124,188,240,.30), inset 0 1px 0 0 rgba(255,255,255,.18)",
  ],
  /** Press bulge of the lens and of whatever it sits over (Liquid Glass grows under a finger; it never sinks). */
  bulge: 1.04,
  /** Blur radius (dp) behind frost: Android 12+ via expo-blur, web via backdrop-filter. */
  blur: 22,
  /** The count on the red Chat badge (white in both themes, like the system badge). */
  badgeText: "#FFFFFF",
  /**
   * The Chat badge's fill [light, dark]. Its own pair, not status.dangerSolid: dark's coral #FF6B62
   * carries white 11 px digits at only ~2.8:1. #D93A33 holds 4.6:1 with white and still reads red on
   * the dark capsule (iOS's #FF453A is 3.4:1). Light keeps dangerSolid (#C2332E, 5.5:1).
   */
  badge: ["#C2332E", "#D93A33"],
  /** Saturation lift on web (`saturate()`); expo-blur has no saturation stage on Android (GLASS has its own, below). */
  saturate: 1.7,
  /**
   * GLASS tier (Android 13+, sylo-glass): a lighter blur than frost so the edge lens has something
   * to bend, plus the lens itself. Band and bend scale with the shape's radius (the 54 capsule → 13
   * band, 24 bend), capped so a big surface never turns into a magnifier (the
   * lens is a rim effect). Only the capsule bends: the 48 accessory pill and the
   * 44 composer are frost (no custom refraction under ~50 pt).
   * Contrast: blur 8 + tint .62/.73 with unselected labels and
   * glyphs in text.primary hold ≥ 4.5:1 even over a solid black (light) or white (dark) backdrop.
   */
  glass: {
    /** Backdrop blur (dp) before the lens: enough to quiet text behind the labels, still shapes to bend. */
    blur: 8,
    /** Refracting band along the rim, as a fraction of the corner radius (cap `bandMax` dp). */
    band: 0.5,
    bandMax: 16,
    /** How far the rim bends the backdrop, as a fraction of the corner radius (cap `bendMax`); negative reads from inside the glass. */
    bend: -0.9,
    bendMax: 28,
    /** Backdrop saturation (vibrancy). */
    saturation: 1.5,
    /** The lit lip along the top-left / bottom-right of the rim (0–1). */
    specular: [0.55, 0.35],
    /** Tint over the refracted backdrop: a little thinner than frost (the lens must show), solved for the contrast gate above. */
    tint: ["rgba(255,255,255,.62)", "rgba(36,36,42,.73)"],
  },
} as const;
