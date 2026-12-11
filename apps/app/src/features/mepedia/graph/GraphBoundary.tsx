/**
 * A fault in the graph stops at the graph. Whatever the components under it throw as they render or in their effects (a state loop, a bad node, a native module
 * that is not there), the screen around it stays: the box it was in says so, calmly, and offers another go. Never the app's own "Something went wrong" over
 * everything. (An error in a frame loop or a pointer listener is not a render: it does not reach a boundary.)
 *
 *   <GraphBoundary width={w} height={h}><GrowGraph … /></GraphBoundary>
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { ErrorBoundary } from "@/core/errors/boundary";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";

function Stopped({ width, height, retry }: { width: number; height: number; retry: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={[styles.box, { width, height, backgroundColor: colors.bg.sunken }]} accessibilityLiveRegion="polite">
      <Text variant="subheadline" color="secondary" align="center">
        <Trans>The graph stopped. Everything else is as you left it.</Trans>
      </Text>
      <Button label={t`Try again`} variant="secondary" size="card" block={false} onPress={retry} />
    </View>
  );
}

export function GraphBoundary({ width, height, children }: { width: number; height: number; children: ReactNode }) {
  return <ErrorBoundary fallback={(retry) => <Stopped width={width} height={height} retry={retry} />}>{children}</ErrorBoundary>;
}

const styles = StyleSheet.create({
  box: { alignItems: "center", justifyContent: "center", gap: 12, paddingHorizontal: 24 },
});
