// The lexical rules every command definition, help page and error shares (docs/specs/commands/v1.md, Terms).

export const NAME: RegExp = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const VALUE_TOKEN: RegExp = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
export const ERROR_CODE: RegExp = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
// One line: no control character or line separator anywhere, no space at either end. Well-formedness is checked apart.
export const TEXT: RegExp = /^[^\p{Cc}\u2028\u2029 ](?:[^\p{Cc}\u2028\u2029]*[^\p{Cc}\u2028\u2029 ])?$/u;

/** Length in code points, which is how the spec counts every length. */
export function codePointLength(value: string): number {
  let length = 0;
  for (const _ of value) {
    length++;
  }
  return length;
}

export function isText(value: string, max: number): boolean {
  return TEXT.test(value) && value.isWellFormed() && codePointLength(value) <= max;
}

/** A real line break: what a text that already holds one keeps its escapes for. */
const REAL_BREAK = /[\r\n]/u;
/** The two characters backslash and n, or the four of backslash r backslash n: a line break written as an escape. */
const ESCAPED_BREAK = /\\r\\n|\\n/gu;

/**
 * `text` with each written escape for a line break, `\n` or `\r\n`, made a line feed, when it holds no real line break at all: a model that
 * wrote a document's lines as escapes inside double quotes gets its lines (the command line keeps a backslash and an n as they are). A text
 * with even one real line break is kept exactly, so a document of lines that mentions `\n` in its code stays as written.
 */
export function escapedLineBreaks(text: string): string {
  return REAL_BREAK.test(text) ? text : text.replace(ESCAPED_BREAK, "\n");
}

/** Whether `escapedLineBreaks` would change `text`. */
export function hasEscapedLineBreaks(text: string): boolean {
  return !REAL_BREAK.test(text) && /\\n/u.test(text);
}
