// What `sylo task start --emoji` accepts (commands spec, rule 114): one emoji. The producer's check, not the wire's, so it lives with the CLI: the
// grapheme segmenter it uses is not in every engine the protocol package runs in (Hermes, on a phone). The emoji is decoration, so a value that
// is not one emoji is read, not refused: its first emoji is kept, and a value with none starts the task without one.
import { isTaskEmoji } from "@sylo/protocol/client/task-emoji";

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined;
// A pictograph, a flag's regional indicator or a keycap's combining mark: what makes a grapheme an emoji and not a letter.
const PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;
// The text presentation selector, which asks for the picture drawn as a letter; the wire takes only the emoji selector in its place.
const TEXT_SELECTOR = /︎/gu;

/**
 * Whether `text` is what a task is started with: one emoji, which is one grapheme with a picture in it, and holds to the wire's rule. Where the
 * runtime has no grapheme segmenter, a picture and the wire's rule alone hold.
 */
export function isOneEmoji(text: string): boolean {
  return isTaskEmoji(text) && PICTURE.test(text) && (segmenter === undefined || [...segmenter.segment(text)].length === 1);
}

/**
 * The emoji a task is started with from what `--emoji` was given (rule 114): the value itself when it is one emoji with the white space around it
 * taken off, else its first grapheme that is one emoji (a text presentation selector read as the emoji one), else none. Only a grapheme that holds
 * to the wire's rule is kept, so nothing hidden after the emoji (a joiner, a selector beyond the emoji one, a tag) goes with it. Where the runtime
 * has no grapheme segmenter, only a value that is one emoji is kept.
 */
export function emojiOf(text: string): string | undefined {
  const trimmed = text.trim();
  if (isOneEmoji(trimmed)) {
    return trimmed;
  }
  if (segmenter === undefined) {
    return undefined;
  }
  for (const { segment } of segmenter.segment(trimmed)) {
    const each = segment.replace(TEXT_SELECTOR, "️");
    if (isOneEmoji(each)) {
      return each;
    }
  }
  return undefined;
}

/** `text` in graphemes, what a reader sees as one character each; code points where the runtime has no segmenter. */
export function graphemesOf(text: string): string[] {
  return segmenter === undefined ? [...text] : [...segmenter.segment(text)].map((each) => each.segment);
}
