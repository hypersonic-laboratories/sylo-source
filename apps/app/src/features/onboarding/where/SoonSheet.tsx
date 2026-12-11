/**
 * On your computer, while it is Coming soon: the sheet the computer's card opens, so the most private choice is never a dead tap. It says the
 * computer is coming, takes the person on in the cloud, and keeps "Tell me when it is ready" the moment it is tapped (it then says "We will
 * tell you", and does again after a killed app). Nothing here promises that a Sylo started in the cloud moves to a computer later.
 *
 *   ───
 *   (laptop)
 *   On your computer is coming soon
 *   one line
 *   [ Start in the cloud ]
 *   Tell me when it is ready   →   ✓ We will tell you
 */

import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { tellWhenReady, useOnboarding } from "@/state/onboarding";
import { Button, DetailSheet, Text } from "@/ui";
import { useEscape } from "@/ui/escape";

import { Glyph } from "./parts";
import { SOON } from "./words";

export function SoonSheet({ onClose, onCloud }: { onClose: () => void; onCloud: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const told = useOnboarding((s) => s.whereTold === true);
  // Escape on the web: this sheet's alone
  useEscape(true, onClose);
  return (
    <DetailSheet label={SOON.title} onDismiss={onClose} avoidKeyboard={false} maxWidth={440}>
      <View style={styles.top}>
        <View style={[styles.disc, { backgroundColor: colors.accent.subtle }]}>
          <Glyph name="laptop" size={26} color={colors.accent.text} />
        </View>
        <Text variant="title.3" align="center" accessibilityRole="header">
          {SOON.title}
        </Text>
        <Text variant="subheadline" color="secondary" align="center">
          {SOON.line}
        </Text>
      </View>
      <View style={styles.acts}>
        <Button label={SOON.cloud} onPress={onCloud} />
        {told ? (
          <View style={styles.told} accessible accessibilityLiveRegion="polite" accessibilityLabel={SOON.told}>
            <Glyph name="check" size={14} color={colors.status.successText} />
            <Text variant="subheadline.strong" style={{ color: colors.status.successText }}>
              {SOON.told}
            </Text>
          </View>
        ) : (
          <Button variant="ghost" label={SOON.tell} onPress={tellWhenReady} />
        )}
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "center", gap: 8, paddingTop: 4 },
  disc: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  acts: { gap: 4 },
  // as tall as the ghost button it takes the place of, so nothing under it moves
  told: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, minHeight: 50 },
});
