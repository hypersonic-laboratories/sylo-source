/**
 * The quiet lines over a message of your Sylo's in the chat on screen: the task it comes from ("✈️ Lisbon flights"), when that task was started in
 * another chat or the message asks a question; and who a note came from ("from main"), when another chat or task sent it. Neither line is in the
 * message itself: the first is read from the run book, the second is the note's own first line (@sylo/protocol/cross-note).
 */
import { StyleSheet, View } from "react-native";

import { useCurrentSideChat } from "@/features/sidechats/store";
import { useBook } from "@/features/things/run-link";
import { Text } from "@/ui";
import { captionOf } from "./select";

/** One line naming a task over its message; nothing for a task this device does not know. */
export function TaskCaption({ runId, asking }: { runId: string; asking: boolean }) {
  const thread = useCurrentSideChat()?.id ?? null;
  // why not the book: every message of a task has this line, and each drew again for every step of every task
  const caption = useBook((book) => captionOf({ runId, book, thread, asking }), sameCaption, [runId, thread, asking]);
  if (caption === undefined) return null;
  return (
    <View style={styles.line} testID="task-caption">
      <Text variant="footnote" color="secondary" numberOfLines={1}>
        {caption.emoji}
        {"  "}
        {caption.title}
      </Text>
    </View>
  );
}

type Caption = ReturnType<typeof captionOf>;
function sameCaption(a: Caption, b: Caption): boolean {
  return a?.emoji === b?.emoji && a?.title === b?.title && (a === undefined) === (b === undefined);
}

/** One line over the words of a note from another chat or task: "from main". Never a bubble of the person's. */
export function NoteLine({ from }: { from: string }) {
  return (
    <View style={styles.line} testID="cross-note-from">
      <Text variant="footnote" color="secondary" numberOfLines={1}>
        {from}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { paddingHorizontal: 4, paddingBottom: 4 },
});
