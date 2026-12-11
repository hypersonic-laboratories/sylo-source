/**
 * Phone calls while they are tested: the one sheet every greyed way in opens (./live), so a tap is never dead. It says calls are coming and that
 * nothing is needed now, with OK. Built as the onboarding's Coming soon sheet is (features/onboarding/where/SoonSheet).
 *
 *   ───
 *   (phone)
 *   Phone calls are coming soon
 *   one line
 *   [ OK ]
 */
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { duration, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, DetailSheet, Text } from "@/ui";
import { useEscape } from "@/ui/escape";

import { CALLS_SOON } from "../settings/soon";

export function CallsSoonSheet({ onClose }: { onClose: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const [leaving, setLeaving] = useState(false);
  const leave = () => {
    if (leaving) return;
    setLeaving(true);
    setTimeout(onClose, duration.quick);
  };
  // Escape on the web: this sheet's alone
  useEscape(true, leave);
  return (
    <DetailSheet label={CALLS_SOON.title} leaving={leaving} onDismiss={leave} avoidKeyboard={false} maxWidth={440}>
      <View style={styles.top}>
        <View style={[styles.disc, { backgroundColor: colors.accent.subtle }]}>
          <SymbolView name={{ ios: "phone", android: "call", web: "call" }} size={26} weight="regular" tintColor={colors.accent.text} />
        </View>
        <Text variant="title.3" align="center" accessibilityRole="header">
          {CALLS_SOON.title}
        </Text>
        <Text variant="subheadline" color="secondary" align="center">
          {CALLS_SOON.line(name)}
        </Text>
      </View>
      <Button label={CALLS_SOON.ok} onPress={leave} />
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "center", gap: 8, paddingTop: 4, marginBottom: 20 },
  disc: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", marginBottom: 8 },
});
