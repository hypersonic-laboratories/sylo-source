/**
 * Chat themes (the highlight colour: Settings → Appearance and Your Sylo → Customize): the colour of your own chat bubbles, the send
 * arrow, and the small accents that go with them (links, the keyboard ring, chosen chips, the dots
 * on ≡ and the bust, a text field's cursor). Pure data and maths, no React.
 *
 *   (●) Blue   ( ) Graphite   ( ) Cocoa   ( ) Purple   ( ) Pink   ( ) Coral   ( ) Green
 *
 * Every theme is a set of four colours per scheme:
 *
 * - `bubble`: your bubble and the send arrow's fill. White words sit on it, so it holds ≥ 4.5:1
 *   against white (WCAG AA) in both schemes.
 * - `solid`: the accent's fill (a dot, a check, a cursor). Non-text, so ≥ 3:1 on the canvas.
 * - `text`: the accent as words (a link, a chosen chip's label, an action row). ≥ 4.5:1 on the
 *   canvas, the cards (`bg.surface`) and Sylo's own bubble (`bubble.themBg`), where links sit.
 * - The keyboard ring is light's `solid` and dark's `text` (as the blue tokens have it), ≥ 3:1 on
 *   the canvas and on muted fills.
 *
 * The rest follows from those: pressed is the text shade (as blue's tokens are), the subtle wash and the
 * border are the solid at the tokens' own alphas. Blue is the design tokens themselves, untouched, so
 * the default looks exactly as it always has. chatTheme.test.ts measures every number above.
 *
 * The theme is applied once, where the theme is built (theme.tsx), so everything that reads
 * `accent.*`, `bubble.meBg` or `text.link` through useTheme() follows it. It's kept per device for now
 * (state/look.ts).
 */
import { hexToRgb, mixOklab, oklabOf, withAlpha } from "./color";
import type { Colors, Scheme } from "./tokens";

export type ChatThemeId = "blue" | "graphite" | "cocoa" | "purple" | "pink" | "coral" | "green";

export type ChatShades = { bubble: string; solid: string; text: string };

export type ChatTheme = { id: ChatThemeId; name: string; shades: Record<Scheme, ChatShades> };

export const DEFAULT_CHAT_THEME: ChatThemeId = "blue";

/** The highlight as it is kept: one of the themes, or `picture`: the theme nearest the background picture's own colour, as the picture changes. */
export type ChatThemeChoice = ChatThemeId | "picture";
export const PICTURE_THEME = "picture" as const;

/** In the order the row shows them: the default first. */
export const CHAT_THEMES: readonly ChatTheme[] = [
  // the tokens' own blue (tokens.ts `bubble.meBg`, `accent.solid`, `accent.text`)
  {
    id: "blue",
    name: "Blue",
    shades: { light: { bubble: "#2A70B8", solid: "#2F7EC0", text: "#1F64A3" }, dark: { bubble: "#2C76B5", solid: "#5FA8E8", text: "#7CBCF0" } },
  },
  // ink on paper; a soft graphite at night, where ink would vanish into the canvas
  {
    id: "graphite",
    name: "Graphite",
    shades: { light: { bubble: "#2B2B31", solid: "#2B2B31", text: "#2B2B31" }, dark: { bubble: "#4A4A52", solid: "#C4C4CC", text: "#D4D4DA" } },
  },
  // the creatures' fur (tokens.ts `spine`)
  {
    id: "cocoa",
    name: "Cocoa",
    shades: { light: { bubble: "#805227", solid: "#966232", text: "#7A4E24" }, dark: { bubble: "#87582C", solid: "#C9925C", text: "#DDB287" } },
  },
  {
    id: "purple",
    name: "Purple",
    shades: { light: { bubble: "#7650B8", solid: "#8F63C9", text: "#6B46AE" }, dark: { bubble: "#7651B5", solid: "#A887E0", text: "#C5ABF0" } },
  },
  {
    id: "pink",
    name: "Pink",
    shades: { light: { bubble: "#C02C74", solid: "#D63F8A", text: "#AE2768" }, dark: { bubble: "#B42B6C", solid: "#F06BAA", text: "#F59BC6" } },
  },
  // the brand's coral (tokens.ts `coralInk`, `coralCtaDark`)
  {
    id: "coral",
    name: "Coral",
    shades: { light: { bubble: "#BA4628", solid: "#E0583A", text: "#B04225" }, dark: { bubble: "#B5452A", solid: "#FF8A63", text: "#FF9C7A" } },
  },
  {
    id: "green",
    name: "Green",
    shades: { light: { bubble: "#1F7A53", solid: "#2E9466", text: "#1C7049" }, dark: { bubble: "#1E7A52", solid: "#43C187", text: "#5ACC97" } },
  },
];

const BY_ID = new Map(CHAT_THEMES.map((t) => [t.id, t]));

