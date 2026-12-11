// How many tokens the model makes of a text, estimated without shipping its tokenizer: a weight per code point that bounds the count from above
// for the text the prompt holds. The weights are calibrated on DeepSeek V4.1's tokenizer; tokens.fixture.ts pins that calibration.

// Hundredths of a token per code point. Other ASCII text runs above 2.9 characters per token in every sample, prose near 4.
const ASCII = 35;
// Numbers split into runs of at most three digits, and in dates and times each separator is a token of its own.
const DIGIT = 100;
// Byte-level: no token is shorter than one byte of UTF-8, which bounds any script and emoji, however rare.
const BYTE = 100;

/** An upper bound on the tokens in `text`, for prose, Markdown, JSON and help pages in any script; not for random strings such as keys. */
export function estimateTokens(text: string): number {
  let hundredths = 0;
  for (const char of text) {
    hundredths += weight(char);
  }
  return Math.ceil(hundredths / 100);
}

/** The longest start of `text` estimated at no more than `max` tokens: up to the end of a line when one fits, else cut between code points. */
export function fitTokens(text: string, max: number): string {
  const limit = Math.max(0, max) * 100;
  let hundredths = 0;
  let end = 0;
  let lineEnd = -1;
  for (const char of text) {
    if (char === "\n") {
      lineEnd = end;
    }
    hundredths += weight(char);
    if (hundredths > limit) {
      return lineEnd > 0 ? text.slice(0, lineEnd) : text.slice(0, end);
    }
    end += char.length;
  }
  return text;
}

function weight(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x30 && code <= 0x39) {
    return DIGIT;
  }
  if (code < 0x80) {
    return ASCII;
  }
  if (code < 0x800) {
    return 2 * BYTE;
  }
  return (code < 0x10000 ? 3 : 4) * BYTE;
}
