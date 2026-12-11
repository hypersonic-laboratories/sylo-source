/**
 * A source's emoji (./view `sourceEmoji`): a speech bubble for a chat, a page for the Sylo guide. One plain Text, the way the Tasks tab marks a thing,
 * so the same source wears the same mark in every list it is in. It is decoration: the row's words already say what the source is.
 */
import { StyleSheet, View } from "react-native";

import { Text } from "@/ui";

export function SourceEmoji({ emoji, size = 20 }: { emoji: string; size?: number }) {
  return (
    <View style={[styles.box, { width: size + 8, height: size + 8 }]} accessible={false} importantForAccessibility="no-hide-descendants">
      <Text accessible={false} style={{ fontSize: size, lineHeight: size + 6 }}>
        {emoji}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: "center", justifyContent: "center" },
});
