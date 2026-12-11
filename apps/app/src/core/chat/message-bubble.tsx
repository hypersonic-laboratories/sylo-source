import { t } from "@lingui/core/macro";
import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "../../i18n/updates.ts";
import { useTheme } from "../theme/theme.tsx";
import { CAPS, RADIUS, SPACE } from "../theme/tokens.ts";
import { Text } from "../ui/text.tsx";
import { MarkdownText } from "./markdown-text.tsx";
import type { ThreadItem } from "./thread.ts";

type MessageItem = Exclude<ThreadItem, { readonly kind: "gap" }>;

export interface MessageBubbleProps {
  readonly item: MessageItem;
  /** The title of the run a steer went to, when the thread still knows it. */
  readonly runTitle: string | undefined;
  readonly onSendAgain: (text: string) => void;
}

/** One message: the person's on the right, your Sylo's on the left; a message still on its way is faded, one refused says so. */
export const MessageBubble = memo(function Bubble({ item, runTitle, onSendAgain }: MessageBubbleProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const isPerson = item.kind === "person";
  const isFaded = isPerson && item.status === "sending";
  return (
    <View style={[styles.row, isPerson ? styles.right : styles.left]}>
      {isPerson && runTitle !== undefined ? (
        <Text variant="caption" color="muted" style={styles.context}>
          {t`To: ${runTitle}`}
        </Text>
      ) : null}
      <View
        style={[
          styles.bubble,
          isPerson ? styles.personBubble : styles.syloBubble,
          { backgroundColor: isPerson ? colors.personBubble : colors.syloBubble, opacity: isFaded ? 0.6 : 1 },
        ]}
      >
        {isPerson ? (
          <Text variant="message" color="onPersonBubble" selectable>
            {item.text}
          </Text>
        ) : (
          <MarkdownText text={item.text} />
        )}
      </View>
      {isPerson && item.status === "not_sent" ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t`Not sent. Send again`} onPress={() => onSendAgain(item.text)} style={styles.context}>
          <Text variant="caption" color="danger">
            {t`Not sent. Tap to send again.`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  row: { marginVertical: 3, maxWidth: CAPS.bubble, width: "100%" },
  right: { alignSelf: "flex-end", alignItems: "flex-end" },
  left: { alignSelf: "flex-start", alignItems: "flex-start" },
  bubble: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: RADIUS.bubble, maxWidth: "88%" },
  personBubble: { borderBottomRightRadius: 6 },
  syloBubble: { borderBottomLeftRadius: 6 },
  context: { marginHorizontal: SPACE.sm, marginVertical: 2 },
});
