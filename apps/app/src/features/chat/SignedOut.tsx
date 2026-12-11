/**
 * Chat while this device is signed out at your Sylo's end. With no messages to show, the whole page says so (the way back in under it, in
 * place of the bones that would never fill); with messages, a quiet strip over the composer does. Signing in again is the app's own sign-out
 * and the start (`onSignIn`), the same way back as Log out, since this device's session is already gone at the other end.
 */
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { SyloPresence } from "@/presence";
import { RestingIdleProvider } from "@/presence/media/surface";
import { Button, Text } from "@/ui";

import { SIGN_IN_AGAIN, SIGNED_OUT_LEDE, SIGNED_OUT_STRIP, SIGNED_OUT_TITLE } from "./signed-out";

export function SignedOutPage({ onSignIn }: { onSignIn: () => void }) {
  return (
    <View style={styles.page}>
      {/* breathes and then rests, as the header's face does (presence/media/surface.ts) */}
      <RestingIdleProvider value>
        <SyloPresence size={96} ring="none" glow={false} />
      </RestingIdleProvider>
      <Text variant="title.2" align="center" accessibilityRole="header" style={styles.title}>
        {SIGNED_OUT_TITLE()}
      </Text>
      <Text variant="callout" color="secondary" align="center" style={styles.lede}>
        {SIGNED_OUT_LEDE()}
      </Text>
      <Button variant="secondary" block={false} label={SIGN_IN_AGAIN()} onPress={onSignIn} />
    </View>
  );
}

export function SignedOutStrip({ onSignIn }: { onSignIn: () => void }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.strip, { backgroundColor: colors.bg.sunken }]} accessibilityRole="alert">
      <Text variant="footnote" color="secondary" style={styles.stripWords}>
        {SIGNED_OUT_STRIP()}
      </Text>
      <Button variant="secondary" size="card" block={false} label={SIGN_IN_AGAIN()} onPress={onSignIn} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32, gap: 8 },
  title: { marginTop: 8 },
  lede: { maxWidth: 320, marginBottom: 16 },
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingVertical: 8,
    paddingLeft: 16,
    paddingRight: 8,
    borderRadius: 20,
    borderCurve: "continuous",
  },
  stripWords: { flex: 1 },
});
