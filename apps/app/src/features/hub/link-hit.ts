/**
 * A text link in the Hub (a shelf's "See all", search's "Cancel", "Show all", the source line) is one line of type, 16 to 28 tall, and a finger needs `layout.hit` (44).
 * The room is a press area past the words, never a `minHeight`, so the line keeps its place and a row it sits in keeps its baseline (ShelfHead). One rule covers every
 * link: its parent holds `linkRoom(line)` as padding, taken back by a negative margin as large (`linkRowRoom`), so the slop reaches inside it and nothing moves.
 * Two things then draw the reach: the phones' own `hitSlop` (`linkHit`), and, because react-native-web ignores `hitSlop` (ui/hit-area.ts), an invisible box
 * inside the link on the web (`<LinkHit>`, link-hit-box.tsx, the feed's WebHit), on the same numbers.
 * Pure, so a test reads the numbers; link-hit.guard.test.ts fails for a link that does not go through it.
 */
import { layout } from "../../design/tokens";

/** The press area a link has to the side of its words: the same 8 as PressableScale's own default, which a `hitSlop` of our own replaces. */
const SIDE = 8;

/** How far past a line `textHeight` tall a link reaches, above and below each, to be `layout.hit` to press (none when the line already is). */
export function linkRoom(textHeight: number): number {
  return Math.ceil(Math.max(layout.hit - textHeight, 0) / 2);
}

/** The `hitSlop` that makes a link whose line is `textHeight` tall at least `layout.hit` tall to press. */
export function linkHit(textHeight: number): { top: number; bottom: number; left: number; right: number } {
  const room = linkRoom(textHeight);
  return { top: room, bottom: room, left: SIDE, right: SIDE };
}

/** A row that holds links set on lines `textHeights` tall in bounds of its own: the padding that lets the tallest reach come inside it, and the margin that takes it back. */
export function linkRowRoom(...textHeights: number[]): { paddingVertical: number; marginVertical: number } {
  const room = Math.max(0, ...textHeights.map(linkRoom));
  return { paddingVertical: room, marginVertical: 0 - room };
}

/**
 * A call site that holds a lone link and was only as tall as its line (a description's end, a hash block's head): the room as its own padding, which is what a slop may not
 * reach past, and `gap`, the margin it had, less the room above, so it sits where it did.
 */
export function linkBlock(gap: number, textHeight: number): { paddingVertical: number; marginTop: number } {
  return { paddingVertical: linkRoom(textHeight), marginTop: gap - linkRoom(textHeight) };
}
