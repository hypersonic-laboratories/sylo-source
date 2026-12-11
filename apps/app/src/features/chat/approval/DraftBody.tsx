/**
 * The control on an email's card that opens the full editor: the card's corner, the same draft on its own screen. The card itself is
 * ActionApprovalCard.
 *
 *   <ExpandButton onPress={openEditor} />
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { StyleSheet } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale } from "@/ui";

/** The card's corner control: the same draft, full screen. 44 pt to hit, a mark small enough not to compete with the title. */
export function ExpandButton({ onPress }: { onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={t`Open the full editor`}
      accessibilityHint={t`Edit the whole email on its own screen`}
      containerStyle={styles.expandHit}
      style={styles.expand}
    >
      <SymbolView
        name={{ ios: "arrow.up.left.and.arrow.down.right", android: "open_in_full", web: "open_in_full" }}
        size={16}
        weight="medium"
        tintColor={colors.text.secondary}
      />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  expandHit: { position: "absolute", top: -8, right: -8 },
  expand: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});
