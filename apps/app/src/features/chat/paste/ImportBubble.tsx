/**
 * The person's side of the chat for a paste (./SourceBubble draws one that goes to your Sylo as a source). For a connection without sources, facts
 * brought in from another AI app (./paste-desk): "Pasted 48 facts from ChatGPT", counts alone, drawn on
 * every device from the import's batch. On the device that pasted it, for ten minutes it carries "Not facts? Send it as a message": the import
 * comes out and the words are sent as the message they would have been. Anywhere else, or after that, there are no words to send and no line.
 */

import { t } from "@lingui/core/macro";
import { useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";

import { sendStyle } from "../motion";
import type { UserItem } from "../store";
import { pasteDesk } from "./paste-link";
import { LocalBubble, SourceBubble } from "./SourceBubble";

const FRESH = 900;

/** The row for a paste: going to your Sylo as a source, your Sylo's message about one, or (a connection without sources) a bubble of facts. */
export function ImportBubble({ item }: { item: UserItem }) {
  if (item.importing !== undefined) return <LocalBubble item={item} />;
  if (item.importSource !== undefined) return <SourceBubble item={item} source={item.importSource} />;
  return <PastedBubble item={item} />;
}

function PastedBubble({ item }: { item: UserItem }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [fresh] = useState(() => Date.now() - item.at < FRESH);
  // the desk is read for the bubble's phase too: a press changes it before the next mirror draws the row
  useSyncExternalStore(pasteDesk.subscribe, pasteDesk.getState);
  const pasted = item.pasted;
  if (pasted === undefined) return null;
  const line =
    pasted.phase === "undoing" ? t`Taking them out…` : pasted.phase === "failed" ? t`Couldn’t take them out. Try again` : t`Not facts? Send it as a message`;
  return (
    <Animated.View style={[styles.row, fresh ? sendStyle(reduced) : null]}>
      <View
        accessible
        accessibilityLabel={item.text}
        style={[styles.bubble, { backgroundColor: colors.bubble.meBg }]}
        // the transcript is read in order: the count first, then the way back
      >
        <Text variant="body" style={{ color: colors.bubble.meText }}>
          {item.text}
        </Text>
      </View>
      {pasted.canUndo ? (
        <PressableScale
          onPress={() => pasteDesk.undo(item.id)}
          disabled={pasted.phase === "undoing"}
          haptic="select"
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={line}
          hitSlop={8}
          style={styles.undo}
        >
          <Text variant="footnote" color={pasted.phase === "failed" ? "danger" : "secondary"}>
            {line}
          </Text>
        </PressableScale>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: "flex-end" },
  bubble: {
    alignSelf: "flex-end",
    maxWidth: "84%",
    paddingHorizontal: 14,
    paddingVertical: (40 - typeScale.body.lineHeight) / 2,
    borderRadius: radius.bubble,
    borderBottomEndRadius: radius.tag,
    borderCurve: "continuous",
  },
  undo: { marginTop: 4, marginEnd: 6 },
});
