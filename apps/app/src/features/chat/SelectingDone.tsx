/**
 * The way out of Select: the composer's capsule turns into one Done bar while words are selected. The capsule is already there, below every
 * message, so Done covers no reaction or word and moves nothing, and it is an ordinary child of it, so a screen reader and a tap find it
 * where it is drawn. Back, Escape, and on Android the selection's own toolbar going away (a tap elsewhere, Copy) end Select too
 * (./store.ts `setSelecting`). On Android a build without the native module (sylo-select) has the system's touch and hold only, and says so.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Platform, StyleSheet } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { SyloSelect } from "../../../modules/sylo-select";
import { useThreadStore } from "./thread-scope";

export function SelectingDone() {
  useLanguageUpdates();
  const store = useThreadStore();
  return (
    <PressableScale
      onPress={() => store.getState().setSelecting(null)}
      haptic="select"
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={t`Done selecting`}
      containerStyle={styles.over}
      style={styles.bar}
    >
      {Platform.OS === "android" && !SyloSelect ? (
        <Text variant="footnote" color="secondary">
          <Trans>Touch and hold a word</Trans>
        </Text>
      ) : null}
      <Text variant="subheadline.strong" color="accent">
        <Trans>Done</Trans>
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  // the whole capsule, in its own place in it: the capsule's own box, so what is drawn is what is reached
  over: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0 },
  bar: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 12 },
});
