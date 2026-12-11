/**
 * The chat's bubble, as one presentational piece that takes words and nothing else: blue for you, Sylo's faint grey, drawn with the very face and words the
 * chat's rows use (./BubbleParts, from ./bubble-style), kept to its side's share of the column. Anything that shows words said, such as a task's thread, draws
 * them here so it cannot drift from the chat. Plain text only: never marks, and your words' addresses are not links here (the row they sit in is the one thing
 * to press).
 */

import { BubbleFace, BubbleWords } from "./BubbleParts";
import type { BubbleSide } from "./bubble-style";

export type { BubbleSide } from "./bubble-style";

export function PlainBubble({ side, text, tail = true }: { side: BubbleSide; text: string; tail?: boolean }) {
  return (
    <BubbleFace side={side} tail={tail} capped>
      <BubbleWords side={side}>{text}</BubbleWords>
    </BubbleFace>
  );
}
