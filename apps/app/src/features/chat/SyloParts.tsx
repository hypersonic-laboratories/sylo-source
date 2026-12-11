/**
 * A Sylo reply: its words in one bubble, never split, and where it lays something out (a `sylo-ui` block, ./ui) each block as a card under it, outside the
 * bubble (./words-kind `bubblesOf`), with one tail and one open-message mark on the bubble and one thing to hold or swipe.
 * It lives apart from the transcript rows (./Messages) so that it can be drawn on its own, in a test.
 */
import type { HeldLine } from "@sylo/protocol/client/frames";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { ease, ms, useReducedMotion, useTheme } from "@/design";
import { SourcesFooter, StreamingText } from "@/fx";
import { FINE_POINTER, Text } from "@/ui";
import { mayHoldTable, parseBlocks } from "../../fx/markdown";
import { BUBBLE_GROW_MS, BUBBLE_SETTLE_MS, type BubbleSize, drawnSize, easesFromDots } from "./bubble-fill";
import { bubbleCapFor, bubbleFace, bubbleFill, bubbleRound } from "./bubble-style";
import { cardHold } from "./card-hold";
import { MarkOverlay } from "./OpenMessageMark";
import { wordsBeforeBlock } from "./ui/blocks";
import { liftSources } from "./ui/source-chips";
import { UiBlock } from "./ui/UiBlock";
import { useWords } from "./use-turn-row";
import { drawn } from "./words-kind";

/**
 * A reply: its words in one bubble, and where it lays something out (./ui/blocks `messageParts`) each block under it.
 * Only the last part streams. The bubble grows out of the typing dots.
 */
