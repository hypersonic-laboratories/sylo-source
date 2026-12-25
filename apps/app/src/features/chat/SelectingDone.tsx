/**
 * The ways out of Select: the composer's capsule turns into one bar while words are selected, Reply (to the words selected, or to the message when none
 * are; only in a thread that takes such a reply, ./store.ts `selectReply`) and Done. The capsule is already there, below every message, so the bar covers no reaction or word and moves nothing, and it is an ordinary child
 * of it, so a screen reader and a tap find it where it is drawn. Back, Escape, and on Android the selection's own toolbar going away (a tap elsewhere,
 * Copy) end Select too (./store.ts `setSelecting`). On Android the bar has Done alone, since a touch outside the words ends the selection
 * before a Reply here could read it; a build without the native module (sylo-select) has the system's touch and hold only, and says so.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { SyloSelect } from "../../../modules/sylo-select";
import { selectedWords } from "./selected-words";
import { useThread, useThreadStore } from "./thread-scope";

export function SelectingDone() {
  useLanguageUpdates();
  const store = useThreadStore();
  const reply = useThread((s) => s.selectReply);
  // read as the press begins, since a browser drops its selection before the press ends; a screen reader's press has no beginning, and reads it then
  const selected = useRef<string | null>(null);
  return (
    <View style={styles.over}>
      {reply && Platform.OS !== "android" ? (
        <PressableScale
          onPressIn={() => {
            selected.current = selectedWords();
          }}
          onPress={() => {
            const words = selected.current ?? selectedWords();
            selected.current = null;
            store.getState().setSelecting(null);
            reply(words);
          }}
          haptic="select"
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={t`Reply`}
          containerStyle={styles.half}
          style={styles.bar}
        >
          <Text variant="subheadline.strong" color="accent">
            <Trans>Reply</Trans>
          </Text>
        </PressableScale>
      ) : null}
      <PressableScale
        onPress={() => store.getState().setSelecting(null)}
        haptic="select"
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={t`Done selecting`}
        containerStyle={styles.half}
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
    </View>
  );
}

const styles = StyleSheet.create({
  // the whole capsule, in its own place in it: the capsule's own box, so what is drawn is what is reached
  over: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0, flexDirection: "row" },
  half: { flex: 1 },
  bar: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 12 },
});
