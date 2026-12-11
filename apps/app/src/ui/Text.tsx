/**
 * Text: the only way screens set type. `variant` is a type token, `color` a semantic role.
 *
 *   <Text variant="display">Hi, I'm Sylo.</Text>
 *   <Text variant="footnote" color="tertiary">Only used to stop spam accounts.</Text>
 *
 * Composition: RN <Text> with the token's style + its maxFontSizeMultiplier (display/chrome only;
 * body is never clamped).
 *
 *   <Text variant="title.1" wholeWords>Turn on Transcendence?</Text>   // never "Transcenden / ce?" at AX sizes
 */
import { type Ref, useState } from "react";
import { type LayoutChangeEvent, Platform, Text as RNText, type TextProps as RNTextProps, StyleSheet, useWindowDimensions } from "react-native";

import { type Theme, useTheme } from "../design/theme";
import type { TextColorRole } from "../design/tokens";
import { face, type TypeStyle, type TypeToken, typeScale } from "../design/typography";
import { ClampedText } from "./ClampedText";
import { clampLimit, wordsOf } from "./clamp";
import { withLinkKeys } from "./linkKeys";
import { longestWord } from "./typeset";
import { useFontScale } from "./useFontScale";

export type TextProps = RNTextProps & {
  variant?: TypeToken;
  color?: TextColorRole;
  align?: "auto" | "left" | "right" | "center" | "justify";
  /**
   * Its words never break inside themselves at accessibility sizes (a title naming a long word):
   * from 1.3× up, the scale is capped where its longest word fits the line, measured at 1× with an
   * unseen sibling. Only for a Text that is its own block (never nested in another Text), with a
   * string as its children.
   */
  wholeWords?: boolean;
  /** A one-line text in a box that hugs its words, up to a cap (a pill's status): cut where the line runs out, not at a word that leaves the box short (clamp.ts `clampLimit`). */
  fillLine?: boolean;
  /** The native text, as React 19 passes a ref through the props: to move a screen reader's focus to a heading. */
  ref?: Ref<RNText>;
};

export function resolveTextColor(theme: Theme, role: TextColorRole): string {
  const c = theme.colors;
  switch (role) {
    case "accent":
      return c.accent.text;
    case "success":
      return c.status.successText;
    case "warning":
      return c.status.warningText;
    case "danger":
      return c.status.dangerText;
    default:
      return c.text[role];
  }
}

/** A screen that sets its own weight on the text (and no family) gets that weight's Inter face, as the token's own weight has, with the weight that goes with the face (`face`: a 700 is SemiBold's 600 on the phones, where Android draws the system's bold for it). */
function ownFace(token: Omit<TypeStyle, "maxFontSizeMultiplier">, style: RNTextProps["style"]) {
  if (!style || !token.fontFamily?.includes("Inter")) return null;
  const { fontWeight, fontFamily } = StyleSheet.flatten(style) ?? {};
  if (fontFamily || !fontWeight) return null;
  const w = String(fontWeight);
  const weight = w === "bold" ? "700" : w === "normal" ? "400" : w;
  return weight === "400" || weight === "500" || weight === "600" || weight === "700" ? face(weight) : null;
}

export function Text({ variant = "body", color, align, style, maxFontSizeMultiplier, wholeWords, fillLine, ...props }: TextProps) {
  const theme = useTheme();
  // words that act as a link open from the keyboard too (./linkKeys): decided here once, for every link in the app
  const rest = withLinkKeys(props, Platform.OS === "web");
  const { maxFontSizeMultiplier: cap, ...tokenStyle } = typeScale[variant];
  const role: TextColorRole = color ?? (variant === "eyebrow" ? "eyebrow" : "primary");
  const textStyle = [tokenStyle, { color: resolveTextColor(theme, role) }, align ? { textAlign: align } : null, style, ownFace(tokenStyle, style)];
  const { children, numberOfLines: _lines, ellipsizeMode: _mode, ...others } = rest;
  const capped = maxFontSizeMultiplier ?? cap;
  // a text cut to a number of lines ends at a word, with a "…" (ClampedText); clamp.ts says which texts keep the platform's own clamp
  const limit = clampLimit({ ...rest, fillLine });
  const words = wordsOf(children);
  if (wholeWords && typeof children === "string") return <WholeWords {...rest} limit={limit} variant={variant} textStyle={textStyle} cap={capped} />;
  if (limit !== undefined && words !== undefined) return <ClampedText text={words} limit={limit} textStyle={textStyle} cap={capped} rest={others} />;
  return <RNText maxFontSizeMultiplier={capped} style={textStyle} {...rest} />;
}

/**
 * `wholeWords`: the scale capped where the longest word fits the line (its hooks only where asked).
 * The line is the text's own box, so where that box hugs its words, capping the text narrows the
 * box: a narrower reading while our cap holds is our own doing, never less room, and is kept out of
 * the measure (else each pass capped smaller, down to 1x: an email account at AX5). A
 * reading from another window width (a rotation) is dropped: the text measures again, unclamped. A text clamped to a number of lines (`limit`) is drawn by
 * ClampedText with that cap, so it ends at a word as well.
 */
function WholeWords({
  variant,
  textStyle,
  cap,
  limit,
  onLayout,
  ...rest
}: RNTextProps & { variant: TypeToken; textStyle: RNTextProps["style"]; cap: number | undefined; limit: number | undefined }) {
  const { width: windowW } = useWindowDimensions();
  const fontScale = useFontScale();
  const [line, setLine] = useState({ w: 0, windowW: 0 });
  const lineW = line.windowW === windowW ? line.w : 0;
  const [wordW, setWordW] = useState(0);
  const fit = fontScale >= 1.3;
  const longest = fit ? longestWord(String(rest.children)) : "";
  const scale = cap ? Math.min(fontScale, cap) : fontScale;
  const wordCap = fit && lineW > 0 && wordW > 0 && wordW * scale > lineW ? Math.max(1, (lineW / wordW) * 0.98) : undefined;
  const { maxFontSizeMultiplier: _tokenCap, ...tokenStyle } = typeScale[variant];
  const { children, numberOfLines: _lines, ellipsizeMode: _mode, ...others } = rest;
  const onLine = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (fit) setLine((prev) => (wordCap !== undefined && prev.windowW === windowW && w < prev.w ? prev : { w, windowW }));
    onLayout?.(e);
  };
  return (
    <>
      {limit === undefined ? (
        <RNText maxFontSizeMultiplier={wordCap ?? cap} style={textStyle} onLayout={onLine} {...rest} />
      ) : (
        <ClampedText text={String(children)} limit={limit} textStyle={textStyle} cap={wordCap ?? cap} rest={{ ...others, onLayout: onLine }} />
      )}
      {fit ? (
        <RNText
          maxFontSizeMultiplier={1}
          numberOfLines={1}
          onLayout={(e) => setWordW(e.nativeEvent.layout.width)}
          style={[tokenStyle, MEASURE]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {longest}
        </RNText>
      ) : null}
    </>
  );
}

/** The longest word, unseen and out of the flow, measured for `wholeWords`. */
const MEASURE = { position: "absolute", opacity: 0, top: 0, start: 0 } as const;
