/**
 * While the account's deletion waits, every screen of every device of the account says so: a pill at the top, under the status bar,
 * naming the day and time, which opens Data controls, where Keep my account asks for Face ID or the passcode. Only a deletion this
 * device checked is shown (src/core/deletion), and nothing at all otherwise.
 *
 *   ┌ ⚠ Your account will be deleted on Tuesday, October 20 at 9:41 PM · Keep my account ┐
 */
import { type Href, router, useGlobalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useDeletion } from "@/core/deletion/use-deletion";
import { DELETION_WORDS, pendingWords } from "@/core/deletion/words";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { PressableScale, Text } from "@/ui";

import { devDeletionCore } from "./deletion-dev";

/** Keeps the pill clear of the window's edges on a wide window, where it would otherwise run the whole width. */
const MAX_WIDTH = 560;

export function DeletionNotice() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  // dev: ?deletion=none|pending|started|refused on any address stands up a deletion with no backend (deletion-dev.ts)
  const { deletion: dev } = useGlobalSearchParams<{ deletion?: string }>();
  useState(() => {
    const core = __DEV__ && dev !== undefined ? devDeletionCore(dev) : undefined;
    if (core !== undefined) useSession.setState({ deletion: core });
  });
  const { snapshot } = useDeletion(useSession((s) => s.deletion));
  if (snapshot.status !== "pending") return null;
  const words = pendingWords(snapshot.due);
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { top: insets.top + 8 }]}>
      <PressableScale
        onPress={() => router.navigate("/settings/data" as Href)}
        accessibilityRole="button"
        accessibilityLabel={words.title}
        accessibilityHint={DELETION_WORDS.noticeHint}
        containerStyle={styles.hit}
        style={[styles.pill, { backgroundColor: colors.bg.surface, borderColor: colors.separator }]}
      >
        <Text variant="footnote" color="warning" style={styles.title} numberOfLines={2}>
          {words.title}
        </Text>
        <Text variant="footnote" color="accent">
          {DELETION_WORDS.cancel}
        </Text>
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  hit: { width: "100%", maxWidth: MAX_WIDTH },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: radius.card,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  title: { flex: 1 },
});
