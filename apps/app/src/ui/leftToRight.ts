/**
 * Text drawn left to right whatever letters it holds. A command's words come from a program, and a few right-to-left letters among its
 * punctuation reorder what a reader sees (`mv ב א` reads its operands the other way round, and a `>` beside a Hebrew letter points the
 * other way), so a card that asks for a yes to run it draws it under a left-to-right override, which is for drawing only: the text the
 * yes is for, and its hash, are unchanged.
 *
 * An override ends where its paragraph does, so each line is wrapped in its own.
 */
const LEFT_TO_RIGHT_OVERRIDE = "\u202d";
const POP_DIRECTIONAL_FORMATTING = "\u202c";
/** What ends a paragraph for the bidirectional algorithm: line feed, carriage return, the file, group and record separators, next line and the paragraph separator. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the separators that end a paragraph are control characters
const LINE = /[^\n\r\u001c-\u001e\u0085\u2029]+/gu;

export function leftToRight(text: string): string {
  return text.replace(LINE, (line) => `${LEFT_TO_RIGHT_OVERRIDE}${line}${POP_DIRECTIONAL_FORMATTING}`);
}
