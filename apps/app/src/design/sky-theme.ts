/**
 * The "Sylo" appearance's colours: the scheme's own tokens, glassed over the sky the way the website's are (sylo-site src/v2/site.css `--glass`,
 * `--fg-2`, `--fg-3`). The page is clear so the sky shows, and the glass takes the sky's tone (design/sky.ts `toneOf`):
 *
 * - ink, a bright day: milky white glass, the scheme's dark words.
 * - dusk, a coloured sky (dawn, golden hour going, dusk, every dim day): smoked glass under white words, so they read where the sky is bright low down.
 * - night: glass lifted a step off the dark sky, so the stars stay behind it rather than showing through the words.
 *
 * Your own bubble, the accent, status colours and the scrim are the scheme's, untouched. Phones draw the glass as a translucent fill with no blur:
 * over a smooth gradient a blur changes little you can see, and costs every frame.
 */
import { heldTo, type Look, MARGIN, TARGETS } from "./backdrop/derive";
import { atAlpha, type PanelChoice, panelAlpha, tinted } from "./backdrop/panels";
import { mixOklab, parseColor } from "./color";
import type { SkyTone } from "./sky";
import type { Colors, ElevationToken } from "./tokens";

type Glass = { surface: string; raised: string; chrome: string; bubble: string; sunken: string; muted: string; well: string; edge: string; strong: string };

const GLASS: Record<SkyTone, Glass> = {
  ink: {
    surface: "rgba(255,255,255,0.55)",
    raised: "rgba(255,255,255,0.72)",
    chrome: "rgba(255,255,255,0.6)",
    bubble: "rgba(255,255,255,0.6)",
    sunken: "rgba(255,255,255,0.45)",
    muted: "rgba(255,255,255,0.5)",
    well: "rgba(255,255,255,0.6)",
    edge: "rgba(255,255,255,0.75)",
    strong: "rgba(255,255,255,0.9)",
  },
  dusk: {
    // a violet smoke, not a grey one: over a peach or rose sky a neutral dark goes muddy
    surface: "rgba(38,22,88,0.3)",
    raised: "rgba(38,22,88,0.4)",
    chrome: "rgba(38,22,88,0.28)",
    bubble: "rgba(38,22,88,0.3)",
    sunken: "rgba(38,22,88,0.22)",
    muted: "rgba(255,255,255,0.1)",
    well: "rgba(255,255,255,0.1)",
    edge: "rgba(255,255,255,0.16)",
    strong: "rgba(255,255,255,0.26)",
  },
  night: {
    surface: "rgba(40,44,92,0.62)",
    raised: "rgba(48,52,104,0.72)",
    chrome: "rgba(36,40,86,0.6)",
    bubble: "rgba(44,48,98,0.66)",
    sunken: "rgba(255,255,255,0.06)",
    muted: "rgba(255,255,255,0.08)",
    well: "rgba(255,255,255,0.08)",
    edge: "rgba(255,255,255,0.12)",
    strong: "rgba(255,255,255,0.22)",
  },
};

export function skyColors(c: Colors, tone: SkyTone): Colors {
  const g = GLASS[tone];
  const light = tone === "ink";
  return {
    ...c,
    bg: {
      ...c.bg,
      canvas: "transparent",
      grouped: "transparent",
      surface: g.surface,
      surfaceRaised: g.raised,
      // a sheet carries forms and long reading: nearly solid, a step off the sky's own tone
      sheet: light ? "rgba(246,248,252,0.94)" : "rgba(18,22,52,0.94)",
      sheetWell: g.well,
      sunken: g.sunken,
      muted: g.muted,
      chrome: g.chrome,
      scrim: SCRIM[tone],
    },
    // the site's own word tones (--fg, --fg-2, --fg-3) on the coloured and dark skies; the scheme's on a bright one
    // (a link is a word in a colour: lifted with the others below. Left as the scheme's, "More ideas" under an empty chat measured 3.7:1 over a
    // dimmed picture, where the page's own words are held to 4.5:1)
    text: light ? c.text : { ...c.text, primary: "#FFFFFF", secondary: "rgba(236,238,255,0.86)", tertiary: "rgba(236,238,255,0.7)", link: lift(c.text.link) },
    // words in a colour (a link, Tasks' Now and To Do, a warning) lifted toward white on the coloured and dark skies, as the words are: the dark
    // scheme's green and blue sank to about 2:1 on a rose or violet sky
    accent: light ? c.accent : { ...c.accent, text: lift(c.accent.text) },
    status: light
      ? c.status
      : { ...c.status, successText: lift(c.status.successText), warningText: lift(c.status.warningText), dangerText: lift(c.status.dangerText) },
    border: { ...c.border, subtle: g.edge, default: g.edge, strong: g.strong },
    separator: light ? "rgba(18,20,28,0.08)" : "rgba(255,255,255,0.12)",
    bubble: { ...c.bubble, themBg: g.bubble },
  };
}

