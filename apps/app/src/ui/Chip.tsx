/**
 * The two parts every strip of chips and pills is made of (rules and reasons: ./chip-layout.ts):
 *
 *   <ChipRow>
 *     <Pressable style={chipLayout.chip}>
 *       <ChipWord variant="caption">Featured</ChipWord>
 *       <ChipName variant="caption.strong">{page.name}</ChipName>
 *     </Pressable>
 *   </ChipRow>
 *
 * `ChipWord` is a word that stays whole: one line that is never cut at a letter (ONE_LINE) and never narrower than its text. `ChipName` is the one part of a chip
 * that gives way, ending at a word with a "…". `ChipRow` wraps its chips onto the next line when they do not fit together.
 */
import type { ReactNode } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";

import { chipLayout } from "./chip-layout";
import { ONE_LINE } from "./oneLine";
import { Text, type TextProps } from "./Text";

const styles = StyleSheet.create(chipLayout);

/** A strip of chips: wraps to the next line instead of running past the screen's edge. */
export function ChipRow({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.row, style]}>{children}</View>;
}

/** A word inside a chip that is always shown whole, on one line, at any text size. */
export function ChipWord({ style, ...rest }: TextProps) {
  return <Text {...rest} {...ONE_LINE} style={[styles.word, style]} />;
}

/** The open-ended text of a chip (a name): one line that gives way first, ending at a word with a "…". */
export function ChipName({ style, ...rest }: TextProps) {
  return <Text {...rest} numberOfLines={1} style={[styles.name, style]} />;
}

export { chipLayout };
