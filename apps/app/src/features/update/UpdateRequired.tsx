/**
 * Update required (multiplayer phase 0, design 2.10): this build's crypto core refused the account's own chain with `unknown_critical_extension`
 * (core/device/update-required.ts), because another device wrote a head this core predates. The screen says so, offers the one way on (the store
 * on a phone, the download page in the desktop app, a reload on the web: ./update-required-action.ts) and does nothing else. It covers the whole
 * app, which stays mounted under it and is hidden from screen readers: nothing is reset, removed or signed for it, and the device's keys stay as
 * they were. The same in lab and default.
 *
 * `UpdateRequiredView` is a plain view of what it is told, so a render can draw it at any width and text size (update-required.render.test.ts).
 */
import { t } from "@lingui/core/macro";
import { type ReactNode, useSyncExternalStore } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLanguageUpdates } from "@/i18n/updates";
import { isUpdateRequired, onUpdateRequired } from "../../core/device/update-required.ts";
import { openSystem } from "../../core/links/open-url.ts";
import { useTheme } from "../../design/theme";
import { DESKTOP } from "../../nav/desktop";
import { useSession } from "../../session/session";
import { Button } from "../../ui/Button";
import { Text } from "../../ui/Text";
import { type UpdateRequiredAction, updateRequiredAction, updateRequiredActionWords } from "./update-required-action.ts";

/** Whether this run of the app met its own chain refused for a critical extension its core predates. */
export function useUpdateRequired(): boolean {
  // the same on a static render, which runs before any chain is read and so meets nothing
  return useSyncExternalStore(onUpdateRequired, isUpdateRequired, isUpdateRequired);
}

export type UpdateRequiredViewProps = {
  /** The one way on, or undefined where there is none to offer (the words still say what to do). */
  action: UpdateRequiredAction | undefined;
  onAction: (action: UpdateRequiredAction) => void;
};

export function UpdateRequiredView({ action, onAction }: UpdateRequiredViewProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const words = action === undefined ? undefined : updateRequiredActionWords(action);
  return (
    // a scroll, so the largest text sizes push the button down rather than off the screen
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg.canvas }} contentContainerStyle={styles.scroll}>
      <View style={styles.column} testID="update-required">
        <Text variant="title.1" accessibilityRole="header" wholeWords testID="update-required-title">
          {t`Update Sylo to keep using this account`}
        </Text>
        <Text variant="body" color="secondary" testID="update-required-body">
          {t`Your account changed in a way this version of Sylo can't follow. Nothing on this device was changed or removed.`}
        </Text>
        {action === undefined || words === undefined ? null : (
          <View style={styles.action}>
            <Button label={words.label} accessibilityHint={words.hint} onPress={() => onAction(action)} testID="update-required-action" />
          </View>
        )}
      </View>
    </ScrollView>
  );
}

/** Opens the store or the download page, or reloads the web build onto the newest deploy. */
function act(action: UpdateRequiredAction): void {
  if (action.kind === "reload") {
    globalThis.location?.reload();
    return;
  }
  void openSystem(action.url);
}

/**
 * The app under the update-required screen: drawn as it is until the core refuses its chain that way, then hidden from screen readers and
 * covered whole. The app's tree stays the same either way, so nothing under it mounts again.
 */
export function UpdateRequiredGate({ children }: { readonly children: ReactNode }) {
  const required = useUpdateRequired();
  const downloadPage = useSession((s) => s.endpoints?.downloadPage);
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  return (
    <>
      <View style={styles.fill} aria-hidden={required} importantForAccessibility={required ? "no-hide-descendants" : "auto"}>
        {children}
      </View>
      {required ? (
        <View
          style={[StyleSheet.absoluteFill, styles.cover, { paddingTop: insets.top, paddingBottom: insets.bottom, backgroundColor: colors.bg.canvas }]}
          accessibilityViewIsModal
          aria-modal
        >
          <UpdateRequiredView action={updateRequiredAction(Platform.OS, DESKTOP, downloadPage)} onAction={act} />
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  cover: { zIndex: 10_000 },
  scroll: { flexGrow: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 28, paddingVertical: 40 },
  // a reading column on a wide window, the whole width on a phone
  column: { width: "100%", maxWidth: 480, gap: 14 },
  action: { marginTop: 12 },
});
