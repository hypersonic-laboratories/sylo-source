/**
 * Style types that match what <View>/<Text> actually accept.
 *
 * Why: Expo's react-native-web augmentation widens RN's `ViewStyle` interface (position 'fixed' |
 * 'sticky', web-only props), so `StyleProp<ViewStyle>` no longer fits RN 0.88's View `style` prop.
 * Use these instead of importing ViewStyle/StyleProp from 'react-native'.
 */
import type { StyleProp, TextProps, ViewProps } from "react-native";

/** For a `style` prop that is passed through to a View. */
export type ViewStyleProp = ViewProps["style"];
/** For a `style` prop that is passed through to a Text. */
export type TextStyleProp = TextProps["style"];
/** One style object a View accepts (use for computed style objects). */
export type Style = NonNullable<ViewStyleProp> extends StyleProp<infer T> ? T : never;
