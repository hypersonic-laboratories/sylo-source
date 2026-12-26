/**
 * One row of a chat with a person, with the chat's own bubble (features/chat/bubble-style), its hold menu and its swipe:
 *
 *   Today 9:20 AM                    the time over a stretch
 *   (Morning!)                       theirs, faint
 *              (Yes! Is 7 okay?)     yours, blue; one that waits or didn't go is a tint of it
 *                          Sent      what became of it, under the newest
 *   ( Can’t check this message yet ) an outline, where a message's words can't be shown
 *     A message from Sam is missing  a quiet line between two
 */
import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import type { Answered, PlaceRow, QuietRow, WordsRow } from "@/core/chats/face";
import { concentric, cssEase, duration, useTheme, withAlpha } from "@/design";
import { mixOklab } from "@/design/color";
import { BUBBLE_PAD, BUBBLE_PAD_V, bubbleCap, bubbleFace, bubbleFill, bubbleInk, bubbleRound } from "@/features/chat/bubble-style";
import { Holdable } from "@/features/chat/Messages";
import { MarkOverlay } from "@/features/chat/OpenMessageMark";
import { RowStamp, topOf } from "@/features/chat/RowStamp";
import { useSwipeReply } from "@/features/chat/SwipeReply";
import { SwipeSlide } from "@/features/chat/SwipeSlide";
import { linkSpans } from "@/fx/markdown";
import { renderSpans } from "@/fx/StreamingText";
import { useLanguageUpdates } from "@/i18n/updates";
import { PressableScale, Text } from "@/ui";
import { answeredWords, fullName, messageSpoken, placeWords, quietWords, tryAgain, underWords } from "./chat-words";
import { canAnswer } from "./message-acts";
import { usePersonThread } from "./person-thread";
import { isQuiet, type LaidItem } from "./thread-rows";

/** How much of your own blue is in a bubble that hasn't gone: enough to be yours, too little to be sent. */
const UNSENT_TINT = 0.14;
/** How far the block of the message a bubble answers stands in from the bubble's edges (pt), and how much of the bubble's ink is in it. */
const ANSWERED_INSET = BUBBLE_PAD / 2;
const ANSWERED_INK = { me: 0.16, them: 0.06 } as const;

export const PersonRow = memo(function PersonRow({ item }: { item: LaidItem }) {
  useLanguageUpdates();
  const { row } = item;
  return (
    <View style={{ marginTop: topOf(item.gap, item.stamp ?? null, item.isFirst ? undefined : item) }}>
      {item.stamp === undefined ? null : <RowStamp label={item.stamp} />}
      {row.is === "words" ? (
        <Message row={row} hasTail={item.tail} saysUnder={item.under} />
      ) : isQuiet(row) ? (
        <Quiet row={row} />
      ) : (
        <Place row={row} hasTail={item.tail} />
      )}
    </View>
  );
});

function Message({ row, hasTail, saysUnder }: { row: WordsRow; hasTail: boolean; saysUnder: boolean }) {
  const thread = usePersonThread();
  const side = row.mine ? "me" : "them";
  const swipe = useSwipeReply({ id: row.key, enabled: canAnswer(row, thread.mayWrite), onReply: () => thread.answer(row) });
  return (
    <View style={row.mine ? styles.mine : styles.theirs}>
      {swipe?.mark}
      <SwipeSlide swipe={swipe} said={row.at} style={row.mine ? styles.slideMine : styles.slideTheirs}>
        <Holdable
          message={{ id: row.key, who: row.mine ? "you" : "sylo", text: row.words, said: row.at, reactable: false }}
          name={fullName(thread.name)}
          label={messageSpoken(row, thread.name)}
          bubble={<Bubble row={row} hasTail={hasTail} />}
          style={bubbleCap[side]}
          swipe={swipe}
        />
      </SwipeSlide>
      {saysUnder ? <Under row={row} /> : null}
    </View>
  );
}

function Bubble({ row, hasTail }: { row: WordsRow; hasTail: boolean }) {
  const { colors } = useTheme();
  const side = row.mine ? "me" : "them";
  const isUnsent = row.state === "waiting" || row.state === "failed";
  const fill = isUnsent ? mixOklab(colors.bg.canvas, colors.bubble.meBg, UNSENT_TINT) : bubbleFill(colors, side);
  const ink = isUnsent ? colors.text.link : row.mine ? bubbleInk(colors) : colors.text.primary;
  const spans = linkSpans(row.words);
  const hasLink = spans.some((span) => span.href !== undefined);
  return (
    <Animated.View style={[bubbleFace[side], hasTail ? null : bubbleRound[side], styles.turns, { backgroundColor: fill }]}>
      <MarkOverlay id={row.key} side={row.mine ? "you" : "sylo"} pointed={hasTail} />
      {row.answers === undefined ? null : <AnsweredBlock answers={row.answers} side={side} ink={ink} />}
      <Text variant="body" style={[{ color: ink }, styles.words]}>
        {hasLink ? renderSpans(spans, { variant: "body", color: "primary", colors, linkColor: row.mine ? ink : colors.text.link }) : row.words}
      </Text>
    </Animated.View>
  );
}

