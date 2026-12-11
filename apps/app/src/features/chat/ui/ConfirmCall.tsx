/**
 * Before a block dials a number: the number itself, then Call or Cancel (rules 269 and 1099). A phone number in a block is what a model read, so a tap never dials on its own: the
 * person sees the number, and the device builds `tel:` itself (./map/model `telOf`), after they say Call. Built as `ConfirmLink` is, the app's one short sheet.
 */
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { duration, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, DetailSheet, Text } from "@/ui";

export function ConfirmCall({ name, phone, onCall, onClose }: { name: string; phone: string; onCall: () => void; onClose: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [leaving, setLeaving] = useState(false);
  const leave = (then?: () => void) => {
    if (leaving) return;
    setLeaving(true);
    setTimeout(() => {
      onClose();
      then?.();
    }, duration.quick);
  };
  return (
    <DetailSheet label={t`Call this number?`} leaving={leaving} onDismiss={() => leave()} maxWidth={440}>
      <View style={styles.body}>
        <Text variant="title.3" accessibilityRole="header">
          <Trans>Call {name}?</Trans>
        </Text>
        <View style={[styles.number, { backgroundColor: colors.bg.sheetWell }]}>
          <Text variant="mono.small" color="primary" selectable accessibilityLabel={phone}>
            {phone}
          </Text>
        </View>
        <View style={styles.actions}>
          <Button label={t`Call`} onPress={() => leave(onCall)} accessibilityHint={t`Dials ${phone}`} />
          <DeclineButton label={t`Cancel`} onPress={() => leave()} />
        </View>
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 16 },
  number: { borderRadius: 14, borderCurve: "continuous", paddingHorizontal: 14, paddingVertical: 12 },
  actions: { gap: 8, marginTop: 4 },
});
