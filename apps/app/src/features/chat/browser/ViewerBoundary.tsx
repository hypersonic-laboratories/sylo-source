// A render error anywhere in the live view (the page's screen, the takeover, its picture) stops at the view: it is reported, content-free, and the person gets
// a calm screen with a way back, never the white app a crash above the router leaves (the route's own boundary, core/errors/route-boundary.tsx, stands in
// place of the whole layout). The view's parts unmount when it fails, so a take-over is handed back as it is when the view closes.

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router } from "expo-router";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLanguageUpdates } from "@/i18n/Provider";
import { ErrorBoundary } from "../../../core/errors/boundary";
import { Text } from "../../../ui";
import { Pill } from "./takeover/Pill";
import { PANEL } from "./takeover/TakeoverPanel";

/** Leaves the view: back to what is under it, or to the chat when nothing is (a link that opened it cold). */
function leave(): void {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace("/chat");
  }
}

function Stopped({ retry }: { retry: () => void }) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.screen,
        {
          paddingTop: Math.max(insets.top, 16),
          paddingBottom: Math.max(insets.bottom, 16),
          paddingLeft: Math.max(insets.left, 24),
          paddingRight: Math.max(insets.right, 24),
        },
      ]}
    >
      <Text variant="headline" align="center" accessibilityRole="header" style={styles.words}>
        <Trans>The live view stopped</Trans>
      </Text>
      <Text variant="subheadline" align="center" style={styles.dim}>
        <Trans>Your task is still going. Open the view again, or close it.</Trans>
      </Text>
      <View style={styles.pills}>
        <View style={styles.pill}>
          <Pill label={t`Open again`} primary onPress={retry} />
        </View>
        <View style={styles.pill}>
          <Pill label={t`Close`} onPress={leave} />
        </View>
      </View>
    </View>
  );
}

export function ViewerBoundary({ children }: { children: ReactNode }) {
  return <ErrorBoundary fallback={(retry) => <Stopped retry={retry} />}>{children}</ErrorBoundary>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, backgroundColor: PANEL.page },
  words: { color: PANEL.text },
  dim: { color: PANEL.dim, maxWidth: 360 },
  pills: { flexDirection: "row", gap: 12, marginTop: 12 },
  pill: { minWidth: 140 },
});