/**
 * A layer that floats over the page on the sky (Settings' card, a menu, a dialog, search, a sheet): its own opaque ground, a step off the sky's tone,
 * so nothing under it shows through and its words never sit on a cloud or a line of the chat. The page itself stays clear over the sky; only what lies
 * over the page takes this ground (`FloatScope` in ./theme.tsx gives it to everything inside).
 *
 * - ink, a bright day: the light scheme's grounds, cooled toward the sky (the card a pale blue-white, its rows white on it).
 * - dusk: a deep violet, the smoke's own hue made solid, rows lifted a step.
 * - night: a deep navy, rows lifted a step.
 *
 * The words are the sky's (white and its two softer tones on dusk and night, the scheme's on a bright day), so a menu reads as part of the same hour.
 */
type Float = Pick<Colors["bg"], "canvas" | "grouped" | "surface" | "surfaceRaised" | "sheet" | "sheetWell" | "sunken" | "muted" | "chrome">;
const FLOAT: Record<SkyTone, Float> = {
  ink: {
    canvas: "#F8FAFE",
    grouped: "#F1F4FA",
    surface: "#FFFFFF",
    surfaceRaised: "#FFFFFF",
    sheet: "#F8FAFE",
    sheetWell: "#E9EDF5",
    sunken: "#ECEFF6",
    muted: "#E7EBF4",
    chrome: "rgba(250,251,255,0.94)",
  },
  dusk: {
    canvas: "#1E1A42",
    grouped: "#1E1A42",
    surface: "#28234F",
    surfaceRaised: "#2F2959",
    sheet: "#211C47",
    sheetWell: "#363066",
    sunken: "#2B2554",
    muted: "#342D61",
    chrome: "rgba(33,28,71,0.94)",
  },
  night: {
    canvas: "#151938",
    grouped: "#151938",
    surface: "#1D2245",
    surfaceRaised: "#242A50",
    sheet: "#171B3D",
    sheetWell: "#2C325C",
    sunken: "#21274B",
    muted: "#2A3057",
    chrome: "rgba(23,27,61,0.94)",
  },
};

/** The sky's dim under a floating layer: tinted to the hour, and lighter by day, so a bright sky dims to a soft blue rather than a slate grey. */
const SCRIM: Record<SkyTone, string> = {
  ink: "rgba(18,28,68,0.34)",
  dusk: "rgba(12,8,38,0.5)",
  night: "rgba(3,5,20,0.6)",
};

export function skyFloatColors(c: Colors, tone: SkyTone): Colors {
  const sky = skyColors(c, tone);
  const light = tone === "ink";
  return {
    ...sky,
    bg: { ...sky.bg, ...FLOAT[tone] },
    border: light ? c.border : { ...c.border, subtle: "rgba(255,255,255,0.09)", default: "rgba(255,255,255,0.15)", strong: "rgba(255,255,255,0.26)" },
    separator: light ? c.separator : "rgba(255,255,255,0.1)",
    bubble: { ...sky.bubble, themBg: FLOAT[tone].surfaceRaised },
  };
}

/**
 * The colours over a person's own picture. The page is clear, as on the sky, and its words are the sky's for that tone (white and its two softer
 * tones over a dimmed picture, the scheme's dark ones over a lightened one). Every SURFACE is the scheme's own, solid: a chip, a button, a card, a
 * bubble, a sheet. The sky's see-through glass is tuned for a smooth sky; over a picture it left a chip's words on whatever passed under it (the
 * filter chips over a striped picture gave poor contrast when transparent).
 *
 * On a computer the surfaces take the picture's colour too, as far as the person asks (`panels`; ./backdrop/panels.ts `tinted`): its hue at the
 * scheme's own lightness, so they stay solid and their words read as they did. (What may be seen through, the rail and the sidebar, is `frameOver`.)
 */
export function photoColors(c: Colors, tone: SkyTone, panels: PanelsOver | null = null): Colors {
  const solid = solidPhotoColors(c, tone);
  if (panels === null || panels.choice.tint <= 0) return solid;
  const words = [solid.text.primary, solid.text.secondary, solid.text.tertiary];
  const wash = (color: string) => tinted(color, panels.hue, panels.choice.tint, words);
  return {
    ...solid,
    bg: {
      ...solid.bg,
      surface: wash(solid.bg.surface),
      surfaceRaised: wash(solid.bg.surfaceRaised),
      sunken: wash(solid.bg.sunken),
      muted: wash(solid.bg.muted),
      chrome: wash(solid.bg.chrome),
    },
    bubble: { ...solid.bubble, themBg: wash(solid.bubble.themBg) },
  };
}

