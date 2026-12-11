/**
 * The web build's "New version · Reload" pill: a newer deploy is out and the page is too busy to reload by itself (words in a field, a message
 * on its way, a sheet open). A small glass capsule at the top of the page; one tap reloads. It goes when the page reloads by itself or the
 * reason to wait is gone and the page is calm (the rules are in ./web-reload.ts, the page's side in ./use-web-reload.web.ts).
 */
import { t } from "@lingui/core/macro";
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLanguageUpdates } from "@/i18n/updates";
import { useTheme } from "../../design/theme";
import { radius } from "../../design/tokens";
import { Glass } from "../../ui/Glass";
import { Text } from "../../ui/Text";
import { useUpdateWaiting } from "./web-reload-state";

/** On a phone-width page the header's avatar and title take the top edge: the pill rests just under the header (56 tall) instead of over them. */
const NARROW_PX = 600;
const BELOW_HEADER = 64;

export function UpdatePill() {
  useLanguageUpdates();
  const waiting = useUpdateWaiting();
  const { elevation } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  if (Platform.OS !== "web" || !waiting) return null;
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { top: insets.top + (width < NARROW_PX ? BELOW_HEADER : 8) }]}>
      <View style={{ boxShadow: elevation.lift, borderRadius: radius.full }}>
        <Glass style={styles.glass} interactive>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t`New version available. Reload`}
            onPress={() => location.reload()}
            style={styles.press}
            testID="update-pill"
          >
            <Text variant="caption.strong" color="secondary">{t`New version`}</Text>
            <Text variant="caption.strong" color="secondary">
              {"·"}
            </Text>
            <Text variant="caption.strong" color="accent">{t`Reload`}</Text>
          </Pressable>
        </Glass>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, alignItems: "center", zIndex: 1000 },
  glass: { borderRadius: radius.full, borderCurve: "continuous", overflow: "hidden" },
  press: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, paddingHorizontal: 18 },
});
