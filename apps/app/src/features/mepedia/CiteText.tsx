/**
 * CiteText: a citation inside a line of Mepedia's text ("[1]", a link to its reference), 34 pt to press on the web with nothing moved.
 * A Text in every other way: the caller gives its words, its role, its name and its press.
 *
 *   <CiteText variant="footnote" accessibilityRole="link" accessibilityLabel="Source 1" onPress={…} style={…}>[1]</CiteText>
 *
 * - The web: its padding reaches 34 pt each way and a negative margin takes the sides back (@/ui/hit-area CITE_HIT), so the words stay
 *   where they were. Two citations side by side ("[2][3]") would reach over each other's marks: each mark, and the full height above and
 *   below it, sits over the reach (a positioned inner span), so a press on a mark is always its own citation's; side by side, each is
 *   its mark and its outer side to press (about 26 × 34), alone the full 34 × 34.
 * - The phones: a link inside a line of text takes no slop or padding there, so it is the Text it was.
 */
import { Platform, Text as RNText, StyleSheet } from "react-native";

import { Text, type TextProps } from "@/ui";
import { CITE_HIT } from "@/ui/hit-area";

const WEB = Platform.OS === "web";

export function CiteText({ children, style, ...rest }: TextProps) {
  if (!WEB) {
    return (
      <Text {...rest} style={style}>
        {children}
      </Text>
    );
  }
  return (
    <Text {...rest} style={[style, styles.reach]}>
      <RNText style={styles.mark}>{children}</RNText>
    </Text>
  );
}

const styles = StyleSheet.create({
  reach: CITE_HIT,
  // above the reach of the citation beside it, its own column the full height (web only: a nested span inherits the citation's type and colour)
  mark: { position: "relative", zIndex: 1, paddingVertical: CITE_HIT.paddingVertical },
});
