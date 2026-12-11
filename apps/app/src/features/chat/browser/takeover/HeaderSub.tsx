// The phone header's second line. A task in the person's own Chrome reads "Chrome on Mac on bbc.com · Needs you" as one line at any width: the device phrase and the
// task's standing keep their room and the site, which is only ever the page's address, is what is cut (at its end). The seal is a lock before the device phrase
// (read out as "Sealed"); the words are what the device verified, never the cloud's.
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { Text } from "../../../../ui";
import type { HeaderParts } from "./header";
import { partsText } from "./header";

const LOCK: SymbolViewProps["name"] = { ios: "lock.fill", android: "lock", web: "lock" };

/** How much more of the squeeze the site takes than the words beside it: they shrink only when the site is gone. */
const KEEP = 0.001;

export function HeaderSub({ parts, ink }: { parts: HeaderParts; ink: string }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={partsText(parts)}>
      {parts.sealed ? <SymbolView name={LOCK} size={11} weight="semibold" tintColor={ink} style={styles.lock} /> : null}
      <Text variant="footnote" numberOfLines={1} maxFontSizeMultiplier={1.4} style={[styles.part, { color: ink, flexShrink: KEEP }]}>
        {parts.device}
      </Text>
      {parts.site ? (
        <Text variant="footnote" numberOfLines={1} maxFontSizeMultiplier={1.4} style={[styles.part, { color: ink, flexShrink: 1 }]}>
          {` on ${parts.site}`}
        </Text>
      ) : null}
      {parts.stands ? (
        <Text variant="footnote" numberOfLines={1} maxFontSizeMultiplier={1.4} style={[styles.part, { color: ink, flexShrink: KEEP }]}>
          {` · ${parts.stands}`}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "center", flexShrink: 1, maxWidth: "100%" },
  lock: { width: 11, height: 11, marginRight: 4 },
  part: { flexShrink: 0 },
});
