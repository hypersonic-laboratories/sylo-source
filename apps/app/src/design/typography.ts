/**
 * Type scale as React Native text styles.
 *
 * - Every phone and the web set text in Inter, per weight (below), a licence-free face. A style that names its own
 *   family (mono) keeps it.
 * - Sizes per role: page title 24, feed card title 17, drawer app row 17, chat and feed text 15 on a 22 line, ideas text 14 on 21,
 *   secondary 14. The scale is flat: it was a step larger at every role but the drawer's rows.
 * - THE ONLY PLACE A FONT SIZE IS WRITTEN. `type-scale.guard.test.ts` fails on a raw `fontSize` number anywhere else in the app, so a change
 *   here reaches every screen, and the system font scale (1.0 to 2.0, `maxFontSizeMultiplier` below) multiplies whatever is set here.
 * - Tracking (polish #23): every Inter style below 20 pt takes Inter's own tracking for its size (`interTracking`, from Inter's dynamic
 *   metrics: −0.13 pt at 15, −0.22 at 17, a hair open at 11 and 12), as the system face's tracking table did for SF. A style that names its
 *   own `letterSpacing` keeps it: the titles and display sizes (their tighter setting is the design's own), the eyebrow's open capitals, mono.
 * - `maxFontSizeMultiplier` caps display/chrome only. Body and chat text are never clamped.
 * - Titles follow their own iOS text style (each scales with it): React Native grows every style
 *   by ONE multiplier (3.57× at AX5), while iOS grows a title far less than body text (title1: 28 →
 *   58 pt at AX5, not 100). Each title is capped at its iOS size at AX5 (largeTitle 60/34, title1
 *   58/28, title2 56/22, title3 55/20), so a heading wraps between words instead of breaking one
 *   ("Good mornin / g.") or running off the screen. Below AX5 the multipliers agree closely enough.
 */
import { Platform } from "react-native";
import { PHONE_FACE as FACE, faceStyle, INTER_FAMILY } from "../core/theme/inter-faces";

export type TypeToken =
  | "display.xl"
  | "display"
  | "title.large"
  | "title.1"
  | "title.2"
  | "title.3"
  | "title.card"
  | "headline"
  | "row"
  | "input"
  | "button"
  | "button.quiet"
  | "body"
  | "body.long"
  | "mono.code"
  | "callout"
  | "subheadline"
  | "subheadline.strong"
  | "footnote"
  | "caption"
  | "caption.strong"
  | "caption2"
  | "eyebrow"
  | "numeric.display"
  | "mono.words"
  | "mono.small";

/** A type token: plain values, assignable to any Text/TextInput style. */
export type TypeStyle = {
  fontFamily?: string;
  fontSize: number;
  lineHeight: number;
  fontWeight: "400" | "500" | "600" | "700";
  letterSpacing?: number;
  textTransform?: "uppercase";
  fontVariant?: "tabular-nums"[];
  maxFontSizeMultiplier?: number;
};

const mono = Platform.select({ ios: "ui-monospace", android: "monospace", default: '"Geist Mono", ui-monospace, "SF Mono", Menlo, monospace' });
// Sylo sets its words in Inter, a licence-free face.
// On the phones one face per weight, named as core/theme/fonts.ts registers them (SessionBridge loads the files): the weight rides in
// the family's name, and a family asked for a heavier weight than its face draws a synthetic one. On the web (the desktop's webview too) it is ONE family,
// `INTER_FAMILY`, whose three faces are registered with real weight descriptors (core/theme/inter-faces.ts), and the weight picks the face: 400 Regular,
// 500 Medium, 600 and up SemiBold, the same in Chrome and in WebKit. Until a face is in, the system's draws, as before.
const webStack = `${INTER_FAMILY}, "Inter Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, system-ui, sans-serif`;

/**
 * The face that draws `weight`. On the phones the family IS the weight; on the web it is the one Inter family, so whoever uses this on a text must
 * also set the weight (`face` does both: a style that spells a `fontFamily` from here without a `fontWeight` draws Regular on the web).
 */
export const family = (weight: TypeStyle["fontWeight"]): string => (Platform.OS === "web" ? webStack : FACE[weight]);

/**
 * A weight's face for a style that sets its own: the family and the weight that go together, on every platform (`faceWeight`: the web's one family picks its face
 * by the weight; the phones name the face in the family and the weight must say the same, or iOS picks the face closest to a token's weight under it).
 */
export const face = (weight: TypeStyle["fontWeight"]): { fontFamily: string; fontWeight: TypeStyle["fontWeight"] } => faceStyle(Platform.OS, weight, webStack);

/**
 * Inter's tracking at `size` pt, in pt, rounded to a hundredth: its dynamic metrics' curve, tracking = size × (a + b·e^(c·size)) em with
 * a −0.0223, b 0.185, c −0.1745 (rsms.me/inter/dynmetrics). Small sizes open a hair and larger ones close: 11 +0.05, 12 +0.01, 13 −0.04, 14 −0.09,
 * 15 −0.13, 16 −0.18, 17 −0.22, 18 −0.26.
 */
