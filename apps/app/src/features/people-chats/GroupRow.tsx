/**
 * One row of a group, with the chat's own bubble, hold menu and swipe (as ./PersonRow), and who wrote each run of someone else's over it:
 *
 *   (KO) Kim                           their face and name over the first of their run; "~Priya" for a name that is only their own word
 *   (Who has the key?)
 *              (I do. Be there by noon)   yours, blue
 *                               Sent
 *   (Message from someone you blocked)    an outline, where a message's words aren't shown
 *     Sam isn't connected any more       a quiet line
 *
 * A mention is the bubble's ink, bold, where its words name it.
 */
import { t } from "@lingui/core/macro";
import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { concentric, cssEase, duration, useTheme, withAlpha } from "@/design";
import { mixOklab } from "@/design/color";
import { BUBBLE_PAD, BUBBLE_PAD_V, bubbleCap, bubbleFace, bubbleFill, bubbleInk, bubbleRound } from "@/features/chat/bubble-style";
import { Holdable } from "@/features/chat/Messages";
import { MarkOverlay } from "@/features/chat/OpenMessageMark";
import { RowStamp, topOf } from "@/features/chat/RowStamp";
import { useSwipeReply } from "@/features/chat/SwipeReply";
import { SwipeSlide } from "@/features/chat/SwipeSlide";
import { PersonDisc } from "@/features/people/PersonDisc";
import { linkSpans } from "@/fx/markdown";
import { renderSpans } from "@/fx/StreamingText";
import { useLanguageUpdates } from "@/i18n/updates";
import { PressableScale, Text } from "@/ui";
import { tryAgain, underWords } from "./chat-words";
import { discName, memberName, memberShort, memberShortSpoken, memberSpoken } from "./group-people";
import { type GroupEventRow, type GroupLaid, type GroupPlaceRow, type GroupQuietRow, type GroupWordsRow, isQuietRow } from "./group-rows";
import { useGroupThread } from "./group-thread";
import { eventWords, goneWords, groupMessageSpoken, groupPlaceWords } from "./group-words";
import { mentionSpans } from "./mentions";
import { canAnswer } from "./message-acts";

const UNSENT_TINT = 0.14;
const ANSWERED_INSET = BUBBLE_PAD / 2;
const ANSWERED_INK = { me: 0.16, them: 0.06 } as const;
/** A sender's face over their run (pt). */
const WHO_FACE = 24;

export const GroupRow = memo(function GroupRow({ item }: { item: GroupLaid }) {
  useLanguageUpdates();
  const { row } = item;
  return (
    <View style={{ marginTop: topOf(item.gap, item.stamp ?? null, item.isFirst ? undefined : item) }}>
      {item.stamp === undefined ? null : <RowStamp label={item.stamp} />}
      {item.who && !isQuietRow(row) ? <Who from={row.from} /> : null}
      {row.is === "words" ? (
        <Message row={row} hasTail={item.tail} saysUnder={item.under} />
      ) : isQuietRow(row) ? (
        <Quiet row={row} />
      ) : (
        <Place row={row} hasTail={item.tail} />
      )}
    </View>
  );
});

/** Who wrote the run under it: their face and name. Decoration for a screen reader, which hears the name in each message. */
function Who({ from }: { from: string }) {
  const thread = useGroupThread();
  const face = thread.faceOf(from);
  return (
    <View style={styles.who} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID="group-who">
      <PersonDisc name={discName(face)} account={face.account} photo={face.photo} size={WHO_FACE} />
      <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.whoName}>
        {memberName(face)}
      </Text>
    </View>
  );
}

