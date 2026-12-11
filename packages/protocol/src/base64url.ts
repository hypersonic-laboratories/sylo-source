// Base64url as docs/specs/base64url/v1.md fixes it: no padding, and exactly one text per byte string, so decoding refuses every other spelling.

// biome-ignore lint/security/noSecrets: the base64url alphabet, which only looks random.
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const VALUES = new Map([...ALPHABET].map((char, value) => [char, value]));

export function encodeBase64url(bytes: Uint8Array): string {
  let text = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const group = ((bytes[index] ?? 0) << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
    const chars = Math.min(4, Math.ceil(((bytes.length - index) * 4) / 3));
    for (let char = 0; char < chars; char++) {
      text += ALPHABET.charAt((group >> (18 - 6 * char)) & 63);
    }
  }
  return text;
}

/** The bytes `text` encodes, or undefined when it isn't the one text base64url writes for any bytes. */
export function decodeBase64url(text: string): Uint8Array | undefined {
  if (text.length % 4 === 1) {
    return undefined;
  }
  const bytes = new Uint8Array(Math.floor((text.length * 3) / 4));
  let bits = 0;
  let count = 0;
  let written = 0;
  for (const char of text) {
    const value = VALUES.get(char);
    if (value === undefined) {
      return undefined;
    }
    bits = ((bits << 6) | value) & 0xffff;
    count += 6;
    if (count >= 8) {
      count -= 8;
      bytes[written++] = (bits >> count) & 0xff;
    }
  }
  // The bits left over fill out the last character, and must be zero.
  return (bits & ((1 << count) - 1)) === 0 ? bytes : undefined;
}
