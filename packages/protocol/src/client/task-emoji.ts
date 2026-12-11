// The emoji a task carries (client protocol rule 692): one picked by your Sylo when it starts the task, shown with the title on every screen.
// Content, sealed with the title. The wire rule is the reaction's: up to 16 code points, no white space, control or hidden character, and no
// combining mark but the emoji selector and the keycap. That one emoji is one grapheme is the producer's rule (`sylo task start`, commands rule 114), not the wire's: a reader whose
// Unicode tables are older than the writer's must still read the frame.
import { z } from "zod";

/** The longest task emoji, in Unicode code points: room for a joined sequence such as a family or a couple with skin tones. */
export const MAX_TASK_EMOJI = 16;

const CONTROL = /\p{Cc}/u;
const WHITE_SPACE = /\p{White_Space}/u;
// A format character other than the joiner, which emoji sequences need (so not the zero-width non-joiner, nor the tag characters), or a line or
// paragraph separator: nothing that draws nothing.
const HIDDEN = /(?!\u200D)\p{Cf}|\p{Zl}|\p{Zp}/u;
// A combining mark other than the emoji selector and the keycap: the variation selectors beyond it, U+034F and the like hide data, and a stack of
// marks draws over the title beside the emoji.
const MARK = /(?![\uFE0F\u20E3])\p{M}/u;

/** Whether `text` is a task emoji as the wire holds it: 1 to 16 code points, well formed, with no white space, control or hidden character. */
export function isTaskEmoji(text: string): boolean {
  const length = [...text].length;
  return (
    length >= 1 && length <= MAX_TASK_EMOJI && text.isWellFormed() && !CONTROL.test(text) && !WHITE_SPACE.test(text) && !HIDDEN.test(text) && !MARK.test(text)
  );
}

export const taskEmojiSchema = z.string().refine(isTaskEmoji, "one emoji of at most 16 code points, with no space");
