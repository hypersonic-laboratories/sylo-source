// The small word over the page that says what the page copied reached this device: "Copied", "Tap to copy" (a web page writes the clipboard only when the person
// taps) or "Too long to copy". It sits at the bottom of the page, never over the buttons, and says itself to a screen reader.

import { t } from "@lingui/core/macro";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { announce } from "../../../../design";
import { PressableScale, Text } from "../../../../ui";
import { type CopyNote, clearCopyNote, confirmCopy, useCopyNote } from "./copied";
import { PANEL } from "./TakeoverPanel";
import { writeToClipboard } from "./write";

const words = (): Readonly<Record<CopyNote, string>> => ({ copied: t`Copied`, ready: t`Tap to copy`, long: t`Too long to copy` });

export function CopiedNote() {
  useLanguageUpdates();
  const { note, seq } = useCopyNote();
  useEffect(() => {
    // "Copied" and "Too long to copy" are also a polite live region; "Tap to copy" is a button (labelled otherwise), so it is spoken everywhere
    if (note !== undefined) announce(words()[note], note === "ready" ? undefined : { shownIn: "live-region" });
  }, [note, seq]);
  // the note goes with the screen: nothing it held outlives the takeover
  useEffect(() => clearCopyNote, []);
  if (note === undefined) return null;
  const word = words()[note];
  return (
    <View style={styles.place} pointerEvents="box-none">
      {note === "ready" ? (
        <PressableScale
          onPress={() => void confirmCopy(writeToClipboard)}
          haptic="select"
          accessibilityRole="button"
          accessibilityLabel={t`Copy what the page copied`}
          style={styles.note}
        >
          <Text variant="subheadline" style={styles.word}>
            {word}
          </Text>
        </PressableScale>
      ) : (
        <View style={styles.note} accessible accessibilityRole="text" accessibilityLiveRegion="polite" accessibilityLabel={word} testID="copied-note">
          <Text variant="subheadline" style={styles.word}>
            {word}
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  place: { position: "absolute", left: 0, right: 0, bottom: 12, alignItems: "center" },
  note: {
    minHeight: 36,
    paddingHorizontal: 16,
    borderRadius: 18,
    borderCurve: "continuous",
    backgroundColor: "rgba(32,33,35,0.92)",
    alignItems: "center",
    justifyContent: "center",
  },
  word: { color: PANEL.text },
});