/** A person's say over the surfaces over their picture (a computer's only), with the picture's own colour. */
export type PanelsOver = { hue: string; choice: PanelChoice };

/**
 * The ground of the rail and the sidebar over a picture, on a computer: the surface's colour, as see-through as the person asks and the words on it
 * allow (./backdrop/panels.ts `panelAlpha`). Only these two: a card or a chip over a picture stays solid (see `photoColors`).
 */
export function frameOver(colors: Colors, tone: SkyTone, clear: number): string {
  const look: Look = tone === "ink" ? "light" : "dark";
  const words = [colors.text.primary, colors.text.secondary, colors.text.tertiary];
  return atAlpha(colors.bg.surface, panelAlpha(colors.bg.surface, clear, look, words));
}

function solidPhotoColors(c: Colors, tone: SkyTone): Colors {
  const sky = skyColors(c, tone);
  const held = (word: string) => heldWord(word, tone === "ink" ? "light" : "dark", c.text.primary);
  return {
    ...sky,
    // words in a colour on the clear page (a link, Tasks' Now, a warning): a picture's treatment is worked out for the three tones of the page's own
    // words, and at the hardest ground that leaves, the light scheme's link measured 4.3:1 and its status words 3.6 to 3.8:1. Each is moved toward
    // the page's main word colour until it reaches what the softer words are held to
    text: { ...sky.text, link: held(sky.text.link) },
    status: { ...sky.status, successText: held(sky.status.successText), warningText: held(sky.status.warningText), dangerText: held(sky.status.dangerText) },
    // the scheme's chrome (a header button, the bar) is a little see-through over its own page: here it is that same colour, made solid
    bg: { ...c.bg, canvas: "transparent", grouped: "transparent", chrome: solidOver(c.bg.chrome, c.bg.canvas) },
    // the tint under a chosen chip or a chosen row is see-through in the scheme, like the chrome: solid here too. Left see-through, the chosen
    // "All" chip in Drive carried its blue words at 4.0:1 over a pale picture in Light
    accent: { ...sky.accent, text: held(sky.accent.text), subtle: solidOver(c.accent.subtle, c.bg.canvas) },
    border: c.border,
    separator: c.separator,
    bubble: c.bubble,
  };
}

/** A little past the bare figure, as the floors themselves are planned (./backdrop/derive.ts `MARGIN`). */
const HELD = TARGETS.normal[1] * MARGIN;
const heldWords = new Map<string, string>();
/** A coloured word that reads over any picture in `look` (./backdrop/derive.ts `heldTo`): worked out once a colour. */
function heldWord(word: string, look: Look, primary: string): string {
  const key = `${look}:${word}`;
  let found = heldWords.get(key);
  if (found === undefined) {
    found = heldTo(word, look, HELD, mixOklab, look === "dark" ? "#FFFFFF" : primary);
    heldWords.set(key, found);
  }
  return found;
}

/** A see-through colour as it looks over an opaque ground, as one solid colour. */
function solidOver(color: string, ground: string): string {
  const top = parseColor(color);
  const under = parseColor(ground).rgb;
  const ch = (k: 0 | 1 | 2) => Math.round(top.rgb[k] * top.a + under[k] * (1 - top.a));
  return `rgb(${ch(0)},${ch(1)},${ch(2)})`;
}

/** A coloured word on a coloured or dark sky: its own hue, a good way toward white. */
const lift = (color: string): string => mixOklab(color, "#FFFFFF", 0.55);

/** Shadows on the sky: the glass's own rim and a soft lift. The schemes' deep black drop shadows read as dirt on a sky, and where a list clips one at
 * its foot the cut showed as a band. */
export function skyElevation(base: Record<ElevationToken, string>, tone: SkyTone): Record<ElevationToken, string> {
  const rim = `inset 0 0 0 1px ${GLASS[tone].edge}`;
  const shade = tone === "ink" ? "rgba(30,40,90," : "rgba(4,6,24,";
  return {
    ...base,
    card: `${rim}, 0 1px 2px ${shade}0.06), 0 12px 32px -18px ${shade}0.3)`,
    lift: `${rim}, 0 2px 4px ${shade}0.08), 0 24px 56px -24px ${shade}0.38)`,
    pill: `${rim}, 0 6px 16px -10px ${shade}0.3)`,
  };
}

/** The sky's glass for a shape that blurs nothing (the header's flat circles and name pill): the same colour, nearly opaque, so the words of a message
 * passing under it never show through. */
export function skySolid(chrome: string): string {
  const { rgb, a } = parseColor(chrome);
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${Math.max(a, 0.9)})`;
}