/** The message a bubble answers, on the bubble itself: who, and the start of what they said. A tap goes to it. */
function AnsweredBlock({ answers, side, ink }: { answers: Answered; side: "me" | "them"; ink: string }) {
  const thread = usePersonThread();
  const { who, words } = answeredWords(answers, thread.name);
  return (
    // the bubble's own label says it, so a screen reader hears the message as one
    <Pressable
      onPress={() => thread.goTo(answers.key)}
      disabled={answers.words === undefined}
      accessible={false}
      importantForAccessibility="no"
      testID="answered"
      style={[styles.answered, { backgroundColor: withAlpha(ink, ANSWERED_INK[side]) }]}
    >
      <Text variant="footnote" numberOfLines={1} style={[styles.who, { color: ink }]}>
        {who}
      </Text>
      <Text variant="subheadline" numberOfLines={2} style={{ color: ink }}>
        {words}
      </Text>
    </Pressable>
  );
}

/** "Sent" and "Waiting" as they are; "Not sent. Try again", where the second is what to press, while the person may write. */
function Under({ row }: { row: WordsRow }) {
  const { colors } = useTheme();
  const thread = usePersonThread();
  const canRetry = row.state === "failed" && thread.mayWrite;
  const words = underWords(row.state, canRetry);
  const red = { color: colors.status.dangerText };
  if (!canRetry) {
    return (
      <Text
        variant="caption"
        color="tertiary"
        style={[styles.under, row.state === "failed" ? red : null]}
        accessibilityElementsHidden
        importantForAccessibility="no"
        testID="under"
      >
        {words}
      </Text>
    );
  }
  return (
    <PressableScale
      onPress={() => thread.retry(row.key)}
      pressScale="pressSmall"
      haptic="select"
      hitSlop={UNDER_SLOP}
      accessibilityRole="button"
      accessibilityLabel={`${words} ${tryAgain()}`}
      containerStyle={styles.under}
      testID="try-again"
    >
      <Text variant="caption" style={red}>
        {words}{" "}
        <Text variant="caption.strong" style={[red, styles.again]}>
          {tryAgain()}
        </Text>
      </Text>
    </PressableScale>
  );
}

/** What stands in a message's place: a bubble's shape in outline, with nobody's words in it. */
function Place({ row, hasTail }: { row: PlaceRow; hasTail: boolean }) {
  const { colors } = useTheme();
  const thread = usePersonThread();
  const side = row.mine ? "me" : "them";
  return (
    <View style={row.mine ? styles.mine : styles.theirs}>
      <View
        style={[bubbleFace[side], hasTail ? null : bubbleRound[side], bubbleCap[side], { boxShadow: `inset 0 0 0 1px ${colors.border.default}` }]}
        testID={`place-${row.is}`}
      >
        <Text variant="body" color="secondary">
          {placeWords(row, thread.name)}
        </Text>
      </View>
    </View>
  );
}

function Quiet({ row }: { row: QuietRow }) {
  const thread = usePersonThread();
  return (
    <Text variant="footnote" color="tertiary" align="center" style={styles.quiet} testID={`quiet-${row.is}`}>
      {quietWords(row, thread.name)}
    </Text>
  );
}

/** The line under a bubble is one small line tall: the slop makes it a finger's target without reaching the bubble's words. */
const UNDER_SLOP = { top: 8, bottom: 14, left: 16, right: 8 };

const styles = StyleSheet.create({
  mine: { alignItems: "flex-end" },
  theirs: { alignItems: "flex-start" },
  // the whole column wide, so a bubble's cap is a share of the column and not of the bubble
  slideMine: { alignItems: "flex-end", alignSelf: "stretch" },
  slideTheirs: { alignItems: "flex-start", alignSelf: "stretch" },
  // what became of it changes the colour in place, as a state does and not a press
  turns: { transitionProperty: "backgroundColor", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as object,
  // a word longer than the bubble breaks inside it
  words: { flexShrink: 1 },
  // in from the bubble's edges by the same room on three sides, its corner concentric with the bubble's
  answered: {
    borderRadius: concentric("bubble", ANSWERED_INSET),
    borderCurve: "continuous",
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginHorizontal: ANSWERED_INSET - BUBBLE_PAD,
    marginTop: ANSWERED_INSET - BUBBLE_PAD_V,
    marginBottom: 6,
  },
  who: { fontWeight: "600" },
  under: { alignSelf: "flex-end", marginTop: 4, marginEnd: 4 },
  again: { fontWeight: "600" },
  quiet: { paddingVertical: 8, paddingHorizontal: 24, userSelect: "none" },
});
