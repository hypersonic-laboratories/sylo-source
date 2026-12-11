/**
 * A chat card's ground over the person's background. With none, the card's own plain ground. Over a picture or the Sylo sky, glass: the solid ground the
 * card would have there, drawn at `GLASS_ALPHA`, so the background shows through it while its words keep the contrast the page's own words are held to (a
 * picture is dimmed or lightened for them; the sky's ground is its own, a step off the hour). Solid where the person asks for less transparency. On the web
 * the glass also blurs what it covers; a phone draws the fill alone, as the sky's glass does.
 *
 * Heads-up (../ui/UiHeadsUp) is glass on a reply's grey; the phone cards (./phone) on a card's white (`CardShell`'s `glass`).
 */
import { Platform, StyleSheet, type ViewStyle } from "react-native";
import { type Theme, useFloatColors, useReduceTransparency, useTheme } from "@/design";
import { atAlpha } from "@/design/backdrop/panels";

/** How much of the card's ground is drawn over a picture or the sky: the rest is the background showing through. */
export const GLASS_ALPHA = 0.7;
/** What the web's glass does to the background under it: blurred, so only its colour and light come through, never its lines. */
const GLASS_BLUR = "blur(24px) saturate(1.2)";

/**
 * The ground for a background: `plain` with none; over a picture the page's own ground for the card (a computer's tint and all), over the sky the
 * hour's `floating` one, either at `GLASS_ALPHA`, or solid where the person asks for less transparency.
 */
export function cardGround(background: Theme["background"], plain: string, floating: string, reduceTransparency: boolean): { ground: string; glass: boolean } {
  if (background === "none") return { ground: plain, glass: false };
  const solid = background === "photo" ? plain : floating;
  return reduceTransparency ? { ground: solid, glass: false } : { ground: atAlpha(solid, GLASS_ALPHA), glass: true };
}

export type CardGround = {
  ground: string;
  /** Whether the background shows through. */
  glass: boolean;
  /** Glass's edge: a hairline rim, so it holds over a busy picture, and the web's blur. Null on a solid ground. */
  edge: ViewStyle | null;
  /** The ground of a well in the card (a quote, the words of a text, a quiet button): the card's own sunken grey, or on glass the words' colour, faint. */
  well: string;
};

/** `bubble`: a block drawn as a reply (a bubble's grey); `surface`: a card of its own on the page (a request's white). */
export function useCardGround(kind: "bubble" | "surface"): CardGround {
  const theme = useTheme();
  const float = useFloatColors();
  const reduceTransparency = useReduceTransparency();
  const { colors, isDark } = theme;
  const plain = kind === "bubble" ? colors.bubble.themBg : colors.bg.surface;
  const floating = kind === "bubble" ? float.bubble.themBg : float.bg.surfaceRaised;
  const { ground, glass } = cardGround(theme.background, plain, floating, reduceTransparency);
  return {
    ground,
    glass,
    edge: glass
      ? {
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border.subtle,
          ...(Platform.OS === "web" ? ({ backdropFilter: GLASS_BLUR, WebkitBackdropFilter: GLASS_BLUR } as object) : null),
        }
      : null,
    // a solid grey well would stand out of the glass as a block of the plain card: the words' own colour, faint, reads on any picture and every sky
    well: glass ? atAlpha(colors.text.primary, isDark ? 0.1 : 0.06) : colors.bg.sunken,
  };
}
