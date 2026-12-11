import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

/**
 * The top line of an authenticator row: the site's disc, the site and the account, and its actions. Beside the site, they leave it less room than its own word
 * needs at large text, so from `stacked` on they take the line under it.
 *
 * Nothing here changes a view's `flexBasis` (or `flex`) between the two arrangements, and nothing may: a mounted view whose basis changes keeps the one Yoga computed
 * first on Android (react/react-native#59741), so a row that gained `flexBasis: "100%"` when the person made the text larger, with Vault open, stayed on the site's
 * line, with Show split in its word and Remove off the screen (owner-clipboard-2, D1). The site keeps one basis, and the actions take the line under it by their
 * `width`, which Yoga does read again (code-row.render.test.ts holds this at 1.0 and 1.6).
 */
export function CodeTop({ stacked, disc, label, title, actions }: { stacked: boolean; disc: ReactNode; label: string; title: ReactNode; actions: ReactNode }) {
  return (
    <View style={styles.top}>
      {disc}
      <View style={styles.title} accessible accessibilityLabel={label}>
        {title}
      </View>
      <View style={[styles.actions, stacked && styles.actionsStacked]}>{actions}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4 },
  title: { flexGrow: 1, flexShrink: 1, flexBasis: 110, minWidth: 0 },
  actions: { flexDirection: "row", alignItems: "center", columnGap: 12 },
  actionsStacked: { width: "100%", paddingStart: 52, columnGap: 24 },
});
