/**
 * The padding of a list's `style` and `contentContainerStyle`, written the way the web's Legend List can use it. Legend List's web build spreads both styles onto
 * plain DOM elements (not react-native-web views), where React Native's padding shorthands are not CSS and are dropped without a word: a page that asked for
 * `paddingHorizontal: 16` got no side margin at all (the Logins page ran to the screen edge). The longhands are CSS, and Legend List reads them too (to place its
 * rows), so every shorthand is written out as the four sides, with React Native's precedence (a side beats its axis, an axis beats `padding`).
 */
import { type StyleProp, StyleSheet } from "react-native";

type Padding = Partial<
  Record<
    "padding" | "paddingHorizontal" | "paddingVertical" | "paddingLeft" | "paddingRight" | "paddingTop" | "paddingBottom" | "paddingStart" | "paddingEnd",
    unknown
  >
>;

const SHORTHANDS = ["padding", "paddingHorizontal", "paddingVertical", "paddingStart", "paddingEnd"] as const;

/** `style` with its padding shorthands written as sides; the same style, untouched, when it has none (so a list that was right keeps its style and its identity). */
export function domPadding<S>(style: StyleProp<S>): StyleProp<S> {
  const flat = StyleSheet.flatten(style) as (S & Padding) | undefined | null;
  if (!flat || !SHORTHANDS.some((key) => flat[key] !== undefined)) return style;
  const { padding, paddingHorizontal, paddingVertical, paddingStart, paddingEnd, ...rest } = flat;
  const side = (own: unknown, axis: unknown) => own ?? axis ?? padding;
  const sides = {
    paddingTop: side(flat.paddingTop, paddingVertical),
    paddingBottom: side(flat.paddingBottom, paddingVertical),
    paddingLeft: side(flat.paddingLeft, paddingHorizontal),
    paddingRight: side(flat.paddingRight, paddingHorizontal),
    // start and end are the logical sides: CSS names them as such
    paddingInlineStart: paddingStart,
    paddingInlineEnd: paddingEnd,
  };
  return { ...rest, ...Object.fromEntries(Object.entries(sides).filter(([, value]) => value !== undefined)) } as S;
}
