// The takeover's one line of news (a take that gave nothing, control that moved to another screen, Sylo has the browser again, another screen holds the task):
// whole words in a band of their own under the header, wrapped, never cut to the header's width.
import { StyleSheet, View } from "react-native";
import { Text } from "../../../../ui";

export function HoldNote({ text, ink, fill }: { text: string; ink: string; fill: string }) {
  return (
    <View style={[styles.note, { backgroundColor: fill }]} accessibilityRole="alert" accessibilityLiveRegion="polite" accessible accessibilityLabel={text}>
      <Text variant="footnote" align="center" maxFontSizeMultiplier={1.6} style={{ color: ink }}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  note: { alignSelf: "stretch", marginTop: 8, marginHorizontal: 16, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 14, borderCurve: "continuous" },
});