function Message({ row, hasTail, saysUnder }: { row: GroupWordsRow; hasTail: boolean; saysUnder: boolean }) {
  const thread = useGroupThread();
  const side = row.mine ? "me" : "them";
  const swipe = useSwipeReply({ id: row.key, enabled: canAnswer(row, thread.mayWrite), onReply: () => thread.answer(row) });
  const face = thread.faceOf(row.from);
  const answered = row.answers === undefined ? undefined : answeredOf(row, thread);
  const who = row.mine ? undefined : memberSpoken(face);
  return (
    <View style={row.mine ? styles.mine : styles.theirs}>
      {swipe?.mark}
      <SwipeSlide swipe={swipe} said={row.at} style={row.mine ? styles.slideMine : styles.slideTheirs}>
        <Holdable
          message={{ id: row.key, who: row.mine ? "you" : "sylo", text: row.words, said: row.at, reactable: false }}
          name={memberName(face)}
          label={groupMessageSpoken(row.mine ? youWord() : (who ?? ""), row.words, answered, row.state === "sending" ? undefined : underWords(row.state))}
          bubble={<Bubble row={row} hasTail={hasTail} />}
          style={bubbleCap[side]}
          swipe={swipe}
        />
      </SwipeSlide>
      {saysUnder ? <Under row={row} /> : null}
    </View>
  );
}

/** "You", as an answered message's sender and a screen reader's. */
const youWord = (): string => t`You`;

function answeredOf(row: GroupWordsRow, thread: ReturnType<typeof useGroupThread>): { readonly who: string; readonly words: string } {
  const answers = row.answers;
  if (answers === undefined) return { who: "", words: "" };
  const who = answers.mine ? youWord() : answers.from === undefined ? "" : memberShort(thread.faceOf(answers.from));
  return { who, words: answers.words === undefined ? t`This message can’t be shown` : answers.words.replace(/\s+/gu, " ").trim() };
}

function Bubble({ row, hasTail }: { row: GroupWordsRow; hasTail: boolean }) {
  const { colors } = useTheme();
  const thread = useGroupThread();
  const side = row.mine ? "me" : "them";
  const isUnsent = row.state === "waiting" || row.state === "failed";
  const fill = isUnsent ? mixOklab(colors.bg.canvas, colors.bubble.meBg, UNSENT_TINT) : bubbleFill(colors, side);
  const ink = isUnsent ? colors.text.link : row.mine ? bubbleInk(colors) : colors.text.primary;
  const mentions = mentionSpans(row.words, thread.mentionNames(row.mentions), row.mentions.length > 0);
  const spans = mentions.length > 1 || mentions[0]?.isMention === true ? undefined : linkSpans(row.words);
  const hasLink = spans?.some((span) => span.href !== undefined) === true;
  return (
    <Animated.View style={[bubbleFace[side], hasTail ? null : bubbleRound[side], styles.turns, { backgroundColor: fill }]}>
      <MarkOverlay id={row.key} side={row.mine ? "you" : "sylo"} pointed={hasTail} />
      {row.answers === undefined ? null : <AnsweredBlock row={row} side={side} ink={ink} />}
      <Text variant="body" style={[{ color: ink }, styles.words]}>
        {spans === undefined
          ? mentions.map((span, index) =>
              span.isMention ? (
                <Text key={index} variant="body" style={[styles.mention, { color: row.mine ? ink : colors.text.link }]} testID="mention">
                  {span.text}
                </Text>
              ) : (
                span.text
              ),
            )
          : hasLink
            ? renderSpans(spans, { variant: "body", color: "primary", colors, linkColor: row.mine ? ink : colors.text.link })
            : row.words}
      </Text>
    </Animated.View>
  );
}

function AnsweredBlock({ row, side, ink }: { row: GroupWordsRow; side: "me" | "them"; ink: string }) {
  const thread = useGroupThread();
  const answers = row.answers;
  if (answers === undefined) return null;
  const { who, words } = answeredOf(row, thread);
  return (
    <Pressable
      onPress={() => thread.goTo(answers.key)}
      disabled={answers.words === undefined}
      accessible={false}
      importantForAccessibility="no"
      testID="answered"
      style={[styles.answered, { backgroundColor: withAlpha(ink, ANSWERED_INK[side]) }]}
    >
      {who === "" ? null : (
        <Text variant="footnote" numberOfLines={1} style={[styles.answeredWho, { color: ink }]}>
          {who}
        </Text>
      )}
      <Text variant="subheadline" numberOfLines={2} style={{ color: ink }}>
        {words}
      </Text>
    </Pressable>
  );
}