/** A theme by id; an unknown id (a newer app's, or a typo in storage) falls back to the default. */
export function chatTheme(id: string | undefined | null): ChatTheme {
  return (id && BY_ID.get(id as ChatThemeId)) || BY_ID.get(DEFAULT_CHAT_THEME)!;
}

/** The tokens' alphas for the accent's wash and border, per scheme (tokens.ts `accent.subtle`, `accent.border`). */
const WASH: Record<Scheme, { subtle: number; border: number }> = { light: { subtle: 0.1, border: 0.35 }, dark: { subtle: 0.14, border: 0.4 } };

/** The keyboard ring for a theme: light's solid, dark's text (both ≥ 3:1 on canvas and muted). */
export function focusRing(shades: ChatShades, scheme: Scheme): string {
  return scheme === "light" ? shades.solid : shades.text;
}

/**
 * The semantic colours with a chat theme laid over them. The default returns the very same object,
 * so nothing that memoises on `colors` sees a change.
 */
export function applyChatTheme(base: Colors, id: string | undefined | null, scheme: Scheme): Colors {
  const theme = chatTheme(id);
  if (theme.id === DEFAULT_CHAT_THEME) return base;
  const s = theme.shades[scheme];
  const a = WASH[scheme];
  return {
    ...base,
    text: { ...base.text, link: s.text },
    border: { ...base.border, focus: focusRing(s, scheme) },
    accent: { solid: s.solid, solidPressed: s.text, text: s.text, subtle: withAlpha(s.solid, a.subtle), border: withAlpha(s.solid, a.border) },
    bubble: { ...base.bubble, meBg: s.bubble },
  };
}

/**
 * An accent button's fill under the pointer, in the theme's own hue. Light's is the pressed shade; dark's is its fill (`bubble.meBg`) a fifth
 * of the way to `accent.solid`, as dark's pressed shade is the pale text one and the button's white words would fade on it. Blue's is #3780BF.
 */
export function accentHover(c: Colors, scheme: Scheme): string {
  return scheme === "dark" ? mixOklab(c.bubble.meBg, c.accent.solid, 0.2) : c.accent.solidPressed;
}

// ───────────────────────────────────────────── contrast (WCAG 2.x)

const channel = (c: number) => {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};

/** Relative luminance of an opaque hex colour. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** The WCAG contrast ratio of two opaque hex colours (1 to 21). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Under this much colour (OKLab chroma) a picture is grey enough that a coloured highlight would be a guess: graphite. */
const GREY_BELOW = 0.035;
/** A brown under this much colour reads as cocoa (the creatures' fur) more than coral, whose hue is next to it. */
const COCOA_BELOW = 0.09;

const hueOf = (color: string) => {
  const [, a, b] = oklabOf(color);
  return { hue: Math.atan2(b, a), chroma: Math.hypot(a, b) };
};

/**
 * The theme nearest a colour (a background picture's own, `BackdropPhoto.ground`): the coloured theme whose hue is nearest, graphite where the picture
 * has hardly any colour. Always one of the vetted themes, so every contrast chatTheme.test.ts measures still holds.
 */
export function nearestTheme(color: string): ChatThemeId {
  const here = hueOf(color);
  if (!(here.chroma >= GREY_BELOW)) return "graphite";
  let best: ChatThemeId = DEFAULT_CHAT_THEME;
  let gap = Number.POSITIVE_INFINITY;
  for (const theme of CHAT_THEMES) {
    if (theme.id === "graphite") continue;
    const there = hueOf(theme.shades.light.bubble).hue;
    const d = Math.abs(Math.atan2(Math.sin(here.hue - there), Math.cos(here.hue - there)));
    if (d < gap) {
      gap = d;
      best = theme.id;
    }
  }
  return best === "coral" && here.chroma < COCOA_BELOW ? "cocoa" : best;
}

/**
 * A picture's own colour for its highlight: the most colourful of its average (`ground`) and its edges in each look (`colors`). The average of a
 * picture with a blue sky over red rocks is a muddy grey; its sky is plainly blue.
 */
export function pictureColour(photo: { ground: string; colors: Record<Scheme, { top: string; bottom: string }> }): string {
  let best = photo.ground;
  let most = hueOf(best).chroma;
  for (const look of ["dark", "light"] as const) {
    for (const edge of [photo.colors[look].top, photo.colors[look].bottom]) {
      const c = hueOf(edge).chroma;
      if (c > most) {
        most = c;
        best = edge;
      }
    }
  }
  return best;
}

/** A kept choice as the theme it draws: `picture` is the theme nearest `ground` (the default with no picture), any other its own. */
export function resolveChatTheme(choice: string | null | undefined, ground: string | null | undefined): ChatThemeId {
  if (choice === PICTURE_THEME) return ground ? nearestTheme(ground) : DEFAULT_CHAT_THEME;
  return chatTheme(choice).id;
}
