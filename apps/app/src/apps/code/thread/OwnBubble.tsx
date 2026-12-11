/**
 * The person's own row in a coding session, drawn light: the chat's bubble face and words, the pictures and files over it, the words it answers as a quiet line
 * over it, and the foot of a message that did not go (Not sent, Send again) or is not known to have (checking, look). The chat's `PersonBubble` reads a store, a
 * clock, the layout of its neighbours and a swipe for each row; a session's rows are many, so this one reads what it is handed and asks nothing until the row has
 * a foot. Words your Sylo sent into the session (`bySylo`) keep the chat's own row (./Row.tsx).
 */

import { memo, useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { haptic, useTheme } from "@/design";
import { AttachmentsBlock } from "@/features/chat/attachments/AttachmentsBlock";
import { BubbleFace } from "@/features/chat/BubbleParts";
import { bubbleCap, bubbleInk } from "@/features/chat/bubble-style";
import { wordFor } from "@/features/chat/message-words";
import { ReceiptLine } from "@/features/chat/ReceiptLine";
import { splitReply } from "@/features/chat/reply";
import { SelectableWords } from "@/features/chat/SelectableWords";
import { StatusText } from "@/features/chat/StatusText";
import { dropFor, pressFor, SENDING_SHOWN_MS, STILL_SENDING_MS, sendFoot } from "@/features/chat/send-foot";
import type { UserItem } from "@/features/chat/store";
import { useThread as useThreadRead, useThreadScope } from "@/features/chat/thread-scope";
import { YourWords } from "@/features/chat/YourWords";
import { Text } from "@/ui";
import { HoldBubble } from "./Hold";
import { MORE_GUTTER } from "./moreGutter";

const FOOT_SLOP = { top: 14, bottom: 14, left: 8, right: 8 };
const NO_PRESS = { resend: () => undefined, reach: () => undefined };
const NO_DROP = { discard: () => undefined };

/** What stands under a message that is on its way, not taken, or not known to have been: one line, with a press where there is one. */
function Foot({ item }: { item: UserItem }) {
  const scope = useThreadScope();
  // whether the computer (or the link to your Sylo) is reached: words that wait for it say so at once
  const link = useThreadRead((s) => s.link);
  const sending = item.delivery === "sending";
  const [sendingFor, setSendingFor] = useState(0);
  // Words in doubt here are checked by the thread itself (data/useThread.ts) until the computer answers or the transcript holds them, and say "Not sent" only on a
  // verdict (a refusal, or the computer saying it has nothing): a clock would blame words that were delivered but slow to be confirmed.
  // "Sending…" shows only for a message that has been on its way a moment, and "Still sending." after longer; counted from when it mounted
  useEffect(() => {
    if (!sending) return;
    const slow = setTimeout(() => setSendingFor(SENDING_SHOWN_MS), SENDING_SHOWN_MS);
    const stuck = setTimeout(() => setSendingFor(STILL_SENDING_MS), STILL_SENDING_MS);
    return () => {
      clearTimeout(slow);
      clearTimeout(stuck);
    };
  }, [sending]);
  const foot = sendFoot({
    delivery: item.delivery,
    doubt: item.doubt,
    passive: true,
    signedOut: false,
    sendingFor,
    link,
  });
  // nothing to press or say about the send: the newest message's receipt stands there, if it has one
  if (foot === null || foot.kind === "signed_out" || foot.kind === "home")
    return item.receipt === undefined ? null : <ReceiptLine word={wordFor(item.receipt)} />;
  const press = "action" in foot ? foot.action : undefined;
  return (
    <View style={styles.foot}>
      <StatusText words={foot.words} variant="footnote" color={foot.kind === "again" ? "danger" : "secondary"} testID={`send-${foot.kind}`} />
      {press !== undefined ? (
        <>
          <Text variant="footnote" color="secondary" accessible={false} aria-hidden>
            ·
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={press}
            hitSlop={FOOT_SLOP}
            style={styles.action}
            onPress={() => {
              haptic("commit");
              pressFor(scope, NO_PRESS, "retry", item.id);
            }}
            testID="send-again"
          >
            <Text variant="footnote" color="link" style={styles.again}>
              {press}
            </Text>
          </Pressable>
        </>
      ) : null}
      {foot.kind === "again" ? (
        <>
          <Text variant="footnote" color="secondary" accessible={false} aria-hidden>
            ·
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={foot.drop}
            hitSlop={FOOT_SLOP}
            style={styles.action}
            onPress={() => {
              haptic("commit");
              dropFor(scope, NO_DROP, item.id);
            }}
            testID="send-delete"
          >
            <Text variant="footnote" color="link" style={styles.again}>
              {foot.drop}
            </Text>
          </Pressable>
        </>
      ) : null}
    </View>
  );
}

export const OwnBubble = memo(function OwnBubble({ item, tail }: { item: UserItem; tail: boolean }) {
  const { colors } = useTheme();
  const { quote, body } = splitReply(item.text);
  const attached = item.attachments?.length ? item.attachments : undefined;
  const wordless = body.trim() === "";
  return (
    <View style={styles.row}>
      {quote === null ? null : (
        <Text variant="footnote" color="secondary" numberOfLines={2} style={styles.quote}>
          {quote}
        </Text>
      )}
      <View style={[styles.stack, bubbleCap.me]}>
        {attached ? <AttachmentsBlock refs={attached} thumbs /> : null}
        {wordless && attached ? null : (
          <HoldBubble
            id={item.id}
            who="you"
            text={body}
            render={({ selecting, at }) => (
              <BubbleFace side="me" tail={tail}>
                <View style={own.clear}>{selecting ? <SelectableWords text={body} at={at} color={bubbleInk(colors)} /> : <YourWords text={body} />}</View>
              </BubbleFace>
            )}
          />
        )}
      </View>
      {item.delivery !== undefined || item.doubt !== undefined ? (
        <Foot item={item} />
      ) : item.receipt !== undefined ? (
        <ReceiptLine word={wordFor(item.receipt)} />
      ) : null}
    </View>
  );
});

// the web's "⋯" lies over the bubble's end corner: the words stop short of it (./moreGutter)
const own = StyleSheet.create({ clear: { paddingEnd: Platform.OS === "web" ? MORE_GUTTER : 0 } });

const styles = StyleSheet.create({
  row: { alignItems: "flex-end" },
  stack: { alignItems: "flex-end", gap: 4 },
  quote: { maxWidth: "80%", marginBottom: 4, marginEnd: 6 },
  foot: { flexDirection: "row", alignItems: "center", gap: 2, marginRight: 6 },
  action: { minWidth: 44, justifyContent: "center", alignItems: "center", paddingHorizontal: 8 },
  again: { textDecorationLine: "underline" },
});