/** "Sent" and "Waiting" as they are; "Not sent. Try again", where the second is what to press, while the person may write. Remove stays in the hold menu. */
function Under({ row }: { row: GroupWordsRow }) {
  const { colors } = useTheme();
  const thread = useGroupThread();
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

/** The line under a bubble is one small line tall: the slop makes it a finger's target without reaching the bubble's words. */
const UNDER_SLOP = { top: 8, bottom: 14, left: 16, right: 8 };

function Place({ row, hasTail }: { row: GroupPlaceRow; hasTail: boolean }) {
  const { colors } = useTheme();
  const thread = useGroupThread();
  const side = row.mine ? "me" : "them";
  return (
    <View style={row.mine ? styles.mine : styles.theirs}>
      <View
        style={[bubbleFace[side], hasTail ? null : bubbleRound[side], bubbleCap[side], { boxShadow: `inset 0 0 0 1px ${colors.border.default}` }]}
        accessible
        accessibilityLabel={groupPlaceWords(row, memberShortSpoken(thread.faceOf(row.from)))}
        testID={`place-${row.is}`}
      >
        <Text variant="body" color="secondary">
          {groupPlaceWords(row, memberShort(thread.faceOf(row.from)))}
        </Text>
      </View>
    </View>
  );
}

function Quiet({ row }: { row: GroupQuietRow | GroupEventRow }) {
  const thread = useGroupThread();
  return (
    <Text
      variant="footnote"
      color="tertiary"
      align="center"
      style={styles.quiet}
      accessibilityLabel={row.is === "event" ? eventSaid(row, thread, true) : goneWords(memberShortSpoken(thread.faceOf(row.from)))}
      testID={`quiet-${row.is}`}
    >
      {row.is === "event" ? eventSaid(row, thread) : goneWords(memberShort(thread.faceOf(row.from)))}
    </Text>
  );
}

/** A member event in words: each person by who they are to the person, "you" for the person. */
function eventSaid(row: GroupEventRow, thread: ReturnType<typeof useGroupThread>, isSpoken = false): string {
  const { event } = row;
  const nameOf = isSpoken ? memberShortSpoken : memberShort;
  const party = (account: string) => ({ name: nameOf(thread.faceOf(account)), mine: account === thread.me });
  return eventWords(event.kind, party(event.by), party(event.of));
}

const styles = StyleSheet.create({
  mine: { alignItems: "flex-end" },
  theirs: { alignItems: "flex-start" },
  slideMine: { alignItems: "flex-end", alignSelf: "stretch" },
  slideTheirs: { alignItems: "flex-start", alignSelf: "stretch" },
  turns: { transitionProperty: "backgroundColor", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as object,
  words: { flexShrink: 1 },
  mention: { fontWeight: "600" },
  who: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4, marginStart: 4, maxWidth: "80%" },
  whoName: { flexShrink: 1, fontWeight: "500" },
  answered: {
    borderRadius: concentric("bubble", ANSWERED_INSET),
    borderCurve: "continuous",
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginHorizontal: ANSWERED_INSET - BUBBLE_PAD,
    marginTop: ANSWERED_INSET - BUBBLE_PAD_V,
    marginBottom: 6,
  },
  answeredWho: { fontWeight: "600" },
  under: { alignSelf: "flex-end", marginTop: 4, marginEnd: 4 },
  again: { fontWeight: "600" },
  quiet: { paddingVertical: 8, paddingHorizontal: 24, userSelect: "none" },
});
