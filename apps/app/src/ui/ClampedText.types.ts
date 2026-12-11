import type { Ref } from "react";
import type { Text as RNText, TextProps as RNTextProps } from "react-native";

/** What `Text` hands `ClampedText`: a string cut to `limit` lines at a word. `textStyle` is the token's and the screen's, `rest` every other prop of the text (its ref too). */
export type ClampedTextProps = {
  readonly text: string;
  readonly limit: number;
  readonly textStyle: RNTextProps["style"];
  readonly cap: number | undefined;
  readonly rest: Omit<RNTextProps, "children" | "style" | "numberOfLines" | "maxFontSizeMultiplier"> & { ref?: Ref<RNText> };
};