export function SyloParts({
  body,
  literal,
  held,
  laidOut,
  streaming,
  updatedAt,
  from,
  tail,
  keepLastWords,
  messageKey,
  markId,
  selectWhileStreaming = false,
}: {
  body: string;
  /** A literal line's characters (rule 982): drawn as they are in the one bubble, with no Markdown, link or block. */
  literal: string | undefined;
  /** The literal line is an old held call's: not drawn. */
  held: HeldLine | undefined;
  /** It holds a block: words and blocks in parts, in the one bubble. Otherwise its words alone, exactly as written. */
  laidOut: boolean;
  streaming: boolean;
  updatedAt: number;
  from?: BubbleSize;
  tail: boolean;
  keepLastWords: boolean;
  messageKey: string;
  /** The row's id, for the mark of an opened message. */
  markId: string;
  /** A thread whose last reply stays "arriving" for as long as its program works (Remote's): its words can be selected meanwhile. */
  selectWhileStreaming?: boolean;
}) {
  const { colors } = useTheme();
  const drawing = drawn({ body, literal, held, laidOut, streaming });
  if (drawing.kind === "nothing") {
    return null;
  }
  if (drawing.kind === "literal") {
    return (
      <GrowingBubble from={from} color={bubbleFill(colors, "them")} tail={tail}>
        <MarkOverlay id={markId} side="sylo" pointed={tail} />
        <Text variant="body" selectable={FINE_POINTER}>
          {drawing.text}
        </Text>
      </GrowingBubble>
    );
  }
  const parts = drawing.parts;
  const blocks = parts.flatMap((part, i) => (part.kind === "ui" ? [{ part, i }] : []));
  // a laid-out reply's holder is the column's whole width (./Messages `partsHold`): its cards take the bubble's cap (`cardHold`), so its words keep it too
  const capped = laidOut;
  // a message with a card draws its one sources pill after the bubble and every card, never inside the bubble or above a card; a part that was only the
  // closing sources paragraph leaves the bubble with it
  const pillRun = blocks.length > 0 && !streaming ? liftSources(parts.flatMap((p) => (p.kind === "text" ? parseBlocks(p.text) : []))).run : null;
  const words = parts.flatMap((part, i) =>
    part.kind === "text" && !(blocks.length > 0 && !streaming && liftSources(parseBlocks(part.text)).blocks.length === 0) ? [{ part, i }] : [],
  );
  // one message is one bubble (./words-kind `bubblesOf`) holding its words; each block (a card, a row of quick replies) stands under it on the thread with
  // no bubble round it, as wide as the column, since its own surface is the face. A message of blocks alone has no bubble at all.
  // Words stay at the same index of the tree whether or not a block follows, so a block that begins mid-stream never remounts the bubble
  return (
    <View style={styles.parts}>
      {words.length > 0 ? (
        <View
          style={
            mayHoldTable(words.map((w) => w.part.text).join("\n"))
              ? capped
                ? styles.bubbleWideCapped
                : styles.bubbleWide
              : capped
                ? styles.bubbleFitCapped
                : styles.bubbleFit
          }
        >
          <GrowingBubble from={from} color={bubbleFill(colors, "them")} tail={tail}>
            <MarkOverlay id={markId} side="sylo" pointed={tail} />
            <View style={styles.inBubble}>
              {words.map(({ part, i }) => (
                <Words
                  key={i}
                  // a reply with no block, being written: its words come from the chat itself, so a draw renders this and not the row above it
                  liveId={streaming && i === parts.length - 1 && !laidOut ? markId : null}
                  text={part.text}
                  streaming={streaming && i === parts.length - 1}
                  updatedAt={updatedAt}
                  veil={bubbleFill(colors, "them")}
                  keepLastWords={keepLastWords}
                  selectWhileStreaming={selectWhileStreaming}
                  pill={blocks.length === 0}
                />
              ))}
            </View>
          </GrowingBubble>
        </View>
      ) : null}
      {blocks.map(({ part }, n) => (
        <View key={`ui${n}`} style={cardHold}>
          <UiBlock
            body={part.kind === "ui" ? part.body : ""}
            open={part.kind === "ui" ? part.open : false}
            blockKey={`${messageKey}:${n}`}
            streaming={streaming}
          />
        </View>
      ))}
      {pillRun !== null ? (
        <View style={cardHold}>
          <SourcesFooter run={pillRun} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * A reply's words in its bubble. While the reply is written (and has no block, quote or notice: ./stable-turn), the row above holds still
 * between draws and these words come from the chat here, so a draw renders this and the blocks that changed, and nothing above them.
 */
function Words({
  liveId,
  text,
  streaming,
  updatedAt,
  veil,
  keepLastWords,
  selectWhileStreaming,
  pill,
}: {
  liveId: string | null;
  text: string;
  streaming: boolean;
  updatedAt: number;
  veil: string;
  keepLastWords: boolean;
  selectWhileStreaming: boolean;
  pill: boolean;
}) {
  const live = useWords(liveId);
  return (
    <StreamingText
      // the live words stand where `part.text` would: a fence being opened is held back (./ui/blocks), as in the text this one replaces
      text={live ? wordsBeforeBlock(live.text) : text}
      streaming={streaming}
      updatedAt={live ? live.at : updatedAt}
      veil={veil}
      // a mouse selects the words where they are; a finger holds them for the menu, which a selectable text would take
      selectable={FINE_POINTER}
      selectWhileStreaming={selectWhileStreaming}
      variant="body"
      keepLastWords={keepLastWords}
      pill={pill}
    />
  );
}

/**
 * Sylo's bubble. Its colour is always on its own box, sized by layout in the same commit as its words, so as a reply streams the
 * bubble grows with each new line and never sits smaller than the words (./bubble-fill.ts has why the eased layer behind the words
 * went). A reply that takes over the typing dots' bubble starts from the dots' size: where the dots were larger than its first words,
 * a layer at their size eases down into the box (never drawn smaller than the box), then goes. Reduce Motion: the box alone.
 */
function GrowingBubble({ from, color, tail, children }: { from?: BubbleSize; color: string; tail: boolean; children: ReactNode }) {
  const reduced = useReducedMotion();
  // decided as the bubble first shows (`from` is too): almost every bubble never eases, and the four shared values and the animated style of the
  // easing layer are most of what a bubble costs to mount
  const [eases] = useState(() => !!from && !reduced);
  const shape = tail ? null : styles.roundThem;
  return eases ? (
    <EasingBubble from={from} color={color} tail={tail}>
      {children}
    </EasingBubble>
  ) : (
    <View style={[styles.them, { backgroundColor: color }, shape]}>{children}</View>
  );
}

function EasingBubble({ from, color, tail, children }: { from?: BubbleSize; color: string; tail: boolean; children: ReactNode }) {
  const reduced = useReducedMotion();
  // the easing layer: drawn at the dots' size from the first frame (behind the box, so it shows only where the dots were larger), kept
  // past the first layout only when it has somewhere to ease, and gone after its settle
  const [easing, setEasing] = useState<"pending" | "on" | "off">(() => (from && !reduced ? "pending" : "off"));
  const w = useSharedValue(from?.width ?? 0);
  const h = useSharedValue(from?.height ?? 0);
  const boxW = useSharedValue(0);
  const boxH = useSharedValue(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const fill = useAnimatedStyle(() => drawnSize({ width: w.get(), height: h.get() }, { width: boxW.get(), height: boxH.get() }));
  const shape = tail ? null : styles.roundThem;
  return (
    <View
      style={[styles.them, { backgroundColor: color }, shape]}
      onLayout={
        easing === "off"
          ? undefined
          : (e) => {
              const { width, height } = e.nativeEvent.layout;
              boxW.set(width);
              boxH.set(height);
              if (easing === "on") return;
              if (!easesFromDots({ from, box: { width, height }, reduced })) return setEasing("off");
              const timing = { duration: ms(BUBBLE_GROW_MS), easing: ease.out };
              w.set(withTiming(width, timing));
              h.set(withTiming(height, timing));
              setEasing("on");
              timer.current = setTimeout(() => setEasing("off"), ms(BUBBLE_SETTLE_MS));
            }
      }
    >
      {easing !== "off" ? <Animated.View pointerEvents="none" style={[styles.themFill, { backgroundColor: color }, shape, fill]} /> : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  them: bubbleFace.them,
  roundThem: bubbleRound.them,
  // the typing dots' bubble easing into the reply's (GrowingBubble): at the box's top corner, under its padding
  themFill: {
    position: "absolute",
    top: 0,
    start: 0,
    borderRadius: bubbleFace.them.borderRadius,
    borderBottomStartRadius: bubbleFace.them.borderBottomStartRadius,
    borderCurve: bubbleFace.them.borderCurve,
  },
  // a message: its bubble, then each block under it
  parts: { gap: 8, alignSelf: "stretch" },
  // the bubble's own paragraphs
  inBubble: { gap: 8, alignSelf: "stretch" },
  // the bubble sized to its words, or the column's width where a table needs room to share or scroll in
  bubbleFit: { alignSelf: "flex-start", maxWidth: "100%" },
  bubbleFitCapped: { alignSelf: "flex-start", ...bubbleCapFor("them", Platform.OS === "web" && FINE_POINTER) },
  bubbleWide: { alignSelf: "stretch" },
  bubbleWideCapped: { alignSelf: "stretch", ...bubbleCapFor("them", Platform.OS === "web" && FINE_POINTER) },
});
