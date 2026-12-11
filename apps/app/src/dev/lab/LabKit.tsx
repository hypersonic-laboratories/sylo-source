/** Small building blocks for lab sections (dev only). */
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import type { ViewStyleProp } from "@/design/styles";
import { Text } from "@/ui";

export function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Text variant="eyebrow">{title}</Text>
        {note ? (
          <Text variant="footnote" color="tertiary">
            {note}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyleProp }) {
  const theme = useTheme();
  return <View style={[styles.card, { backgroundColor: theme.colors.bg.surface, boxShadow: theme.elevation.card }, style]}>{children}</View>;
}

export function Caption({ children }: { children: ReactNode }) {
  return (
    <Text variant="caption" color="tertiary" align="center">
      {children}
    </Text>
  );
}

export function Row({ children, style }: { children: ReactNode; style?: ViewStyleProp }) {
  return <View style={[styles.row, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  section: { gap: 14, paddingTop: 28 },
  sectionHead: { gap: 4 },
  card: { borderRadius: radius.card, borderCurve: "continuous", padding: 16, gap: 12 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 12, alignItems: "center" },
});
