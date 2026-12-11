/**
 * The question before an app is removed: a centred glass card over a scrim, the app's name, what happens, Cancel and Uninstall. Manage apps opens it from the
 * app's menu (features/apps/AppMenu.tsx); the removal itself is the caller's (`onConfirm`). Escape, the scrim and Cancel close it.
 *
 *   <UninstallSheet app={{ id: "a-usage", label: "Usage" }} onConfirm={…} onCancel={…} />
 */

import { t } from "@lingui/core/macro";
import { Modal, Platform, StyleSheet, View } from "react-native";
import { FloatScope, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Backdrop, Button, Glass, Text } from "@/ui";

const WEB = Platform.OS === "web";

/** `verb` and `note` are for what is not an app (a skill or a soul): its own word for taking it out and what happens. */
export type UninstallApp = { id: string; label: string; verb?: string; note?: string };

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function UninstallSheet(props: Parameters<typeof UninstallSheetLayer>[0]) {
  return (
    <FloatScope>
      <UninstallSheetLayer {...props} />
    </FloatScope>
  );
}

function UninstallSheetLayer({ app, busy, onConfirm, onCancel }: { app: UninstallApp | null; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  if (app === null) return null;
  const verb = app.verb ?? t`Uninstall`;
  const name = app.label;
  const label = t`${verb} ${name}`;
  const question = t`${verb} ${name}?`;
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onCancel} statusBarTranslucent {...(WEB ? ({ "aria-label": label } as object) : null)}>
      <Backdrop color={colors.bg.scrim} onPress={onCancel} />
      <View style={styles.center} pointerEvents="box-none">
        <View accessibilityViewIsModal accessibilityLabel={label} testID="uninstall-sheet" style={[styles.card, { boxShadow: elevation.lift } as object]}>
          <Glass style={styles.glass}>
            <Text variant="headline" accessibilityRole="header" style={{ color: colors.text.primary }}>
              {question}
            </Text>
            <Text variant="subheadline" style={{ color: colors.text.secondary }}>
              {app.note ?? t`It leaves your tab bar and sidebar. You can add it again later.`}
            </Text>
            <View style={styles.actions}>
              <Button label={t`Cancel`} variant="secondary" size="card" block={false} onPress={onCancel} testID="uninstall-cancel" />
              <Button label={label} variant="danger" size="card" block={false} loading={busy} onPress={onConfirm} testID="uninstall-confirm" />
            </View>
          </Glass>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  center: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", padding: 24 },
  card: { width: "100%", maxWidth: 360, borderRadius: radius.panel },
  glass: { borderRadius: radius.panel, padding: 20, gap: 10 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 8, flexWrap: "wrap" },
});
