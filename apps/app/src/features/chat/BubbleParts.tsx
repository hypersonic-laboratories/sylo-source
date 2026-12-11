/**
 * The two pieces every bubble of the chat's family is drawn with, so a place that shows words said cannot dress them differently: the face (./bubble-style's
 * padding, corners, tail and fill) and the words in it (the body size, and your blue's ink). Neither takes a style: a bubble that wants another number is not
 * the chat's bubble. The chat's rows (./Messages, ./YourWords) and the task's thread (./PlainBubble) draw with these; a render test holds what they draw
 * (BubbleParts.render.test.ts).
 */
import type { ReactNode } from "react";
import type { StyleProp, TextStyle } from "react-native";
import { View } from "react-native";
import { useTheme } from "@/design/theme";
import { Text } from "@/ui/Text";
import { type BubbleSide, bubbleCap, bubbleFace, bubbleFill, bubbleInk, bubbleRound } from "./bubble-style";

/**
 * A bubble's face around `children`. `tail` false is a bubble with another of its speaker's right under it (the tail corner is the last one's alone); `capped`
 * keeps it to its side's share of the column, for a bubble that is its own child of the column (the chat's holders cap theirs).
 */
export function BubbleFace({ side, tail = true, capped = false, children }: { side: BubbleSide; tail?: boolean; capped?: boolean; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[bubbleFace[side], capped ? bubbleCap[side] : null, tail ? null : bubbleRound[side], { backgroundColor: bubbleFill(colors, side) }]}>
      {children}
    </View>
  );
}

/** Words in a bubble: the body size, in your blue's ink when they are yours. `style` is for what sits around them (a voice message's gap), not for how they look. */
export function BubbleWords({ side, style, children }: { side: BubbleSide; style?: StyleProp<TextStyle>; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <Text variant="body" style={[side === "me" ? { color: bubbleInk(colors) } : null, style]}>
      {children}
    </Text>
  );
}
