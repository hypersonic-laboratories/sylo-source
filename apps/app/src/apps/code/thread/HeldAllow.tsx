/**
 * The one prompt on a message Claude holds: "Claude on <computer> is holding this. Allow messages from Sylo?" and one button. Allow asks the device's passkey check, writes
 * the setting on the computer, and the held message then goes by itself (no resend to press); once allowed the prompt never comes back. Above the composer, in the thread's
 * own column, so it reads as the answer to the message just sent.
 */
import { t } from "@lingui/core/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, Text } from "@/ui";

export function heldWords(hostName: string): string {
  return t`Claude on ${hostName} is holding this. Allow messages from Sylo?`;
}

/** A browser login cannot allow: only a phone or computer of the account can, so it says where, and offers no button. */
export function heldElsewhereWords(hostName: string): string {
  return t`Claude on ${hostName} is holding this. Allow messages from Sylo on your phone or computer, and it goes.`;
}

export function HeldAllow({ hostName, onAllow, companion }: { hostName: string; onAllow: () => Promise<boolean>; companion?: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [busy, setBusy] = useState(false);
  const [declined, setDeclined] = useState(false);
  if (companion === true) {
    return (
      <View style={[styles.card, { backgroundColor: colors.bg.sunken }]} accessibilityRole="alert">
        <Text variant="footnote" color="secondary" style={styles.words}>
          {heldElsewhereWords(hostName)}
        </Text>
      </View>
    );
  }
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.sunken }]} accessibilityRole="alert">
      <Text variant="footnote" color="secondary" style={styles.words}>
        {declined ? t`Not allowed yet. Your passkey confirms it.` : heldWords(hostName)}
      </Text>
      <Button
        label={t`Allow`}
        variant="soft"
        size="compact"
        block={false}
        loading={busy}
        onPress={() => {
          setBusy(true);
          setDeclined(false);
          void onAllow()
            .then((ok) => setDeclined(!ok))
            .finally(() => setBusy(false));
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: 14, borderRadius: radius.row, marginBottom: 8 },
  words: { flex: 1 },
});
