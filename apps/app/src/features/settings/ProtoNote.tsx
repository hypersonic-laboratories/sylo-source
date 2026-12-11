/**
 * The honesty line where it can't be missed (as the code step's "Use 123456", and the connect sheet's
 * box): an info glyph, the "Prototype: …" sentence in strong words, then what happens instead.
 *
 *   <ProtoNote lead="Prototype: nothing is sent yet." rest="Your feedback stays on this device." />
 */
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";

import { MOCK } from "@/api/config";
import { radius, typeScale, useTheme, type ViewStyleProp } from "@/design";
import { Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { useWellFill } from "./shell/dialog";

const INFO = 16;

export function ProtoNote({ lead, rest, style }: { lead: string; rest?: string; style?: ViewStyleProp }) {
  const { colors: c } = useTheme();
  const well = useWellFill();
  const fontScale = useFontScale();
  // only the sample-data build has "Prototype: …" notes: what they say would not be true of a build with a backend
  if (!MOCK) return null;
  // the glyph sits on the note's first line, however large the words get
  const infoTop = Math.max(0, (typeScale.footnote.lineHeight * fontScale - INFO) / 2);
  return (
    <View style={[styles.note, { backgroundColor: well }, style]} accessible accessibilityLabel={rest ? `${lead} ${rest}` : lead}>
      <SymbolView name={{ ios: "info.circle", android: "info", web: "info" }} size={INFO} tintColor={c.text.secondary} style={{ marginTop: infoTop }} />
      <Text variant="footnote" color="secondary" style={styles.flex}>
        <Text variant="footnote" style={{ color: c.text.primary, fontWeight: "600" }}>
          {lead}
        </Text>
        {rest ? ` ${rest}` : null}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  note: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radius.row,
    borderCurve: "continuous",
  },
  flex: { flex: 1, minWidth: 0 },
});
