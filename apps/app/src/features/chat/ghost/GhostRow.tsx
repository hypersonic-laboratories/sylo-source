/**
 * A temporary chat's row in the chat's own list: the chat's bubble face, words and fill (../BubbleParts), unchanged in colour, with one subtle dashed outline over it
 * as the only mark. The outline holds only where all four corners are alike, so a ghost's bubbles have no tail corner. The first row is a quiet line saying what a
 * temporary chat keeps.
 */
import { StyleSheet, View } from "react-native";
import { useGhost } from "@/core/chat/ghost-store";
import { radius, useTheme, withAlpha } from "@/design";
import { PressableScale, Text } from "@/ui";
import { BubbleFace, BubbleWords } from "../BubbleParts";
import { BUBBLE_CAP, type BubbleSide } from "../bubble-style";
import type { ChatItem } from "../store";
import { GHOST_WORDS } from "./ghost-words";
import { GHOST_LINE_ID } from "./items";

function GhostBubble({ side, text }: { side: BubbleSide; text: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.hold, { maxWidth: BUBBLE_CAP[side] }, side === "me" ? styles.me : styles.them]} testID={`ghost-bubble-${side}`}>
      <BubbleFace side={side} tail={false}>
        <BubbleWords side={side}>{text}</BubbleWords>
      </BubbleFace>
      {/* yours is blue, where an outline on the edge vanishes against the page: it sits 3 pt inside in the bubble's own ink, so it reads in light and dark */}
      <View
        pointerEvents="none"
        style={[
          styles.dash,
          side === "me" ? styles.dashIn : null,
          { borderColor: withAlpha(side === "me" ? colors.bubble.meText : colors.text.secondary, side === "me" ? 0.75 : 0.6) },
        ]}
      />
    </View>
  );
}

/** Under a message of the person's that got no answer: what happened, and Send again (the transcript this app holds goes with it). */
function GhostStuck({ id }: { id: string }) {
  const say = useGhost((state) => state.messages.find((message) => message.id === id)?.say);
  const last = useGhost((state) => state.messages.findLast((message) => message.from === "person")?.id === id);
  if (!last || (say !== "gone" && say !== "failed")) return null;
  return (
    <View style={styles.stuck}>
      <Text variant="footnote" color="secondary">
        {say === "gone" ? GHOST_WORDS.gone() : GHOST_WORDS.failed()}
      </Text>
      <PressableScale onPress={useGhost.getState().again} accessibilityLabel={GHOST_WORDS.again()} testID="ghost-again">
        <Text variant="footnote" color="accent">
          {GHOST_WORDS.again()}
        </Text>
      </PressableScale>
    </View>
  );
}

export function GhostRow({ item }: { item: ChatItem }) {
  if (item.id === GHOST_LINE_ID) {
    return (
      <Text variant="footnote" color="secondary" style={styles.line} testID="ghost-line">
        {GHOST_WORDS.line()}
      </Text>
    );
  }
  if (item.kind === "assistant") return <GhostBubble side="them" text={item.text} />;
  return (
    <View style={styles.mineRow}>
      <GhostBubble side="me" text={item.text} />
      <GhostStuck id={item.id} />
    </View>
  );
}

const styles = StyleSheet.create({
  hold: { position: "relative" },
  mineRow: { alignSelf: "stretch" },
  stuck: { alignSelf: "flex-end", flexDirection: "row", gap: 8, paddingTop: 4 },
  me: { alignSelf: "flex-end" },
  them: { alignSelf: "flex-start" },
  dash: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    borderWidth: 1,
    borderStyle: "dashed",
    borderRadius: radius.bubble,
    borderCurve: "continuous",
  },
  dashIn: { top: 3, bottom: 3, left: 3, right: 3, borderRadius: radius.bubble - 3 },
  line: { textAlign: "center", paddingHorizontal: 24 },
});
