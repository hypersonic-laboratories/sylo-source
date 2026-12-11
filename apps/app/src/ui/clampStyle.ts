/**
 * Where the style of a clamped text goes on iOS and Android, where a cut is drawn over the full text (ClampedText.tsx): the keys that place the text among its
 * siblings or dress its box belong to the wrapper (so the wrapper is where the text was), the rest (type, padding) to the text. Pure, so it is tested without a view.
 */
import type { TextStyle, ViewStyle } from "react-native";

/** The style keys that place a text among its siblings or dress its box: they move to the wrapper, so the wrapper is where the text was. */
const OUTER = new Set(
  // one string, not a list of names: a lone word in quotes reads as an icon name to the web font subsetter
  "position top right bottom left start end zIndex flex flexGrow flexShrink flexBasis alignSelf margin marginTop marginRight marginBottom marginLeft marginStart marginEnd marginHorizontal marginVertical width height minWidth maxWidth minHeight maxHeight aspectRatio opacity transform display backgroundColor borderRadius borderCurve borderColor borderWidth borderTopWidth borderRightWidth borderBottomWidth borderLeftWidth borderStartWidth borderEndWidth borderTopColor borderRightColor borderBottomColor borderLeftColor overflow elevation shadowColor shadowOffset shadowOpacity shadowRadius".split(
    " ",
  ),
);

export function apart(style: TextStyle | undefined): { outer: ViewStyle; inner: TextStyle } {
  const outer: Record<string, unknown> = {};
  const inner: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(style ?? {})) (OUTER.has(key) ? outer : inner)[key] = value;
  return { outer: outer as ViewStyle, inner: inner as TextStyle };
}

/** The keys of a text's style that the native view cannot draw: that text keeps the platform's own clamp. */
const UNDRAWN = ["textShadowColor", "textShadowOffset", "textShadowRadius", "textDecorationColor", "textDecorationStyle"] as const;

/** What the native view is told about the type (everything but the text, the line limit and the scale cap), or null where the view cannot draw this text as React Native would. */
export type NativeType = {
  readonly fontFamily?: string;
  readonly fontSize: number;
  readonly fontWeight?: string;
  readonly fontStyle?: string;
  readonly lineHeight?: number;
  readonly letterSpacing?: number;
  readonly color: number;
  readonly textAlign?: string;
  readonly underline: boolean;
  readonly strikethrough: boolean;
  readonly tabularNumbers: boolean;
  readonly allowFontScaling: boolean;
  readonly includeFontPadding?: boolean;
  readonly textBreakStrategy?: string;
  readonly hyphenationFrequency?: string;
  readonly lineBreakStrategy?: string;
  /** The text-transform (uppercase, lowercase or capitalize): applied to the words before they are drawn, as the platform applies it to its own text. */
  readonly transform?: string;
};

/** The padding of a text, by side (dp): the native view is laid out inside it, as the platform draws text inside its own padding. */
export type Pads = { readonly paddingTop: number; readonly paddingBottom: number; readonly paddingStart: number; readonly paddingEnd: number };

type Style = Record<string, unknown>;

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** The padding of `inner` by side. Undefined where a padding is not a plain number (a percentage), which the view cannot be inset by. */
export function padsOf(inner: TextStyle): Pads | undefined {
  const s = inner as Style;
  for (const k of Object.keys(s)) if (k.startsWith("padding") && s[k] !== undefined && num(s[k]) === undefined) return undefined;
  const all = num(s.padding) ?? 0;
  const vertical = num(s.paddingVertical) ?? all;
  const horizontal = num(s.paddingHorizontal) ?? all;
  return {
    paddingTop: num(s.paddingTop) ?? vertical,
    paddingBottom: num(s.paddingBottom) ?? vertical,
    paddingStart: num(s.paddingStart) ?? num(s.paddingLeft) ?? horizontal,
    paddingEnd: num(s.paddingEnd) ?? num(s.paddingRight) ?? horizontal,
  };
}

/** What each text-transform does to the words, as the platform does it to its own text (keys not quoted: the icon-name scan of subset-fonts.test.ts reads quoted words). */
const TRANSFORMS: Record<string, (text: string) => string> = {
  uppercase: (text) => text.toLocaleUpperCase(),
  lowercase: (text) => text.toLocaleLowerCase(),
  capitalize: (text) => text.replace(/(^|\s)(\S)/gu, (_m, space: string, c: string) => space + c.toLocaleUpperCase()),
};

/** Applies a text-transform to the words, as the platform does for its own text. */
export function transformed(text: string, transform: string | undefined): string {
  return transform !== undefined && Object.hasOwn(TRANSFORMS, transform) ? (TRANSFORMS[transform] as (text: string) => string)(text) : text;
}

/**
 * The type the native view draws, from the text's own style and props, or null where it could not draw what the platform draws (a text shadow, a decoration colour or
 * style, a font variant other than tabular numbers, a colour that is not a plain one, a Dynamic Type ramp): that text keeps the platform's own clamp.
 * `colorOf` turns a colour into the number the view takes (`processColor`).
 */
export function nativeType(inner: TextStyle, props: Record<string, unknown>, colorOf: (c: unknown) => unknown): NativeType | null {
  const s = inner as Style;
  for (const k of UNDRAWN) if (s[k] !== undefined) return null;
  if (s.textTransform !== undefined && !(Object.hasOwn(TRANSFORMS, String(s.textTransform)) || s.textTransform === "none")) return null;
  if (props.dynamicTypeRamp !== undefined) return null;
  const variants = s.fontVariant;
  if (Array.isArray(variants) && variants.some((v) => v !== "tabular-nums")) return null;
  if (typeof variants === "string") return null;
  const color = colorOf(s.color ?? "#000000");
  if (typeof color !== "number") return null;
  const weight = s.fontWeight === undefined ? undefined : String(s.fontWeight);
  const line = s.textDecorationLine as string | undefined;
  const out: Record<string, unknown> = {
    fontSize: num(s.fontSize) ?? 14,
    color,
    underline: line === "underline" || line === "underline line-through",
    strikethrough: line === "line-through" || line === "underline line-through",
    tabularNumbers: Array.isArray(variants) && variants.includes("tabular-nums"),
    allowFontScaling: props.allowFontScaling !== false,
  };
  if (typeof s.fontFamily === "string") out.fontFamily = s.fontFamily;
  if (weight !== undefined) out.fontWeight = weight;
  if (typeof s.fontStyle === "string") out.fontStyle = s.fontStyle;
  if (num(s.lineHeight) !== undefined) out.lineHeight = s.lineHeight;
  if (num(s.letterSpacing) !== undefined) out.letterSpacing = s.letterSpacing;
  if (typeof s.textAlign === "string") out.textAlign = s.textAlign;
  if (typeof s.includeFontPadding === "boolean") out.includeFontPadding = s.includeFontPadding;
  if (typeof props.textBreakStrategy === "string") out.textBreakStrategy = props.textBreakStrategy;
  if (typeof props.android_hyphenationFrequency === "string") out.hyphenationFrequency = props.android_hyphenationFrequency;
  if (typeof props.lineBreakStrategyIOS === "string") out.lineBreakStrategy = props.lineBreakStrategyIOS;
  if (typeof s.textTransform === "string" && s.textTransform !== "none") out.transform = s.textTransform;
  return out as NativeType;
}