export function interTracking(size: number): number {
  const em = -0.0223 + 0.185 * Math.exp(-0.1745 * size);
  return Math.round(size * em * 100) / 100 || 0;
}

/** A style in Inter: its face, and Inter's tracking for its size unless it names its own. */
const t = (s: TypeStyle): TypeStyle =>
  s.fontFamily ? s : { fontFamily: family(s.fontWeight), ...(s.letterSpacing === undefined ? { letterSpacing: interTracking(s.fontSize) } : null), ...s };

export const typeScale: Record<TypeToken, TypeStyle> = {
  "display.xl": t({ fontSize: 48, lineHeight: 50, fontWeight: "600", letterSpacing: -1.4, maxFontSizeMultiplier: 1.3 }),
  display: t({ fontSize: 40, lineHeight: 44, fontWeight: "600", letterSpacing: -1.1, maxFontSizeMultiplier: 1.3 }),
  // the page title (Feed, Ideas, a settings page) and the drawer's name: 24 (it was 30)
  "title.large": t({ fontSize: 24, lineHeight: 30, fontWeight: "600", letterSpacing: -0.3, maxFontSizeMultiplier: 1.76 }),
  "title.1": t({ fontSize: 22, lineHeight: 28, fontWeight: "600", letterSpacing: -0.3, maxFontSizeMultiplier: 2.07 }),
  "title.2": t({ fontSize: 20, lineHeight: 26, fontWeight: "600", letterSpacing: -0.3, maxFontSizeMultiplier: 2.55 }),
  "title.3": t({ fontSize: 18, lineHeight: 24, fontWeight: "600", letterSpacing: -0.25, maxFontSizeMultiplier: 2.75 }),
  // a post's headline in the feed: as large as a row's title, in the heavier weight (it was title.3 at 20)
  "title.card": t({ fontSize: 17, lineHeight: 22, fontWeight: "600", maxFontSizeMultiplier: 2.75 }),
  headline: t({ fontSize: 17, lineHeight: 22, fontWeight: "500" }),
  // an app or a place in the drawer: 17, regular weight (a chat's own title there is `body`)
  row: t({ fontSize: 17, lineHeight: 22, fontWeight: "400" }),
  // what a person types: never under 16, which is where iOS Safari stops zooming the page into a field
  input: t({ fontSize: 16, lineHeight: 22, fontWeight: "400" }),
  // a button's label by how loud the answer is: the act (ink, deep) is semibold, the answer beside it that is not the act (outline, ghost)
  // a step lighter, so "Not now" never competes with the yes (the pair: the act bold, the other plain)
  button: t({ fontSize: 15, lineHeight: 21, fontWeight: "600" }),
  "button.quiet": t({ fontSize: 14, lineHeight: 20, fontWeight: "500" }),
  // chat, a feed post's words, a sheet's reading text: 15 on a 22 line (it was 17 on 24)
  body: t({ fontSize: 15, lineHeight: 22, fontWeight: "400" }),
  "body.long": t({ fontSize: 15, lineHeight: 23, fontWeight: "400" }),
  "mono.code": { fontFamily: mono, fontSize: 15, lineHeight: 22, fontWeight: "400", letterSpacing: 0 },
  // the words under an idea's title: 14 on a 21 line
  callout: t({ fontSize: 14, lineHeight: 21, fontWeight: "400" }),
  subheadline: t({ fontSize: 14, lineHeight: 20, fontWeight: "400" }),
  "subheadline.strong": t({ fontSize: 14, lineHeight: 20, fontWeight: "500" }),
  footnote: t({ fontSize: 13, lineHeight: 18, fontWeight: "400" }),
  caption: t({ fontSize: 12, lineHeight: 16, fontWeight: "400" }),
  "caption.strong": t({ fontSize: 12, lineHeight: 16, fontWeight: "500" }),
  caption2: t({ fontSize: 11, lineHeight: 13, fontWeight: "500", maxFontSizeMultiplier: 1.2 }),
  eyebrow: t({ fontSize: 11, lineHeight: 16, fontWeight: "600", letterSpacing: 1.4, textTransform: "uppercase", maxFontSizeMultiplier: 1.2 }),
  // scales with largeTitle: 70 pt at AX5, where one multiplier made Sparks 143 pt and ran them off the screen
  "numeric.display": t({ fontSize: 40, lineHeight: 44, fontWeight: "600", letterSpacing: -1.2, fontVariant: ["tabular-nums"], maxFontSizeMultiplier: 1.76 }),
  "mono.words": { fontFamily: mono, fontSize: 17, lineHeight: 24, fontWeight: "500", letterSpacing: 0 },
  "mono.small": { fontFamily: mono, fontSize: 13, lineHeight: 18, fontWeight: "400", letterSpacing: 0 },
};

/** Split a type token into the RN style and its Text-prop cap. */
export function typeStyle(token: TypeToken): { style: Omit<TypeStyle, "maxFontSizeMultiplier">; maxFontSizeMultiplier?: number } {
  const { maxFontSizeMultiplier, ...style } = typeScale[token];
  return { style, maxFontSizeMultiplier };
}
